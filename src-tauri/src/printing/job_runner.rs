use std::path::Path;

use crate::contracts::{PrintBatchResultItem, PrintQueueItemPayload, SystemPrinter};
use crate::documents::page_range::parse_page_range_expression;
use crate::documents::preview::get_or_convert_office_pdf;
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

    if let Err(error) = validate_printer_capabilities(&item, cached_printer) {
        return failed_item(item, &error);
    }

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

    // 图片是单页文档，不支持自定义页码范围。
    if custom_range && kind == DocumentKind::Image {
        return failed_item(item, "图片不支持自定义页码范围，请使用全部页");
    }

    #[cfg(windows)]
    let print_result = print_item_windows(app, &item, path, kind, custom_range);

    #[cfg(not(windows))]
    let print_result: Result<(), String> = {
        let _ = (app, path, kind, custom_range);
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

/// 按文档类型选择打印链路；颜色设置只能在 GDI/PDF 链路中生效。
#[cfg(windows)]
fn print_item_windows(
    app: &tauri::AppHandle,
    item: &PrintQueueItemPayload,
    path: &Path,
    kind: DocumentKind,
    custom_range: bool,
) -> Result<(), String> {
    let printer = item.settings.printer_name.as_str();
    let copies = item.settings.copies.max(1);
    let sides = resolve_print_sides(&item.settings.sides_mode, &item.settings.flip_mode);
    let color_mode = PrintColorMode::parse(&item.settings.color_mode);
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
            scale_mode,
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
                item.password.as_deref(),
            )
        }

        DocumentKind::Word | DocumentKind::Excel | DocumentKind::PowerPoint => {
            // COM PrintOut 与 Shell printto 都不接收本应用构造的 DEVMODE；
            // 继续走它们会丢掉颜色、双面、纸盒与缩放设置，因此 Office 一律先转 PDF，
            // 再由同一条 GDI 链路按设置打印。转换失败就明确失败，不再回退关联程序。
            let reason = if custom_range {
                "自定义页码需要 Office 转 PDF"
            } else if !ppt_layout.is_default() {
                "PPT 讲义版面需要 Office 转 PDF"
            } else {
                "Office 打印需要经 PDF 链路应用颜色、双面、纸盒与页面缩放设置"
            };
            print_office_via_pdf(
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
            )
        }

        DocumentKind::Text => {
            // 纯文本不再交给 Shell printto：关联程序不接收我们的 DEVMODE，颜色会被丢弃。
            // 与 Markdown 共用同一排版导出链路：应用内生成 PDF，再走 GDI 链路应用全部设置。
            let prepared = crate::documents::markdown_pdf::prepare_plain_text_pdf(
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
                None,
            )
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
                None,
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
    password: Option<&str>,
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
        password,
    )
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn print_office_via_pdf(
    item: &PrintQueueItemPayload,
    path: &Path,
    kind: DocumentKind,
    custom_range: bool,
    sides: PrintSides,
    color_mode: PrintColorMode,
    scale_mode: PageScaleMode,
    excel_options: ExcelPageOptions,
    ppt_layout: PptLayout,
    reason: &str,
) -> Result<(), String> {
    let printer = item.settings.printer_name.as_str();
    let paper_source = item.settings.paper_source;
    let copies = item.settings.copies.max(1);

    let pdf_started_at = std::time::Instant::now();
    let pdf_path =
        get_or_convert_office_pdf(path, kind, excel_options).map_err(|convert_error| {
            // 关联程序（Shell printto）不接收本应用的 DEVMODE：颜色、双面、纸盒与缩放
            // 都无法保证。转换失败时明确报错，不再静默回退到关联程序。
            format!("{reason}；Office 转 PDF 失败：{convert_error}")
        })?;
    crate::logging::info(
        "print",
        &format!(
            "print-office-pdf ms={} path={}",
            pdf_started_at.elapsed().as_millis(),
            path.display()
        ),
    );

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
        None,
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
