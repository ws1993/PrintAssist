use std::path::Path;

use crate::contracts::{
    CapabilitySupport, PrintBatchResultItem, PrintQueueItemPayload, SystemPrinter,
};
use crate::documents::page_range::parse_page_range_expression;
use crate::documents::preview::get_or_convert_office_pdf;
#[cfg(windows)]
use crate::documents::print_shell::print_file_to_printer;
use crate::documents::{
    detect_document_kind, DocumentKind, ExcelPageOptions, PageScaleMode, PptLayout, PrintColorMode,
    PrintSides,
};
use crate::printers;

pub(crate) fn print_single_item_with_printer(
    app: &tauri::AppHandle,
    item: PrintQueueItemPayload,
    cached_printer: Option<&SystemPrinter>,
) -> PrintBatchResultItem {
    let path = Path::new(&item.path);
    if !path.exists() {
        return failed_item(item, "文件不存在");
    }

    if item.settings.printer_name.trim().is_empty() {
        return failed_item(item, "未指定打印机");
    }

    let target_printer = match validate_printer_capabilities(&item, cached_printer) {
        Ok(printer) => printer,
        Err(error) => return failed_item(item, &error),
    };

    let kind = detect_document_kind(path);
    if kind == DocumentKind::Unknown {
        return failed_item(item, "不支持的文件类型");
    }

    if item.settings.page_range_mode == "custom"
        && item.settings.page_range_expression.trim().is_empty()
    {
        return failed_item(item, "自定义页码表达式为空");
    }

    let custom_range = item.settings.page_range_mode == "custom";

    // Image/text do not define multi-page custom ranges.
    if custom_range && matches!(kind, DocumentKind::Image | DocumentKind::Text) {
        return failed_item(item, "图片/文本不支持自定义页码范围，请使用全部页");
    }

    #[cfg(windows)]
    let print_result = print_item_windows(app, &item, path, kind, custom_range, &target_printer);

    #[cfg(not(windows))]
    let print_result: Result<(), String> = {
        let _ = (app, path, kind, custom_range, &target_printer);
        Err("当前平台不支持打印".to_string())
    };

    match print_result {
        Ok(()) => PrintBatchResultItem {
            queue_item_id: item.queue_item_id,
            path: item.path,
            file_name: item.file_name,
            status: "succeeded".to_string(),
            message: None,
        },
        Err(error) => failed_item(item, &error),
    }
}

/// Map UI sides/flip settings onto the DEVMODE duplex intent.
/// 双面长边 → long-edge flip (DMDUP_VERTICAL)，双面短边 → short-edge flip.
fn resolve_print_sides(sides_mode: &str, flip_mode: &str) -> PrintSides {
    if sides_mode == "duplex" {
        if flip_mode == "shortEdge" {
            PrintSides::DuplexShortEdge
        } else {
            PrintSides::DuplexLongEdge
        }
    } else {
        PrintSides::Simplex
    }
}

/// Shell `printto` / staged PDF handlers may open files asynchronously.
#[cfg(windows)]
fn print_item_windows(
    app: &tauri::AppHandle,
    item: &PrintQueueItemPayload,
    path: &Path,
    kind: DocumentKind,
    custom_range: bool,
    target_printer: &SystemPrinter,
) -> Result<(), String> {
    let printer = item.settings.printer_name.as_str();
    let copies = item.settings.copies.max(1);
    let sides = resolve_print_sides(&item.settings.sides_mode, &item.settings.flip_mode);
    let color_mode = PrintColorMode::parse(&item.settings.color_mode);
    let printer_supports_color = target_printer.color.support == CapabilitySupport::Supported;
    let force_pdf_for_monochrome =
        printer_supports_color && color_mode == PrintColorMode::Monochrome;
    let paper_source = item.settings.paper_source;
    let scale_mode = PageScaleMode::parse(&item.settings.page_scale_mode);
    let excel_options = if kind == DocumentKind::Excel {
        ExcelPageOptions::from_strings(
            &item.settings.excel_scale_mode,
            &item.settings.excel_orientation,
        )
    } else {
        ExcelPageOptions::default()
    };

    // PowerPoint 版面只对 PPT 生效，其它类型归一为默认，避免无谓走 PDF 回退。
    let ppt_layout = if kind == DocumentKind::PowerPoint {
        PptLayout::parse(&item.settings.ppt_layout)
    } else {
        PptLayout::default()
    };

    match kind {
        DocumentKind::Image => crate::documents::image_print::print_image_to_printer(
            path,
            printer,
            copies,
            sides,
            color_mode,
            paper_source,
        ),

        DocumentKind::Pdf => {
            let selected_pages = if custom_range {
                Some(parse_page_range_expression(
                    &item.settings.page_range_expression,
                    None,
                )?)
            } else {
                None
            };
            print_pdf_preserving_orientation(
                path,
                printer,
                copies,
                sides,
                color_mode,
                paper_source,
                scale_mode,
                false,
                selected_pages.as_deref(),
            )
        }

        DocumentKind::Word => {
            // COM PrintOut cannot request duplex/paper-source/exact GDI scaling/DEVMODE monochrome;
            // those jobs must go through the PDF path.
            if sides != PrintSides::Simplex
                || paper_source.is_some()
                || scale_mode != PageScaleMode::Fit
                || force_pdf_for_monochrome
            {
                return fallback_office_via_pdf(
                    item,
                    path,
                    kind,
                    custom_range,
                    sides,
                    color_mode,
                    scale_mode,
                    ExcelPageOptions::default(),
                    PptLayout::default(),
                    "Word 黑白、双面、纸盒或页面缩放打印需要 PDF 路径",
                );
            }
            // Word COM PrintOut honors section PageSetup orientation.
            match crate::documents::office_print::print_office_to_printer(
                path,
                kind,
                printer,
                copies,
                item.settings.page_range_mode.as_str(),
                item.settings.page_range_expression.as_str(),
            ) {
                Ok(()) => Ok(()),
                Err(office_error) => {
                    // Fallback: convert to PDF then native-print (still orientation-safe).
                    fallback_office_via_pdf(
                        item,
                        path,
                        kind,
                        custom_range,
                        sides,
                        color_mode,
                        scale_mode,
                        ExcelPageOptions::default(),
                        PptLayout::default(),
                        &office_error,
                    )
                }
            }
        }

        DocumentKind::Excel | DocumentKind::PowerPoint => {
            if custom_range
                || sides != PrintSides::Simplex
                || paper_source.is_some()
                || scale_mode != PageScaleMode::Fit
                || !ppt_layout.is_default()
                || force_pdf_for_monochrome
            {
                // Custom ranges, duplex, monochrome on color printers, paper source and exact GDI scaling require the PDF path.
                let reason = if custom_range {
                    "自定义页码"
                } else if !ppt_layout.is_default() {
                    "PPT 讲义版面需要 PDF 路径"
                } else {
                    "Excel/PPT 黑白、双面、纸盒或页面缩放打印需要 PDF 路径"
                };
                return fallback_office_via_pdf(
                    item,
                    path,
                    kind,
                    custom_range,
                    sides,
                    color_mode,
                    scale_mode,
                    excel_options,
                    ppt_layout,
                    reason,
                );
            }

            match crate::documents::office_print::print_office_to_printer_with_options(
                path,
                kind,
                printer,
                copies,
                "all",
                "",
                excel_options,
            ) {
                Ok(()) => Ok(()),
                Err(office_error) => fallback_office_via_pdf(
                    item,
                    path,
                    kind,
                    false,
                    sides,
                    color_mode,
                    scale_mode,
                    excel_options,
                    ppt_layout,
                    &office_error,
                ),
            }
        }

        DocumentKind::Text => {
            // 文本文件走系统关联程序的 printto，DEVMODE 归关联程序所有，
            // 双面/纸盒都无法由本进程强制下发。界面已按「不支持双面」禁用该项，
            // 这里再兜一层：万一有绕过界面的调用，宁可明确失败也不静默按单面输出。
            if sides != PrintSides::Simplex {
                return Err(
                    "文本文件由系统关联程序打印，无法强制双面；请改选单面打印或先转为 PDF"
                        .to_string(),
                );
            }
            match item.settings.paper_source {
                // printto 的 DEVMODE 归关联程序，无法保证纸盒生效。
                Some(_) => Err(
                    "文本文件由系统关联程序打印，无法指定纸盒；请选择 PDF 路径或改回自动"
                        .to_string(),
                ),
                None => print_file_to_printer(path, printer, copies),
            }
        }

        DocumentKind::Markdown => {
            // Markdown 没有「系统关联程序替我分页」这回事：先排成 PDF，再打印这份 PDF，
            // 于是预览与打印共用同一份分页结果。转换失败就明确失败，绝不回退到关联程序。
            let prepared = crate::documents::markdown_pdf::prepare_markdown_pdf(
                app,
                path,
                &crate::documents::preview::preview_cache_root_dir(),
            )?;
            let selected_pages = if custom_range {
                Some(parse_page_range_expression(
                    &item.settings.page_range_expression,
                    Some(prepared.page_count),
                )?)
            } else {
                None
            };
            print_pdf_preserving_orientation(
                &prepared.pdf_path,
                printer,
                copies,
                sides,
                color_mode,
                paper_source,
                scale_mode,
                false,
                selected_pages.as_deref(),
            )
        }

        DocumentKind::Unknown => Err("不支持的文件类型".to_string()),
    }
}

/// Prefer WinRT/GDI-style PDF printing that keeps landscape pages landscape.
/// Do not silently fall back to shell `printto`: association handlers often
/// re-layout landscape pages and reintroduce the 90° content rotation bug.
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn print_pdf_preserving_orientation(
    pdf_path: &Path,
    printer: &str,
    copies: u32,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
    scale_mode: PageScaleMode,
    handout: bool,
    selected_pages: Option<&[u32]>,
) -> Result<(), String> {
    crate::documents::pdf_print::print_pdf_to_printer(
        pdf_path,
        printer,
        copies,
        sides,
        color_mode,
        paper_source,
        scale_mode,
        handout,
        selected_pages,
    )
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn fallback_office_via_pdf(
    item: &PrintQueueItemPayload,
    path: &Path,
    kind: DocumentKind,
    custom_range: bool,
    sides: PrintSides,
    color_mode: PrintColorMode,
    scale_mode: PageScaleMode,
    excel_options: ExcelPageOptions,
    ppt_layout: PptLayout,
    prior_error: &str,
) -> Result<(), String> {
    let printer = item.settings.printer_name.as_str();
    let paper_source = item.settings.paper_source;
    let copies = item.settings.copies.max(1);
    let force_monochrome = color_mode == PrintColorMode::Monochrome;

    let pdf_path = match get_or_convert_office_pdf(path, kind, excel_options) {
        Ok(pdf) => pdf,
        Err(convert_error) => {
            if sides != PrintSides::Simplex {
                // Duplex cannot be honored through association handlers;
                // fail loudly instead of silently printing single-sided.
                return Err(format!(
                    "{prior_error}；Office 转 PDF 失败：{convert_error}；双面打印无法使用关联程序回退"
                ));
            }
            if force_monochrome {
                return Err(format!(
                    "{prior_error}；Office 转 PDF 失败：{convert_error}；黑白打印无法使用关联程序回退"
                ));
            }
            if !excel_options.is_original()
                || scale_mode != PageScaleMode::Fit
                || !ppt_layout.is_default()
            {
                return Err(format!(
                    "{prior_error}；Office 转 PDF 失败：{convert_error}；自定义缩放、方向或 PPT 版面无法使用关联程序回退"
                ));
            }
            if !item.allow_association_fallback {
                return Err(format!(
                    "{prior_error}；Office 转 PDF 也失败：{convert_error}"
                ));
            }
            if custom_range {
                return Err(format!(
                    "{prior_error}；{convert_error}；自定义页码需要 Office 转 PDF，无法使用关联程序回退"
                ));
            }
            // Association fallback cannot prove orientation fidelity.
            return print_file_to_printer(path, printer, copies).map_err(|shell_error| {
                format!(
                    "{prior_error}；Office 转 PDF 失败：{convert_error}；关联程序回退：{shell_error}"
                )
            });
        }
    };

    let selected_pages = if custom_range {
        Some(parse_page_range_expression(
            &item.settings.page_range_expression,
            None,
        )?)
    } else {
        None
    };

    print_pdf_preserving_orientation(
        &pdf_path,
        printer,
        copies,
        sides,
        color_mode,
        paper_source,
        scale_mode,
        !ppt_layout.is_default(),
        selected_pages.as_deref(),
    )
}

fn validate_printer_capabilities(
    item: &PrintQueueItemPayload,
    cached_printer: Option<&SystemPrinter>,
) -> Result<SystemPrinter, String> {
    let printer = match cached_printer
        .filter(|candidate| {
            candidate
                .name
                .eq_ignore_ascii_case(&item.settings.printer_name)
        })
        .cloned()
    {
        Some(printer) => printer,
        None => printers::find_system_printer_sync(&item.settings.printer_name)?
            .ok_or_else(|| format!("找不到打印机：{}", item.settings.printer_name))?,
    };

    if printer.state == crate::contracts::PrinterOperationalState::Offline {
        return Err("打印机离线".to_string());
    }
    if printer.state == crate::contracts::PrinterOperationalState::Error {
        return Err("打印机处于错误状态".to_string());
    }

    if item.settings.color_mode == "color"
        && printer.color.support == crate::contracts::CapabilitySupport::Unsupported
    {
        return Err("当前打印机不支持彩色，已阻止静默降级".to_string());
    }

    if item.settings.sides_mode == "duplex"
        && printer.duplex.support == crate::contracts::CapabilitySupport::Unsupported
    {
        return Err("当前打印机不支持双面，已阻止静默降级".to_string());
    }

    if let Some(code) = item.settings.paper_source {
        if !printer
            .paper_sources
            .iter()
            .any(|source| source.code == code)
        {
            return Err(format!("当前打印机没有编号 {code} 的纸盒，请重新选择"));
        }
    }

    Ok(printer)
}

fn failed_item(item: PrintQueueItemPayload, message: &str) -> PrintBatchResultItem {
    PrintBatchResultItem {
        queue_item_id: item.queue_item_id,
        path: item.path,
        file_name: item.file_name,
        status: "failed".to_string(),
        message: Some(message.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sides_and_flip_map_to_duplex_intent() {
        assert_eq!(
            resolve_print_sides("duplex", "longEdge"),
            PrintSides::DuplexLongEdge
        );
        assert_eq!(
            resolve_print_sides("duplex", "shortEdge"),
            PrintSides::DuplexShortEdge
        );
        assert_eq!(
            resolve_print_sides("simplex", "longEdge"),
            PrintSides::Simplex
        );
        assert_eq!(resolve_print_sides("", ""), PrintSides::Simplex);
    }
}
