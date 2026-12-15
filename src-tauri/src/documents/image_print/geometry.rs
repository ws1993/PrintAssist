use std::borrow::Cow;

use windows::Win32::Foundation::RECT;

use crate::documents::PageScaleMode;

use super::decode::DecodedImage;

/// 讲义版面：每张纸并排放几张。
pub const HANDOUT_PAGES_PER_SHEET: usize = 2;

/// Tolerance (~2 mm) before `Shrink` considers a page oversized relative to physical paper.
/// Prevents rounding differences (e.g. 210.0mm vs 209.9mm A4) from triggering unnecessary downscaling.
const OVERSIZE_TOLERANCE_INCHES: f64 = 0.08;

/// Printer device coordinate metrics for a single page DC.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PrinterPageMetrics {
    pub printable_width: u32,
    pub printable_height: u32,
    pub physical_width: u32,
    pub physical_height: u32,
    pub offset_x: i32,
    pub offset_y: i32,
    pub dpi_x: u32,
    pub dpi_y: u32,
}

/// 两页并排时整张纸的合成尺寸：宽度相加，高度取高者。
///
/// 这个尺寸只用于选出匹配的打印机坐标系（横向/纵向），不参与像素运算。
#[cfg(test)]
pub(super) fn sheet_dimensions(group: &[DecodedImage]) -> (u32, u32) {
    let width = group
        .iter()
        .map(|page| page.width as u64)
        .sum::<u64>()
        .min(u64::from(u32::MAX)) as u32;
    let height = group.iter().map(|page| page.height).max().unwrap_or(1);
    (width.max(1), height.max(1))
}

pub(super) fn sheet_dimensions_cow(group: &[Cow<'_, DecodedImage>]) -> (u32, u32) {
    let width = group
        .iter()
        .map(|page| page.width as u64)
        .sum::<u64>()
        .min(u64::from(u32::MAX)) as u32;
    let height = group.iter().map(|page| page.height).max().unwrap_or(1);
    (width.max(1), height.max(1))
}

/// 第 `index` 格在可打印区内的目标矩形（纯函数，便于单测）。
///
/// 格子等宽铺满可打印区，每页在自己的格子里按「适合页面」等比缩放居中。
pub fn handout_cell_rect(
    printable_width: u32,
    printable_height: u32,
    index: usize,
    page_width: u32,
    page_height: u32,
) -> RECT {
    let cell_width = (printable_width / HANDOUT_PAGES_PER_SHEET as u32).max(1);
    let cell_height = printable_height.max(1);
    let cell = compute_destination_rect(cell_width, cell_height, page_width, page_height);
    let offset_x = index.min(HANDOUT_PAGES_PER_SHEET - 1) as i32 * cell_width as i32;
    RECT {
        left: cell.left + offset_x,
        top: cell.top,
        right: cell.right + offset_x,
        bottom: cell.bottom,
    }
}

/// Compute target GDI RECT (relative to printable-area origin) according to `scale_mode`.
pub fn compute_page_destination_rect(
    metrics: PrinterPageMetrics,
    image_width: u32,
    image_height: u32,
    physical_size_inches: Option<(f64, f64)>,
    scale_mode: PageScaleMode,
) -> RECT {
    if scale_mode == PageScaleMode::Fit {
        return compute_destination_rect(
            metrics.printable_width,
            metrics.printable_height,
            image_width,
            image_height,
        );
    }

    let Some((phys_w_in, phys_h_in)) = physical_size_inches else {
        return compute_destination_rect(
            metrics.printable_width,
            metrics.printable_height,
            image_width,
            image_height,
        );
    };

    if !phys_w_in.is_finite()
        || !phys_h_in.is_finite()
        || phys_w_in <= 0.0
        || phys_h_in <= 0.0
        || metrics.dpi_x == 0
        || metrics.dpi_y == 0
    {
        return compute_destination_rect(
            metrics.printable_width,
            metrics.printable_height,
            image_width,
            image_height,
        );
    }

    let draw_w = phys_w_in * f64::from(metrics.dpi_x);
    let draw_h = phys_h_in * f64::from(metrics.dpi_y);

    if scale_mode == PageScaleMode::Shrink {
        let tol_x = OVERSIZE_TOLERANCE_INCHES * f64::from(metrics.dpi_x);
        let tol_y = OVERSIZE_TOLERANCE_INCHES * f64::from(metrics.dpi_y);
        if draw_w > f64::from(metrics.physical_width) + tol_x
            || draw_h > f64::from(metrics.physical_height) + tol_y
        {
            return compute_destination_rect(
                metrics.printable_width,
                metrics.printable_height,
                image_width,
                image_height,
            );
        }
    }

    let draw_w_px = draw_w.round().max(1.0);
    let draw_h_px = draw_h.round().max(1.0);
    // Align to physical paper center, then convert from physical-paper coordinates
    // to GDI printable-area coordinates by subtracting hardware offsets.
    let left =
        ((f64::from(metrics.physical_width) - draw_w_px) / 2.0).round() as i32 - metrics.offset_x;
    let top =
        ((f64::from(metrics.physical_height) - draw_h_px) / 2.0).round() as i32 - metrics.offset_y;

    RECT {
        left,
        top,
        right: left + draw_w_px as i32,
        bottom: top + draw_h_px as i32,
    }
}

/// Fit image into the page while preserving aspect ratio and maximizing size.
pub fn compute_destination_rect(
    page_width: u32,
    page_height: u32,
    image_width: u32,
    image_height: u32,
) -> RECT {
    let page_w = page_width.max(1) as f64;
    let page_h = page_height.max(1) as f64;
    let image_w = image_width.max(1) as f64;
    let image_h = image_height.max(1) as f64;

    let scale = (page_w / image_w).min(page_h / image_h);
    let draw_w = (image_w * scale).round().max(1.0);
    let draw_h = (image_h * scale).round().max(1.0);
    let left = ((page_w - draw_w) / 2.0).round() as i32;
    let top = ((page_h - draw_h) / 2.0).round() as i32;

    RECT {
        left,
        top,
        right: left + draw_w as i32,
        bottom: top + draw_h as i32,
    }
}
