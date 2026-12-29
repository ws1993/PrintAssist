//! Office document conversion helpers.
//!
//! On Windows, conversion uses in-process Office COM (IDispatch) — no PowerShell
//! host window. Desktop Office must be installed for conversion fidelity.

use std::path::{Path, PathBuf};

use super::{DocumentKind, ExcelOrientation, ExcelPageOptions, ExcelScaleMode};

/// Converts Office documents to a temporary PDF via installed desktop Office.
pub fn convert_office_to_pdf(path: &Path, kind: DocumentKind) -> Result<PathBuf, String> {
    convert_office_to_pdf_with_options(path, kind, ExcelPageOptions::default())
}

/// Converts Office documents to a temporary PDF, applying optional Excel page setup overrides
/// in memory without saving changes back to the source workbook.
pub fn convert_office_to_pdf_with_options(
    path: &Path,
    kind: DocumentKind,
    excel_options: ExcelPageOptions,
) -> Result<PathBuf, String> {
    if !path.exists() {
        return Err(format!("文件不存在：{}", path.display()));
    }

    match kind {
        DocumentKind::Word | DocumentKind::Excel | DocumentKind::PowerPoint => {}
        _ => return Err("不是 Office 文档".to_string()),
    }

    #[cfg(windows)]
    {
        convert_office_to_pdf_windows(path, kind, excel_options)
    }

    #[cfg(not(windows))]
    {
        let _ = (path, kind, excel_options);
        Err("当前平台不支持 Office 转 PDF".to_string())
    }
}

#[cfg(windows)]
fn convert_office_to_pdf_windows(
    path: &Path,
    kind: DocumentKind,
    excel_options: ExcelPageOptions,
) -> Result<PathBuf, String> {
    use super::office_com::{absolute_path_text, temporary_pdf_output_path, ComApartment};

    // WPS 嵌入单元格图片（DISPIMG）先归一化成标准浮动图片，再交 Excel COM。
    let prepared_excel = if kind == DocumentKind::Excel {
        Some(super::xlsx_wps::prepare_excel_input_or_original(path))
    } else {
        None
    };
    let effective_input: &Path = prepared_excel
        .as_ref()
        .map(|prepared| prepared.open_path())
        .unwrap_or(path);

    let result = (|| {
        let _apartment = ComApartment::enter()?;
        let absolute_input = absolute_path_text(effective_input)?;
        let output_path = temporary_pdf_output_path(path);
        let output_text = output_path
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();

        // Remove a stale file with the same name so existence checks are trustworthy.
        let _ = std::fs::remove_file(&output_path);

        let convert_result = match kind {
            DocumentKind::Word => convert_word_to_pdf(&absolute_input, &output_text),
            DocumentKind::Excel => {
                convert_excel_to_pdf(&absolute_input, &output_text, excel_options)
            }
            DocumentKind::PowerPoint => convert_powerpoint_to_pdf(&absolute_input, &output_text),
            _ => Err("不是 Office 文档".to_string()),
        };

        convert_result?;

        if !output_path.exists() {
            return Err("Office 转换未生成 PDF 文件".to_string());
        }

        Ok(output_path)
    })();

    if let Some(prepared) = &prepared_excel {
        prepared.cleanup();
    }
    result
}

#[cfg(windows)]
fn convert_word_to_pdf(absolute_input: &str, output_text: &str) -> Result<(), String> {
    use windows::core::VARIANT;

    use super::office_com::DispatchObject;

    let application = DispatchObject::create_application("Word.Application")?;
    let result = (|| {
        let _ = application.put_bool_property("Visible", false);
        let _ = application.put_i32_property("DisplayAlerts", 0);

        let documents = application.get_object_property("Documents")?;
        let document_variant = documents.call(
            "Open",
            vec![
                VARIANT::from(absolute_input),
                VARIANT::from(false),
                VARIANT::from(true),
            ],
        )?;
        let document = DispatchObject::from_variant(&document_variant)?;

        // ExportAsFixedFormat(OutputFileName, ExportFormat=wdExportFormatPDF=17)
        let export_result = document.call_unit(
            "ExportAsFixedFormat",
            vec![VARIANT::from(output_text), VARIANT::from(17_i32)],
        );

        let _ = document.call_unit("Close", vec![VARIANT::from(0_i32)]);
        export_result
    })();

    let _ = application.call_unit("Quit", vec![VARIANT::from(0_i32)]);
    result.map_err(|error| format!("Word 转 PDF 失败：{error}"))
}

#[cfg(windows)]
pub(crate) fn apply_excel_page_options(
    application: &super::office_com::DispatchObject,
    workbook: &super::office_com::DispatchObject,
    options: ExcelPageOptions,
) -> Result<(), String> {
    if options.is_original() {
        return Ok(());
    }

    // Batch PageSetup mutations without per-property printer driver RPC round-trips.
    let _ = application.put_bool_property("PrintCommunication", false);

    let apply_result = (|| {
        // Use `Worksheets` (not `Sheets`) so standalone Chart sheets are excluded.
        let worksheets = workbook.get_object_property("Worksheets")?;
        let count = worksheets.get_i32_property("Count")?;

        for index in 1..=count {
            let sheet = worksheets.get_indexed_object_property("Item", index)?;
            // xlSheetVisible = -1; skip hidden (0) and very hidden (2) worksheets.
            let visible = sheet.get_i32_property("Visible").unwrap_or(-1);
            if visible != -1 {
                continue;
            }

            let page_setup = sheet.get_object_property("PageSetup").map_err(|error| {
                format!("读取第 {index} 个工作表页面设置失败（工作表可能受保护）：{error}")
            })?;

            match options.orientation {
                ExcelOrientation::Original => {}
                ExcelOrientation::Portrait => {
                    // xlPortrait = 1
                    page_setup
                        .put_i32_property("Orientation", 1)
                        .map_err(|error| {
                            format!("设置第 {index} 个工作表纵向失败（工作表可能受保护）：{error}")
                        })?;
                }
                ExcelOrientation::Landscape => {
                    // xlLandscape = 2
                    page_setup
                        .put_i32_property("Orientation", 2)
                        .map_err(|error| {
                            format!("设置第 {index} 个工作表横向失败（工作表可能受保护）：{error}")
                        })?;
                }
            }

            if options.scale_mode != ExcelScaleMode::Original {
                // Must disable percentage Zoom before FitToPagesWide/Tall will take effect.
                page_setup
                    .put_bool_property("Zoom", false)
                    .map_err(|error| {
                        format!("设置第 {index} 个工作表缩放模式失败（工作表可能受保护）：{error}")
                    })?;

                match options.scale_mode {
                    ExcelScaleMode::Original => {}
                    ExcelScaleMode::FitSheet => {
                        page_setup
                            .put_i32_property("FitToPagesWide", 1)
                            .map_err(|error| format!("设置第 {index} 个工作表页宽失败：{error}"))?;
                        page_setup
                            .put_i32_property("FitToPagesTall", 1)
                            .map_err(|error| format!("设置第 {index} 个工作表页高失败：{error}"))?;
                    }
                    ExcelScaleMode::FitAllColumns => {
                        // Excel COM requires boolean `false` (not integer 0) for automatic page count.
                        page_setup
                            .put_i32_property("FitToPagesWide", 1)
                            .map_err(|error| format!("设置第 {index} 个工作表页宽失败：{error}"))?;
                        page_setup
                            .put_bool_property("FitToPagesTall", false)
                            .map_err(|error| {
                                format!("设置第 {index} 个工作表自动页高失败：{error}")
                            })?;
                    }
                    ExcelScaleMode::FitAllRows => {
                        page_setup
                            .put_bool_property("FitToPagesWide", false)
                            .map_err(|error| {
                                format!("设置第 {index} 个工作表自动页宽失败：{error}")
                            })?;
                        page_setup
                            .put_i32_property("FitToPagesTall", 1)
                            .map_err(|error| format!("设置第 {index} 个工作表页高失败：{error}"))?;
                    }
                }
            }
        }
        Ok(())
    })();

    // Always restore PrintCommunication so Excel commits queued PageSetup properties.
    let _ = application.put_bool_property("PrintCommunication", true);
    apply_result
}

#[cfg(windows)]
fn convert_excel_to_pdf(
    absolute_input: &str,
    output_text: &str,
    excel_options: ExcelPageOptions,
) -> Result<(), String> {
    use windows::core::VARIANT;

    use super::office_com::DispatchObject;

    let application = DispatchObject::create_application("Excel.Application")?;
    let result = (|| {
        let _ = application.put_bool_property("Visible", false);
        let _ = application.put_bool_property("DisplayAlerts", false);

        let workbooks = application.get_object_property("Workbooks")?;
        let workbook_variant = workbooks.call(
            "Open",
            vec![
                VARIANT::from(absolute_input),
                VARIANT::from(0_i32),
                VARIANT::from(true),
            ],
        )?;
        let workbook = DispatchObject::from_variant(&workbook_variant)?;

        let export_result = (|| {
            apply_excel_page_options(&application, &workbook, excel_options)?;
            // ExportAsFixedFormat(Type=xlTypePDF=0, Filename)
            workbook.call_unit(
                "ExportAsFixedFormat",
                vec![VARIANT::from(0_i32), VARIANT::from(output_text)],
            )
        })();

        let _ = workbook.call_unit("Close", vec![VARIANT::from(false)]);
        export_result
    })();

    let _ = application.call_unit("Quit", Vec::new());
    result.map_err(|error| format!("Excel 转 PDF 失败：{error}"))
}

#[cfg(windows)]
fn convert_powerpoint_to_pdf(absolute_input: &str, output_text: &str) -> Result<(), String> {
    use windows::core::VARIANT;

    use super::office_com::DispatchObject;

    let application = DispatchObject::create_application("PowerPoint.Application")?;
    let result = (|| {
        // PowerPoint 没有真正的不可见自动化：写 Visible=0 只会被忽略或报错，
        // 这里不设可见性，靠 Open 的 WithWindow=false 让文档窗口不出现。
        let presentations = application.get_object_property("Presentations")?;
        let presentation_variant = presentations.call(
            "Open",
            vec![
                VARIANT::from(absolute_input),
                VARIANT::from(true),
                VARIANT::from(false),
                VARIANT::from(false),
            ],
        )?;
        let presentation = DispatchObject::from_variant(&presentation_variant)?;

        // 首选 SaveAs(ppSaveAsPDF=32)：受支持的 Office 版本都可用，本机实测约 2 秒。
        // 不用 ExportAsFixedFormat 打头：本机 Office 16.0 实测它要求第 8 个可选参数
        // PrintRange 必须是对象（VBScript 传 Nothing 才通过），否则返回
        // DISP_E_TYPEMISMATCH，而 windows crate 没有构造该空对象的公开通道。
        // 两条通道都只产出「每页一张幻灯片」的 PDF，讲义拼版由打印链路自行完成。
        let save_result = presentation.call_unit(
            "SaveAs",
            vec![VARIANT::from(output_text), VARIANT::from(32_i32)],
        );
        let export_result = match save_result {
            Ok(()) => Ok(()),
            Err(save_error) => {
                let _ = std::fs::remove_file(output_text);
                presentation
                    .call_unit(
                        "ExportAsFixedFormat",
                        vec![VARIANT::from(output_text), VARIANT::from(2_i32)],
                    )
                    .map_err(|export_error| {
                        format!("SaveAs 导出 PDF 失败：{save_error}；改用 ExportAsFixedFormat 也失败：{export_error}")
                    })
            }
        };

        let _ = presentation.call_unit("Close", Vec::new());
        export_result
    })();

    let _ = application.call_unit("Quit", Vec::new());
    result.map_err(|error| format!("PowerPoint 转 PDF 失败：{error}"))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// 真机验证：PowerPoint 必须能导出可加载的 PDF（SaveAs 为主通道，
    /// ExportAsFixedFormat 只作兜底）。
    ///
    /// 依赖本机桌面版 PowerPoint 与一份样例演示文稿，故标记 `#[ignore]`：
    /// `PRINTASSIST_PPT_FIXTURE=C:\path\sample.pptx cargo test -- --ignored exports_powerpoint_pdf`
    #[test]
    #[ignore = "需要本机 Office 与 PRINTASSIST_PPT_FIXTURE 样例文件"]
    fn exports_powerpoint_pdf() {
        let fixture = match std::env::var("PRINTASSIST_PPT_FIXTURE") {
            Ok(value) if !value.trim().is_empty() => std::path::PathBuf::from(value),
            _ => {
                eprintln!("跳过：未设置 PRINTASSIST_PPT_FIXTURE");
                return;
            }
        };
        assert!(fixture.is_file(), "样例文件不存在：{}", fixture.display());

        let pdf = convert_office_to_pdf_with_options(
            &fixture,
            DocumentKind::PowerPoint,
            ExcelPageOptions::default(),
        )
        .expect("PowerPoint 导出 PDF 失败");
        let pages = lopdf::Document::load(&pdf)
            .expect("加载导出 PDF 失败")
            .get_pages()
            .len();
        let _ = std::fs::remove_file(&pdf);

        assert!(pages > 0, "导出的 PDF 没有页面");
    }

    /// 真机验证：含 WPS 嵌入单元格图片（DISPIMG）的表格，经归一化后
    /// 由 Excel COM 导出的 PDF 必须包含图片对象。
    ///
    /// 依赖本机桌面版 Excel 与一份 WPS 样例表格，故标记 `#[ignore]`：
    /// `PRINTASSIST_WPS_FIXTURE=C:\path\wps.xlsx cargo test -- --ignored exports_wps_dispimg_pdf`
    #[test]
    #[ignore = "需要本机 Office 与 PRINTASSIST_WPS_FIXTURE 样例文件"]
    fn exports_wps_dispimg_pdf() {
        let fixture = match std::env::var("PRINTASSIST_WPS_FIXTURE") {
            Ok(value) if !value.trim().is_empty() => std::path::PathBuf::from(value),
            _ => {
                eprintln!("跳过：未设置 PRINTASSIST_WPS_FIXTURE");
                return;
            }
        };
        assert!(fixture.is_file(), "样例文件不存在：{}", fixture.display());

        let pdf = convert_office_to_pdf_with_options(
            &fixture,
            DocumentKind::Excel,
            ExcelPageOptions::default(),
        )
        .expect("Excel 导出 PDF 失败");
        let document = lopdf::Document::load(&pdf).expect("加载导出 PDF 失败");
        let image_objects = document
            .objects
            .values()
            .filter(|object| {
                let dictionary = match object {
                    lopdf::Object::Stream(stream) => Some(&stream.dict),
                    lopdf::Object::Dictionary(dictionary) => Some(dictionary),
                    _ => None,
                };
                dictionary
                    .and_then(|dictionary| dictionary.get(b"Subtype").ok())
                    .map(|value| matches!(value, lopdf::Object::Name(name) if name == b"Image"))
                    .unwrap_or(false)
            })
            .count();
        let _ = std::fs::remove_file(&pdf);

        assert!(
            image_objects > 0,
            "DISPIMG 单元格图片未进入导出的 PDF（图片对象数：{image_objects}）"
        );
    }
}
