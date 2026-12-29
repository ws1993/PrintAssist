use std::borrow::Cow;
use std::ffi::OsStr;
use std::mem::size_of;
use std::path::Path;

use windows::core::PCWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Graphics::Gdi::{CreateDCW, ResetDCW, DEVMODEW};
use windows::Win32::Graphics::Printing::OpenPrinterW;
use windows::Win32::Storage::Xps::{AbortDoc, EndDoc, EndPage, StartDocW, StartPage, DOCINFOW};

use crate::documents::{PageScaleMode, PrintColorMode, PrintSides};

use super::decode::{decode_image_bgra, DecodedImage};
use super::devmode::{prepare_page_devmode, query_devmode};
use super::gdi::{
    draw_handout_sheet_cow, draw_image_on_page, os_str_to_wide, DcGuard, PrinterGuard,
};
use super::geometry::{sheet_dimensions_cow, HANDOUT_PAGES_PER_SHEET};

/// Prints an image while preserving its orientation and maximizing page coverage.
pub fn print_image_to_printer(
    file_path: &Path,
    printer_name: &str,
    copies: u32,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
    scale_mode: PageScaleMode,
) -> Result<(), String> {
    if !file_path.exists() {
        return Err(format!("文件不存在：{}", file_path.display()));
    }
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }

    let mut decoded = decode_image_bgra(file_path)?;
    if color_mode == PrintColorMode::Monochrome {
        decoded.to_monochrome_in_place();
    }
    print_decoded_pages(
        std::slice::from_ref(&decoded),
        printer_name,
        copies,
        sides,
        color_mode,
        paper_source,
        scale_mode,
        false,
    )
}

/// Prints one or more already-decoded pages in a single print job.
///
/// The rendered pixels already have their final visual orientation. The
/// DEVMODE only selects the matching printer coordinate system; paper size and
/// dimensions remain owned by the printer driver.
#[allow(clippy::too_many_arguments)]
pub fn print_decoded_pages(
    pages: &[DecodedImage],
    printer_name: &str,
    copies: u32,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
    scale_mode: PageScaleMode,
    handout: bool,
) -> Result<(), String> {
    print_page_stream(
        pages.len(),
        |index| {
            let page = &pages[index];
            if color_mode == PrintColorMode::Monochrome && !page.is_grayscale() {
                let mut mono = page.clone();
                mono.to_monochrome_in_place();
                Ok(Cow::Owned(mono))
            } else {
                Ok(Cow::Borrowed(page))
            }
        },
        printer_name,
        copies,
        sides,
        color_mode,
        paper_source,
        scale_mode,
        handout,
    )
}

/// Streams pages one sheet at a time into GDI without holding the entire
/// document's 300 DPI bitmaps in RAM simultaneously.
///
/// Peak bitmap memory stays bounded to 1 page (or 2 pages in handout mode),
/// turning multi-GB 100+ page PDF allocations into ~35–70 MB constant memory.
#[allow(clippy::too_many_arguments)]
pub fn print_page_stream<'a, F>(
    total_pages: usize,
    mut fetch_page: F,
    printer_name: &str,
    copies: u32,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
    scale_mode: PageScaleMode,
    handout: bool,
) -> Result<(), String>
where
    F: FnMut(usize) -> Result<Cow<'a, DecodedImage>, String>,
{
    if total_pages == 0 {
        return Err("没有可打印的页面".to_string());
    }
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }

    let copy_count = copies.max(1);
    for _ in 0..copy_count {
        print_page_stream_once(
            total_pages,
            &mut fetch_page,
            printer_name,
            sides,
            color_mode,
            paper_source,
            scale_mode,
            handout,
        )?;
    }
    Ok(())
}

fn fetch_sheet_group<'a, F>(
    start_index: usize,
    step: usize,
    total_pages: usize,
    fetch_page: &mut F,
    color_mode: PrintColorMode,
) -> Result<Vec<Cow<'a, DecodedImage>>, String>
where
    F: FnMut(usize) -> Result<Cow<'a, DecodedImage>, String>,
{
    let end_index = (start_index + step).min(total_pages);
    let mut group = Vec::with_capacity(end_index - start_index);
    for page_index in start_index..end_index {
        let mut page = fetch_page(page_index)?;
        if color_mode == PrintColorMode::Monochrome && !page.is_grayscale() {
            page.to_mut().to_monochrome_in_place();
        }
        group.push(page);
    }
    Ok(group)
}

#[allow(clippy::too_many_arguments)]
fn print_page_stream_once<'a, F>(
    total_pages: usize,
    fetch_page: &mut F,
    printer_name: &str,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
    scale_mode: PageScaleMode,
    handout: bool,
) -> Result<(), String>
where
    F: FnMut(usize) -> Result<Cow<'a, DecodedImage>, String>,
{
    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let mut printer_handle = HANDLE::default();
    unsafe {
        OpenPrinterW(PCWSTR(printer_wide.as_ptr()), &mut printer_handle, None)
            .map_err(|error| format!("打开打印机失败：{error}"))?;
    }
    let _printer_guard = PrinterGuard(printer_handle);

    let step = if handout { HANDOUT_PAGES_PER_SHEET } else { 1 };
    let mut first_group = Some(fetch_sheet_group(
        0,
        step,
        total_pages,
        fetch_page,
        color_mode,
    )?);
    let (first_sheet_width, first_sheet_height) =
        sheet_dimensions_cow(first_group.as_ref().expect("first group present"));

    let mut base_devmode = query_devmode(printer_handle, &printer_wide)?;
    let mut page_devmode = prepare_page_devmode(
        printer_handle,
        &printer_wide,
        &base_devmode,
        first_sheet_width,
        first_sheet_height,
        sides,
        color_mode,
        paper_source,
    )?;

    let hdc = unsafe {
        CreateDCW(
            windows::core::w!("WINSPOOL"),
            PCWSTR(printer_wide.as_ptr()),
            PCWSTR::null(),
            Some(page_devmode.as_ptr() as *const DEVMODEW),
        )
    };
    if hdc.is_invalid() {
        return Err("创建打印机设备上下文失败".to_string());
    }
    let _dc_guard = DcGuard(hdc);

    let doc_name = os_str_to_wide(OsStr::new("PrintAssist"));
    let doc_info = DOCINFOW {
        cbSize: size_of::<DOCINFOW>() as i32,
        lpszDocName: PCWSTR(doc_name.as_ptr()),
        lpszOutput: PCWSTR::null(),
        lpszDatatype: PCWSTR::null(),
        fwType: 0,
    };

    let job_id = unsafe { StartDocW(hdc, &doc_info) };
    if job_id <= 0 {
        return Err("StartDoc 失败".to_string());
    }

    let page_result = (|| {
        let mut sheet_start = 0;
        while sheet_start < total_pages {
            let group = match first_group.take() {
                Some(cached_first) => cached_first,
                None => fetch_sheet_group(sheet_start, step, total_pages, fetch_page, color_mode)?,
            };
            // Sheet aspect decides the printer coordinate system: two slides
            // side by side are wider than tall, so the sheet prints landscape.
            let (sheet_width, sheet_height) = sheet_dimensions_cow(&group);
            page_devmode = prepare_page_devmode(
                printer_handle,
                &printer_wide,
                &base_devmode,
                sheet_width,
                sheet_height,
                sides,
                color_mode,
                paper_source,
            )?;
            let reset = unsafe { ResetDCW(hdc, page_devmode.as_ptr() as *const DEVMODEW) };
            if reset.is_invalid() {
                return Err("ResetDC 设置页面方向失败".to_string());
            }

            if unsafe { StartPage(hdc) } <= 0 {
                return Err("StartPage 失败".to_string());
            }
            if handout {
                draw_handout_sheet_cow(hdc, &group)?;
            } else {
                draw_image_on_page(hdc, group[0].as_ref(), scale_mode)?;
            }
            if unsafe { EndPage(hdc) } <= 0 {
                return Err("EndPage 失败".to_string());
            }
            // `group` drops here, immediately freeing this sheet's 300 DPI bitmaps.
            sheet_start += step;
        }
        Ok(())
    })();

    // Silence unused mutation if compiler folds base_devmode oddly on some builds.
    let _ = &mut base_devmode;

    match page_result {
        Ok(()) => {
            if unsafe { EndDoc(hdc) } <= 0 {
                return Err("EndDoc 失败".to_string());
            }
            Ok(())
        }
        Err(error) => {
            unsafe {
                let _ = AbortDoc(hdc);
            }
            Err(error)
        }
    }
}
