use std::mem::{size_of, zeroed};
use std::path::Path;

use windows::Win32::Graphics::Gdi::{
    DEVMODEW, DMCOLOR_COLOR, DMCOLOR_MONOCHROME, DMDUP_HORIZONTAL, DMDUP_SIMPLEX, DMDUP_VERTICAL,
    DMORIENT_LANDSCAPE, DMORIENT_PORTRAIT, DM_COLOR, DM_DUPLEX, DM_PAPERLENGTH, DM_PAPERSIZE,
    DM_PAPERWIDTH,
};

use crate::documents::{PageScaleMode, PrintColorMode, PrintSides};

use super::decode::physical_size_inches_from_dpi;
use super::devmode::{
    set_color_from_mode, set_duplex_from_sides, set_page_orientation_from_content,
};
use super::geometry::sheet_dimensions;
use super::{
    compute_destination_rect, compute_page_destination_rect, handout_cell_rect,
    print_image_to_printer, DecodedImage, PrinterPageMetrics,
};

#[test]
fn landscape_image_fills_landscape_page() {
    let rect = compute_destination_rect(3508, 2480, 2000, 1000);
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    assert!(width > 3000, "expected wide draw width, got {width}");
    assert!(height > 1500, "expected proportional height, got {height}");
    let ratio = width as f64 / height as f64;
    assert!((ratio - 2.0).abs() < 0.05, "ratio={ratio}");
}

#[test]
fn portrait_image_fills_portrait_page() {
    let rect = compute_destination_rect(2480, 3508, 1000, 2000);
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    assert!(height > 3000, "expected tall draw height, got {height}");
    let ratio = height as f64 / width as f64;
    assert!((ratio - 2.0).abs() < 0.05, "ratio={ratio}");
}

#[test]
fn square_image_is_centered_and_max_edge() {
    let rect = compute_destination_rect(2000, 1000, 500, 500);
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    assert_eq!(width, height);
    assert_eq!(height, 1000);
    assert_eq!(rect.left, 500);
    assert_eq!(rect.top, 0);
}

#[test]
fn rejects_missing_image_file() {
    let result = print_image_to_printer(
        Path::new("C:\\\\this-file-should-not-exist-printassist.png"),
        "Microsoft Print to PDF",
        1,
        PrintSides::Simplex,
        PrintColorMode::Monochrome,
        None,
        PageScaleMode::Fit,
    );
    assert!(result.is_err());
}

#[test]
fn image_physical_size_uses_dpi_metadata() {
    // 300 DPI 的 A4 扫描件：2480 x 3508 像素 → 210mm x 297mm
    let (width_in, height_in) = physical_size_inches_from_dpi(2480, 3508, 300.0, 300.0);
    assert!((width_in - 210.0 / 25.4).abs() < 0.01, "width={width_in}");
    assert!(
        (height_in - 297.0 / 25.4).abs() < 0.01,
        "height={height_in}"
    );
}

#[test]
fn image_physical_size_falls_back_to_96_dpi_when_metadata_invalid() {
    // 0 / NaN / 负数 / 离谱值都回退到 96 DPI：960 x 480 → 10 x 5 英寸
    for (dpi_x, dpi_y) in [(0.0, f64::NAN), (-300.0, 1e9)] {
        let (width_in, height_in) = physical_size_inches_from_dpi(960, 480, dpi_x, dpi_y);
        assert!((width_in - 10.0).abs() < 0.001, "width={width_in}");
        assert!((height_in - 5.0).abs() < 0.001, "height={height_in}");
    }
}

#[test]
fn actual_mode_places_300dpi_image_1to1_on_a4_paper() {
    let metrics = a4_metrics_with_margins();
    let a4_inches = physical_size_inches_from_dpi(2480, 3508, 300.0, 300.0);
    let rect =
        compute_page_destination_rect(metrics, 2480, 3508, Some(a4_inches), PageScaleMode::Actual);
    assert_eq!(rect.right - rect.left, 2480);
    assert_eq!(rect.bottom - rect.top, 3508);
}

#[test]
fn color_mode_maps_to_devmode_color_field_and_grayscale_pixels() {
    let mut devmode: DEVMODEW = unsafe { zeroed() };
    let devmode_bytes = unsafe {
        std::slice::from_raw_parts_mut(
            (&mut devmode as *mut DEVMODEW).cast::<u8>(),
            size_of::<DEVMODEW>(),
        )
    };

    set_color_from_mode(devmode_bytes, PrintColorMode::Monochrome);
    assert_eq!(devmode.dmFields & DM_COLOR, DM_COLOR);
    assert_eq!(devmode.dmColor, DMCOLOR_MONOCHROME);

    set_color_from_mode(devmode_bytes, PrintColorMode::Color);
    assert_eq!(devmode.dmColor, DMCOLOR_COLOR);

    let mut img = DecodedImage {
        width: 2,
        height: 1,
        pixels: vec![0, 0, 255, 255, 255, 128, 0, 200],
        physical_size_inches: None,
    };
    assert!(!img.is_grayscale());
    img.to_monochrome_in_place();
    assert!(img.is_grayscale());
    assert_eq!(img.pixels[3], 255);
    assert_eq!(img.pixels[7], 200);
}

#[test]
fn landscape_content_uses_landscape_orientation_without_redefining_paper() {
    let mut devmode: DEVMODEW = unsafe { zeroed() };
    devmode.dmFields = DM_PAPERSIZE | DM_PAPERWIDTH | DM_PAPERLENGTH;
    devmode.Anonymous1.Anonymous1.dmPaperSize = 9; // DMPAPER_A4
    devmode.Anonymous1.Anonymous1.dmPaperWidth = 2100;
    devmode.Anonymous1.Anonymous1.dmPaperLength = 2970;

    let devmode_bytes = unsafe {
        std::slice::from_raw_parts_mut(
            (&mut devmode as *mut DEVMODEW).cast::<u8>(),
            size_of::<DEVMODEW>(),
        )
    };
    set_page_orientation_from_content(devmode_bytes, 2000, 1000);

    // Reading DEVMODE union fields requires unsafe.
    let (orientation, paper_size, paper_width, paper_length) = unsafe {
        (
            devmode.Anonymous1.Anonymous1.dmOrientation,
            devmode.Anonymous1.Anonymous1.dmPaperSize,
            devmode.Anonymous1.Anonymous1.dmPaperWidth,
            devmode.Anonymous1.Anonymous1.dmPaperLength,
        )
    };
    assert_eq!(orientation, DMORIENT_LANDSCAPE as i16);
    assert_eq!(paper_size, 9);
    assert_eq!(paper_width, 2100);
    assert_eq!(paper_length, 2970);
    assert_eq!(devmode.dmFields & DM_PAPERSIZE, DM_PAPERSIZE);
    assert_eq!(devmode.dmFields & DM_PAPERWIDTH, DM_PAPERWIDTH);
    assert_eq!(devmode.dmFields & DM_PAPERLENGTH, DM_PAPERLENGTH);
}

#[test]
fn portrait_content_uses_portrait_orientation_without_redefining_paper() {
    let mut devmode: DEVMODEW = unsafe { zeroed() };
    devmode.dmFields = DM_PAPERSIZE;
    devmode.Anonymous1.Anonymous1.dmPaperSize = 9; // DMPAPER_A4
    devmode.Anonymous1.Anonymous1.dmPaperWidth = 2100;
    devmode.Anonymous1.Anonymous1.dmPaperLength = 2970;

    let devmode_bytes = unsafe {
        std::slice::from_raw_parts_mut(
            (&mut devmode as *mut DEVMODEW).cast::<u8>(),
            size_of::<DEVMODEW>(),
        )
    };
    set_page_orientation_from_content(devmode_bytes, 1000, 2000);

    let (orientation, paper_size, paper_width, paper_length) = unsafe {
        (
            devmode.Anonymous1.Anonymous1.dmOrientation,
            devmode.Anonymous1.Anonymous1.dmPaperSize,
            devmode.Anonymous1.Anonymous1.dmPaperWidth,
            devmode.Anonymous1.Anonymous1.dmPaperLength,
        )
    };
    assert_eq!(orientation, DMORIENT_PORTRAIT as i16);
    assert_eq!(paper_size, 9);
    assert_eq!(paper_width, 2100);
    assert_eq!(paper_length, 2970);
    assert_eq!(devmode.dmFields & DM_PAPERSIZE, DM_PAPERSIZE);
}

#[test]
fn duplex_sides_map_to_devmode_duplex_field() {
    let mut devmode: DEVMODEW = unsafe { zeroed() };
    let devmode_bytes = unsafe {
        std::slice::from_raw_parts_mut(
            (&mut devmode as *mut DEVMODEW).cast::<u8>(),
            size_of::<DEVMODEW>(),
        )
    };

    set_duplex_from_sides(devmode_bytes, PrintSides::DuplexLongEdge);
    assert_eq!(devmode.dmFields & DM_DUPLEX, DM_DUPLEX);
    assert_eq!(devmode.dmDuplex, DMDUP_VERTICAL);

    set_duplex_from_sides(devmode_bytes, PrintSides::DuplexShortEdge);
    assert_eq!(devmode.dmDuplex, DMDUP_HORIZONTAL);

    set_duplex_from_sides(devmode_bytes, PrintSides::Simplex);
    assert_eq!(devmode.dmDuplex, DMDUP_SIMPLEX);
}

fn a4_metrics_with_margins() -> PrinterPageMetrics {
    // Standard A4 at 300 DPI: 210mm x 297mm = 2480 x 3508 px; ~5mm (60px) hardware margin per side.
    PrinterPageMetrics {
        printable_width: 2360,
        printable_height: 3388,
        physical_width: 2480,
        physical_height: 3508,
        offset_x: 60,
        offset_y: 60,
        dpi_x: 300,
        dpi_y: 300,
    }
}

#[test]
fn actual_mode_maps_a4_pdf_1to1_onto_a4_paper_with_hardware_margins() {
    let metrics = a4_metrics_with_margins();
    let a4_inches = (210.0 / 25.4, 297.0 / 25.4);
    let rect =
        compute_page_destination_rect(metrics, 2480, 3508, Some(a4_inches), PageScaleMode::Actual);
    assert_eq!(rect.left, -60);
    assert_eq!(rect.top, -60);
    assert_eq!(rect.right - rect.left, 2480);
    assert_eq!(rect.bottom - rect.top, 3508);
}

#[test]
fn actual_mode_fills_virtual_printer_with_zero_offset() {
    let metrics = PrinterPageMetrics {
        printable_width: 2480,
        printable_height: 3508,
        physical_width: 2480,
        physical_height: 3508,
        offset_x: 0,
        offset_y: 0,
        dpi_x: 300,
        dpi_y: 300,
    };
    let a4_inches = (210.0 / 25.4, 297.0 / 25.4);
    let rect =
        compute_page_destination_rect(metrics, 2480, 3508, Some(a4_inches), PageScaleMode::Actual);
    assert_eq!(rect.left, 0);
    assert_eq!(rect.top, 0);
    assert_eq!(rect.right, 2480);
    assert_eq!(rect.bottom, 3508);
}

#[test]
fn shrink_mode_keeps_actual_size_for_a4_within_tolerance() {
    let metrics = a4_metrics_with_margins();
    // Slightly larger than A4 by 0.5mm (~0.02 in), well within the 0.08 in tolerance.
    let slightly_over_a4 = (210.5 / 25.4, 297.5 / 25.4);
    let rect = compute_page_destination_rect(
        metrics,
        2486,
        3514,
        Some(slightly_over_a4),
        PageScaleMode::Shrink,
    );
    assert!(
        rect.left < 0,
        "should stay in 1:1 actual coordinates, got left={}",
        rect.left
    );
    assert!(rect.right - rect.left >= 2480);
}

#[test]
fn shrink_mode_scales_down_a3_pdf_into_a4_printable_area() {
    let metrics = a4_metrics_with_margins();
    let a3_inches = (297.0 / 25.4, 420.0 / 25.4);
    let rect =
        compute_page_destination_rect(metrics, 3508, 4961, Some(a3_inches), PageScaleMode::Shrink);
    assert!(rect.left >= 0 && rect.top >= 0);
    assert!(rect.right <= metrics.printable_width as i32);
    assert!(rect.bottom <= metrics.printable_height as i32);
}

#[test]
fn actual_mode_without_physical_size_falls_back_to_fit() {
    let metrics = a4_metrics_with_margins();
    let rect = compute_page_destination_rect(metrics, 2480, 3508, None, PageScaleMode::Actual);
    let legacy = compute_destination_rect(
        metrics.printable_width,
        metrics.printable_height,
        2480,
        3508,
    );
    assert_eq!(rect.left, legacy.left);
    assert_eq!(rect.top, legacy.top);
    assert_eq!(rect.right, legacy.right);
    assert_eq!(rect.bottom, legacy.bottom);
}

#[test]
fn fit_mode_matches_legacy_destination_rect() {
    let metrics = a4_metrics_with_margins();
    let a4_inches = (210.0 / 25.4, 297.0 / 25.4);
    let rect =
        compute_page_destination_rect(metrics, 2480, 3508, Some(a4_inches), PageScaleMode::Fit);
    let legacy = compute_destination_rect(
        metrics.printable_width,
        metrics.printable_height,
        2480,
        3508,
    );
    assert_eq!(rect.left, legacy.left);
    assert_eq!(rect.top, legacy.top);
    assert_eq!(rect.right, legacy.right);
    assert_eq!(rect.bottom, legacy.bottom);
}

#[test]
fn handout_cells_split_printable_area_side_by_side() {
    let metrics = a4_metrics_with_margins();
    // 两张方图放进左右两格：各占半宽，垂直居中，两格互不重叠。
    let left = handout_cell_rect(
        metrics.printable_width,
        metrics.printable_height,
        0,
        1000,
        1000,
    );
    let right = handout_cell_rect(
        metrics.printable_width,
        metrics.printable_height,
        1,
        1000,
        1000,
    );

    let half = (metrics.printable_width / 2) as i32;
    assert!(left.right <= half, "左格不得越过中线: {left:?}");
    assert!(right.left >= half, "右格必须从中线起: {right:?}");
    assert_eq!(left.right - left.left, right.right - right.left);
    assert_eq!((left.bottom - left.top), (right.bottom - right.top));
}

#[test]
fn handout_sheet_dimension_doubles_width_and_keeps_tallest_page() {
    let page = |width: u32, height: u32| DecodedImage {
        width,
        height,
        pixels: Vec::new(),
        physical_size_inches: None,
    };
    let group = [page(1600, 900), page(1200, 1000)];
    let (width, height) = sheet_dimensions(&group);
    assert_eq!(width, 2800);
    assert_eq!(height, 1000);
}
