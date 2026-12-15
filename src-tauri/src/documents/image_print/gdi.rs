use std::borrow::Cow;
use std::ffi::OsStr;
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, CreateDCW, DeleteDC, DeleteObject, GetDeviceCaps,
    SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, StretchDIBits, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE, HBITMAP, HDC, HORZRES, LOGPIXELSX,
    LOGPIXELSY, PHYSICALHEIGHT, PHYSICALOFFSETX, PHYSICALOFFSETY, PHYSICALWIDTH, SRCCOPY, VERTRES,
};
use windows::Win32::Graphics::Printing::ClosePrinter;

use crate::documents::PageScaleMode;

use super::decode::DecodedImage;
use super::geometry::{
    compute_page_destination_rect, handout_cell_rect, PrinterPageMetrics,
};

/// Query the printer's logical DPI used for device coordinates.
///
/// Used by PDF rendering so intermediate bitmaps match print resolution
/// instead of a fixed low preview DPI that blurs when stretched.
pub fn query_printer_logical_dpi(printer_name: &str) -> Result<u32, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }

    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let hdc = unsafe {
        CreateDCW(
            windows::core::w!("WINSPOOL"),
            PCWSTR(printer_wide.as_ptr()),
            PCWSTR::null(),
            None,
        )
    };
    if hdc.is_invalid() {
        return Err("创建打印机设备上下文失败".to_string());
    }
    let _dc_guard = DcGuard(hdc);

    let dpi = unsafe { GetDeviceCaps(hdc, LOGPIXELSX) };
    if dpi <= 0 {
        return Err("无法读取打印机 DPI".to_string());
    }
    Ok(dpi as u32)
}

pub(super) fn query_printer_page_metrics(hdc: HDC) -> Result<PrinterPageMetrics, String> {
    let printable_w = unsafe { GetDeviceCaps(hdc, HORZRES) };
    let printable_h = unsafe { GetDeviceCaps(hdc, VERTRES) };
    if printable_w <= 0 || printable_h <= 0 {
        return Err("无法读取打印机可打印区域".to_string());
    }

    let raw_phys_w = unsafe { GetDeviceCaps(hdc, PHYSICALWIDTH) };
    let raw_phys_h = unsafe { GetDeviceCaps(hdc, PHYSICALHEIGHT) };
    let raw_offset_x = unsafe { GetDeviceCaps(hdc, PHYSICALOFFSETX) };
    let raw_offset_y = unsafe { GetDeviceCaps(hdc, PHYSICALOFFSETY) };

    let (physical_width, physical_height, offset_x, offset_y) =
        if raw_phys_w >= printable_w && raw_phys_h >= printable_h {
            (
                raw_phys_w as u32,
                raw_phys_h as u32,
                raw_offset_x.max(0),
                raw_offset_y.max(0),
            )
        } else {
            (printable_w as u32, printable_h as u32, 0, 0)
        };

    let dpi_x = unsafe { GetDeviceCaps(hdc, LOGPIXELSX) }.max(0) as u32;
    let dpi_y = unsafe { GetDeviceCaps(hdc, LOGPIXELSY) }.max(0) as u32;

    Ok(PrinterPageMetrics {
        printable_width: printable_w as u32,
        printable_height: printable_h as u32,
        physical_width,
        physical_height,
        offset_x,
        offset_y,
        dpi_x,
        dpi_y,
    })
}

/// 把一组页面并排画进同一张纸的等宽单元格（讲义版面）。
///
/// 每格内部固定按「适合页面」等比缩放居中：并排场景下逐页 1:1 物理尺寸
/// 既会裁切也无意义，界面在选定讲义版面时同步禁用「页面缩放」。
/// 页数为奇数时末页留在左侧一格，与 Acrobat / PowerPoint 讲义一致。
pub(super) fn draw_handout_sheet_cow(
    hdc: HDC,
    group: &[Cow<'_, DecodedImage>],
) -> Result<(), String> {
    let metrics = query_printer_page_metrics(hdc)?;
    for (index, page) in group.iter().enumerate() {
        blit_image(
            hdc,
            page.as_ref(),
            handout_cell_rect(
                metrics.printable_width,
                metrics.printable_height,
                index,
                page.width,
                page.height,
            ),
        )?;
    }
    Ok(())
}

pub(super) fn draw_image_on_page(
    hdc: HDC,
    image: &DecodedImage,
    scale_mode: PageScaleMode,
) -> Result<(), String> {
    let metrics = query_printer_page_metrics(hdc)?;
    let dest = compute_page_destination_rect(
        metrics,
        image.width,
        image.height,
        image.physical_size_inches,
        scale_mode,
    );
    blit_image(hdc, image, dest)
}

fn blit_image(hdc: HDC, image: &DecodedImage, dest: RECT) -> Result<(), String> {
    let hbitmap = create_dib_bitmap(hdc, image)?;
    let _bitmap_guard = BitmapGuard(hbitmap);

    let mem_dc = unsafe { CreateCompatibleDC(hdc) };
    if mem_dc.is_invalid() {
        return Err("创建兼容 DC 失败".to_string());
    }
    let _mem_guard = DcGuard(mem_dc);

    let old = unsafe { SelectObject(mem_dc, hbitmap) };
    // HALFTONE improves quality when printer resolution exceeds source pixels.
    unsafe {
        let _ = SetStretchBltMode(hdc, HALFTONE);
        let _ = SetBrushOrgEx(hdc, 0, 0, None);
    }
    let ok = unsafe {
        StretchBlt(
            hdc,
            dest.left,
            dest.top,
            dest.right - dest.left,
            dest.bottom - dest.top,
            mem_dc,
            0,
            0,
            image.width as i32,
            image.height as i32,
            SRCCOPY,
        )
    };
    unsafe {
        let _ = SelectObject(mem_dc, old);
    }

    if !ok.as_bool() {
        return Err("绘制图片到打印机失败".to_string());
    }
    Ok(())
}

fn create_dib_bitmap(hdc: HDC, image: &DecodedImage) -> Result<HBITMAP, String> {
    let hbitmap = unsafe { CreateCompatibleBitmap(hdc, image.width as i32, image.height as i32) };
    if hbitmap.is_invalid() {
        return Err("创建位图失败".to_string());
    }

    let mut info: BITMAPINFO = unsafe { zeroed() };
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: image.width as i32,
        // Negative height = top-down DIB.
        biHeight: -(image.height as i32),
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0 as u32,
        biSizeImage: 0,
        biXPelsPerMeter: 0,
        biYPelsPerMeter: 0,
        biClrUsed: 0,
        biClrImportant: 0,
    };

    let mem_dc = unsafe { CreateCompatibleDC(hdc) };
    if mem_dc.is_invalid() {
        unsafe {
            let _ = DeleteObject(hbitmap);
        }
        return Err("创建位图 DC 失败".to_string());
    }
    let old = unsafe { SelectObject(mem_dc, hbitmap) };

    let lines = unsafe {
        StretchDIBits(
            mem_dc,
            0,
            0,
            image.width as i32,
            image.height as i32,
            0,
            0,
            image.width as i32,
            image.height as i32,
            Some(image.pixels.as_ptr() as *const _),
            &info,
            DIB_RGB_COLORS,
            SRCCOPY,
        )
    };

    unsafe {
        let _ = SelectObject(mem_dc, old);
        let _ = DeleteDC(mem_dc);
    }

    if lines == 0 {
        unsafe {
            let _ = DeleteObject(hbitmap);
        }
        return Err("写入位图像素失败".to_string());
    }

    Ok(hbitmap)
}

pub(super) fn path_to_wide(path: &Path) -> Vec<u16> {
    os_str_to_wide(path.as_os_str())
}

pub(super) fn os_str_to_wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}

pub(super) struct PrinterGuard(pub(super) HANDLE);
impl Drop for PrinterGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = ClosePrinter(self.0);
        }
    }
}

pub(super) struct DcGuard(pub(super) HDC);
impl Drop for DcGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.0);
        }
    }
}

struct BitmapGuard(HBITMAP);
impl Drop for BitmapGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(self.0);
        }
    }
}
