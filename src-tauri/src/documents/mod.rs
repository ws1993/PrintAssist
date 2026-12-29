pub mod markdown;
pub mod markdown_pdf;
pub mod office;
pub mod page_range;
pub mod pdf_load;
pub mod pdf_pages;
pub mod preview;
pub mod xlsx_wps;

#[cfg(windows)]
pub mod image_print;
#[cfg(windows)]
pub mod office_com;
#[cfg(windows)]
pub mod office_print;
#[cfg(windows)]
pub mod pdf_print;
#[cfg(windows)]
pub mod pdf_raster_d2d;
#[cfg(windows)]
pub mod pdfium;
#[cfg(windows)]
pub mod print_shell;

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocumentKind {
    Pdf,
    Image,
    Text,
    Markdown,
    Word,
    Excel,
    PowerPoint,
    Unknown,
}

/// Duplex intent resolved from print settings.
///
/// Mapped onto the printer DEVMODE `dmDuplex` field by the Windows print
/// path: `DMDUP_SIMPLEX`, `DMDUP_VERTICAL` (long-edge flip) and
/// `DMDUP_HORIZONTAL` (short-edge flip).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrintSides {
    Simplex,
    DuplexLongEdge,
    DuplexShortEdge,
}

/// Color intent resolved from print settings (`colorMode`).
///
/// Mapped onto `DEVMODEW.dmColor` (`DMCOLOR_MONOCHROME` / `DMCOLOR_COLOR`)
/// and pixel-level grayscale conversion so drivers that ignore `dmColor`
/// on 32-bit BGRA bitmaps still produce true monochrome output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PrintColorMode {
    #[default]
    Monochrome,
    Color,
}

impl PrintColorMode {
    pub fn parse(value: &str) -> Self {
        match value {
            "color" => Self::Color,
            _ => Self::Monochrome,
        }
    }
}

/// Paper-level page scaling mode applied when drawing pages onto the printer DC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PageScaleMode {
    /// Maximize inside the printable area while preserving aspect ratio (legacy default).
    #[default]
    Fit,
    /// Render at 100% physical size centered on the physical paper (no extra printable-area shrinking).
    Actual,
    /// Render at 100% physical size if it fits within the physical paper; otherwise scale down to printable area.
    Shrink,
}

impl PageScaleMode {
    pub fn parse(value: &str) -> Self {
        match value {
            "actual" => Self::Actual,
            "shrink" => Self::Shrink,
            _ => Self::Fit,
        }
    }
}

/// Source-level Excel worksheet scaling mode applied via COM `PageSetup` before export/print.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExcelScaleMode {
    #[default]
    Original,
    FitSheet,
    FitAllColumns,
    FitAllRows,
}

impl ExcelScaleMode {
    pub fn parse(value: &str) -> Self {
        match value {
            "fitSheet" => Self::FitSheet,
            "fitAllColumns" => Self::FitAllColumns,
            "fitAllRows" => Self::FitAllRows,
            _ => Self::Original,
        }
    }
}

/// Source-level Excel worksheet orientation applied via COM `PageSetup` before export/print.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExcelOrientation {
    #[default]
    Original,
    Landscape,
    Portrait,
}

impl ExcelOrientation {
    pub fn parse(value: &str) -> Self {
        match value {
            "landscape" => Self::Landscape,
            "portrait" => Self::Portrait,
            _ => Self::Original,
        }
    }
}

/// Combined Excel source-level page setup options.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExcelPageOptions {
    #[serde(default)]
    pub scale_mode: ExcelScaleMode,
    #[serde(default)]
    pub orientation: ExcelOrientation,
}

impl ExcelPageOptions {
    pub fn from_strings(scale_mode: &str, orientation: &str) -> Self {
        Self {
            scale_mode: ExcelScaleMode::parse(scale_mode),
            orientation: ExcelOrientation::parse(orientation),
        }
    }

    pub fn is_original(&self) -> bool {
        self.scale_mode == ExcelScaleMode::Original
            && self.orientation == ExcelOrientation::Original
    }
}

/// PowerPoint 讲义版面：每张纸输出几张幻灯片。
///
/// 直接映射到 COM `Presentation.PrintOptions.OutputType`（`PpPrintOutputType`）：
/// `Slides` = 1（幻灯片原样，历史默认），`TwoPerPage` = 2（`ppPrintOutputTwoSlideHandouts`）。
/// 导出 PDF 时同值透传给 `ExportAsFixedFormat` 的 `OutputType` 参数，
/// 因此预览与实际打印共用同一个版面定义。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PptLayout {
    /// 每页 1 张幻灯片（原样输出）。
    #[default]
    Slides,
    /// 每页 2 张幻灯片（讲义 handout）。
    TwoPerPage,
}

impl PptLayout {
    pub fn parse(value: &str) -> Self {
        match value {
            "twoPerPage" => Self::TwoPerPage,
            _ => Self::Slides,
        }
    }

    pub fn is_default(&self) -> bool {
        matches!(self, Self::Slides)
    }

    /// COM `PpPrintOutputType` 数值（本机 Office 16.0 类型库实测）。
    pub fn output_type_code(&self) -> i32 {
        match self {
            Self::Slides => 1,
            Self::TwoPerPage => 2,
        }
    }
}

pub fn detect_document_kind(path: &Path) -> DocumentKind {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "pdf" => DocumentKind::Pdf,
        "png" | "jpg" | "jpeg" | "jpe" | "jfif" | "bmp" | "dib" | "tif" | "tiff" | "gif"
        | "webp" | "ico" | "heic" | "heif" | "avif" | "emf" | "wmf" => DocumentKind::Image,
        "md" => DocumentKind::Markdown,
        "txt" | "log" => DocumentKind::Text,
        "doc" | "docx" => DocumentKind::Word,
        "xls" | "xlsx" | "et" => DocumentKind::Excel,
        "ppt" | "pptx" => DocumentKind::PowerPoint,
        _ => DocumentKind::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn detects_markdown_separately_from_plain_text() {
        assert_eq!(
            format!("{:?}", detect_document_kind(Path::new("C:\\tmp\\notes.md"))),
            "Markdown"
        );
        assert_eq!(
            detect_document_kind(Path::new("C:\\tmp\\notes.txt")),
            DocumentKind::Text
        );
        assert_eq!(
            detect_document_kind(Path::new("C:\\tmp\\server.log")),
            DocumentKind::Text
        );
    }

    #[test]
    fn detects_common_image_formats() {
        for extension in [
            "webp", "jfif", "jpe", "dib", "ico", "heic", "heif", "avif", "emf", "wmf", "png", "jpg",
        ] {
            let path_string = format!("C:\\tmp\\sample.{extension}");
            let path = Path::new(&path_string);
            assert_eq!(detect_document_kind(path), DocumentKind::Image);
        }
    }

    #[test]
    fn detects_wps_spreadsheet_as_excel() {
        assert_eq!(
            detect_document_kind(Path::new("C:\\tmp\\sample.et")),
            DocumentKind::Excel
        );
    }

    #[test]
    fn parses_page_scale_and_excel_options_with_safe_fallbacks() {
        assert_eq!(PageScaleMode::parse("fit"), PageScaleMode::Fit);
        assert_eq!(PageScaleMode::parse("actual"), PageScaleMode::Actual);
        assert_eq!(PageScaleMode::parse("shrink"), PageScaleMode::Shrink);
        assert_eq!(PageScaleMode::parse("unknown"), PageScaleMode::Fit);
        assert_eq!(PageScaleMode::parse(""), PageScaleMode::Fit);

        assert_eq!(ExcelScaleMode::parse("fitSheet"), ExcelScaleMode::FitSheet);
        assert_eq!(
            ExcelScaleMode::parse("fitAllColumns"),
            ExcelScaleMode::FitAllColumns
        );
        assert_eq!(
            ExcelScaleMode::parse("fitAllRows"),
            ExcelScaleMode::FitAllRows
        );
        assert_eq!(ExcelScaleMode::parse("weird"), ExcelScaleMode::Original);

        assert_eq!(
            ExcelOrientation::parse("landscape"),
            ExcelOrientation::Landscape
        );
        assert_eq!(
            ExcelOrientation::parse("portrait"),
            ExcelOrientation::Portrait
        );
        assert_eq!(ExcelOrientation::parse("other"), ExcelOrientation::Original);

        assert!(ExcelPageOptions::default().is_original());
        assert!(!ExcelPageOptions::from_strings("fitAllColumns", "original").is_original());
        assert!(!ExcelPageOptions::from_strings("original", "landscape").is_original());

        assert_eq!(PrintColorMode::parse("color"), PrintColorMode::Color);
        assert_eq!(
            PrintColorMode::parse("monochrome"),
            PrintColorMode::Monochrome
        );
        assert_eq!(PrintColorMode::parse(""), PrintColorMode::Monochrome);
    }

    #[test]
    fn parses_ppt_layout_with_safe_fallback_and_com_codes() {
        assert_eq!(PptLayout::parse("twoPerPage"), PptLayout::TwoPerPage);
        assert_eq!(PptLayout::parse("slides"), PptLayout::Slides);
        assert_eq!(PptLayout::parse("weird"), PptLayout::Slides);
        assert_eq!(PptLayout::parse(""), PptLayout::Slides);

        assert!(PptLayout::default().is_default());
        assert!(!PptLayout::TwoPerPage.is_default());

        // 与 Office 类型库 PpPrintOutputType 一致：slides=1、twoSlideHandouts=2。
        assert_eq!(PptLayout::Slides.output_type_code(), 1);
        assert_eq!(PptLayout::TwoPerPage.output_type_code(), 2);
    }
}
