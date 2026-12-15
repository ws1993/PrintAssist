//! Native image printing that preserves source orientation.
//!
//! Shell `printto` often routes through Photos/Paint, which may force portrait
//! paper and draw a small centered preview. This path:
//! 1. Decodes the image with WIC (applies EXIF orientation for visual layout)
//! 2. Sets printer DEVMODE orientation from the resulting aspect ratio
//! 3. Scales the bitmap to fill the printable area as much as possible

use std::borrow::Cow;
use std::ffi::OsStr;
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr;

use windows::core::{Interface, PCWSTR, PROPVARIANT};
use windows::Win32::Foundation::{BOOL, GENERIC_READ, HANDLE, HGLOBAL, HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, CreateDCW, DeleteDC, DeleteObject, GetDeviceCaps,
    ResetDCW, SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, StretchDIBits,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DEVMODEW, DEVMODE_COLOR, DEVMODE_DUPLEX, DIB_RGB_COLORS,
    DMCOLOR_COLOR, DMCOLOR_MONOCHROME, DMDUP_HORIZONTAL, DMDUP_SIMPLEX, DMDUP_VERTICAL,
    DMORIENT_LANDSCAPE, DMORIENT_PORTRAIT, DM_COLOR, DM_DEFAULTSOURCE, DM_DUPLEX, DM_IN_BUFFER,
    DM_ORIENTATION, DM_OUT_BUFFER, HALFTONE, HBITMAP, HDC, HORZRES, LOGPIXELSX, LOGPIXELSY,
    PHYSICALHEIGHT, PHYSICALOFFSETX, PHYSICALOFFSETY, PHYSICALWIDTH, SRCCOPY, VERTRES,
};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_WICPixelFormat32bppBGRA, IWICBitmapFrameDecode, IWICBitmapSource,
    IWICImagingFactory, WICBitmapTransformFlipHorizontal, WICBitmapTransformFlipVertical,
    WICBitmapTransformOptions, WICBitmapTransformRotate180, WICBitmapTransformRotate270,
    WICBitmapTransformRotate90, WICConvertBitmapSource, WICDecodeMetadataCacheOnDemand,
};
use windows::Win32::Graphics::Printing::PrintTicket::{
    PTCloseProvider, PTGetPrintCapabilities, PTOpenProvider,
};
use windows::Win32::Graphics::Printing::{ClosePrinter, DocumentPropertiesW, OpenPrinterW};
use windows::Win32::Storage::Xps::{AbortDoc, EndDoc, EndPage, StartDocW, StartPage, DOCINFOW};
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STREAM_SEEK_END, STREAM_SEEK_SET,
};

use super::{PageScaleMode, PrintColorMode, PrintSides};

/// Prints an image while preserving its orientation and maximizing page coverage.
pub fn print_image_to_printer(
    file_path: &Path,
    printer_name: &str,
    copies: u32,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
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
        PageScaleMode::Fit,
        false,
    )
}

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

/// 讲义版面：每张纸并排放几张。
pub const HANDOUT_PAGES_PER_SHEET: usize = 2;

/// Prints one or more already-decoded pages in a single print job.
///
/// The rendered pixels already have their final visual orientation. The
/// DEVMODE only selects the matching printer coordinate system; paper size and
/// dimensions remain owned by the printer driver.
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

#[derive(Clone)]
pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    /// BGRA8 pixels, row-major, top-down.
    pub pixels: Vec<u8>,
    /// Physical page size in inches `(width, height)` when known (e.g. from PDF page DIPs).
    /// Images leave this as `None` so they always use printable-area Fit scaling.
    pub physical_size_inches: Option<(f64, f64)>,
}

impl DecodedImage {
    /// Convert BGRA8 pixels to grayscale in place using ITU-R BT.601 integer luma.
    pub fn to_monochrome_in_place(&mut self) {
        for pixel in self.pixels.chunks_exact_mut(4) {
            let b = u32::from(pixel[0]);
            let g = u32::from(pixel[1]);
            let r = u32::from(pixel[2]);
            let luma = ((29 * b + 150 * g + 77 * r + 128) >> 8) as u8;
            pixel[0] = luma;
            pixel[1] = luma;
            pixel[2] = luma;
        }
    }

    pub fn is_grayscale(&self) -> bool {
        self.pixels
            .chunks_exact(4)
            .all(|pixel| pixel[0] == pixel[1] && pixel[1] == pixel[2])
    }
}

pub fn decode_image_bgra(file_path: &Path) -> Result<DecodedImage, String> {
    // S_OK / S_FALSE succeed; RPC_E_CHANGED_MODE means another mode is already active.
    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let should_uninitialize = hr.is_ok();
    if hr.is_err() {
        let code = hr.0 as u32;
        // RPC_E_CHANGED_MODE — COM usable in the existing apartment.
        if code != 0x8001_0106 {
            return Err(format!("初始化 COM 失败：0x{code:08X}"));
        }
    }

    let result = (|| {
        let factory: IWICImagingFactory = unsafe {
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
                .map_err(|error| format!("创建 WIC 工厂失败：{error}"))?
        };

        let path_wide = path_to_wide(file_path);
        let decoder = unsafe {
            factory
                .CreateDecoderFromFilename(
                    PCWSTR(path_wide.as_ptr()),
                    None,
                    GENERIC_READ,
                    WICDecodeMetadataCacheOnDemand,
                )
                .map_err(|error| format!("无法解码图片（系统可能缺少该格式编解码器）：{error}"))?
        };

        let frame: IWICBitmapFrameDecode = unsafe {
            decoder
                .GetFrame(0)
                .map_err(|error| format!("读取图片帧失败：{error}"))?
        };

        let converted: IWICBitmapSource = unsafe {
            WICConvertBitmapSource(&GUID_WICPixelFormat32bppBGRA, &frame)
                .map_err(|error| format!("转换图片像素格式失败：{error}"))?
        };

        let oriented = apply_exif_orientation_if_present(&factory, &converted, &frame)?;

        let mut width = 0_u32;
        let mut height = 0_u32;
        unsafe {
            oriented
                .GetSize(&mut width, &mut height)
                .map_err(|error| format!("读取图片尺寸失败：{error}"))?;
        }
        if width == 0 || height == 0 {
            return Err("图片尺寸无效".to_string());
        }

        let stride = width
            .checked_mul(4)
            .ok_or_else(|| "图片宽度过大".to_string())? as usize;
        let buffer_size = stride
            .checked_mul(height as usize)
            .ok_or_else(|| "图片尺寸过大".to_string())?;
        let mut pixels = vec![0_u8; buffer_size];

        unsafe {
            oriented
                .CopyPixels(ptr::null(), stride as u32, &mut pixels)
                .map_err(|error| format!("读取图片像素失败：{error}"))?;
        }

        Ok(DecodedImage {
            width,
            height,
            pixels,
            physical_size_inches: None,
        })
    })();

    if should_uninitialize {
        unsafe {
            CoUninitialize();
        }
    }
    result
}

fn apply_exif_orientation_if_present(
    factory: &IWICImagingFactory,
    source: &IWICBitmapSource,
    frame: &IWICBitmapFrameDecode,
) -> Result<IWICBitmapSource, String> {
    let orientation = read_exif_orientation(frame).unwrap_or(1);
    if orientation <= 1 {
        return Ok(source.clone());
    }

    let transform = unsafe {
        factory
            .CreateBitmapFlipRotator()
            .map_err(|error| format!("创建图片方向变换失败：{error}"))?
    };

    let options: WICBitmapTransformOptions = match orientation {
        2 => WICBitmapTransformFlipHorizontal,
        3 => WICBitmapTransformRotate180,
        4 => WICBitmapTransformFlipVertical,
        5 => WICBitmapTransformOptions(
            WICBitmapTransformRotate90.0 | WICBitmapTransformFlipHorizontal.0,
        ),
        6 => WICBitmapTransformRotate90,
        7 => WICBitmapTransformOptions(
            WICBitmapTransformRotate270.0 | WICBitmapTransformFlipHorizontal.0,
        ),
        8 => WICBitmapTransformRotate270,
        _ => return Ok(source.clone()),
    };

    unsafe {
        transform
            .Initialize(source, options)
            .map_err(|error| format!("应用图片 EXIF 方向失败：{error}"))?;
    }
    transform
        .cast::<IWICBitmapSource>()
        .map_err(|error| format!("图片方向变换类型转换失败：{error}"))
}

fn read_exif_orientation(frame: &IWICBitmapFrameDecode) -> Option<u16> {
    let reader = unsafe { frame.GetMetadataQueryReader().ok()? };
    let mut value = PROPVARIANT::new();
    unsafe {
        reader
            .GetMetadataByName(windows::core::w!("/app1/ifd/{ushort=274}"), &mut value)
            .ok()?;
    }
    let raw = value.as_raw();
    unsafe {
        let vt = raw.Anonymous.Anonymous.vt;
        if vt == 18 {
            Some(raw.Anonymous.Anonymous.Anonymous.uiVal)
        } else if vt == 3 {
            Some(raw.Anonymous.Anonymous.Anonymous.lVal as u16)
        } else {
            None
        }
    }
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

/// Driver-level duplex report for diagnostics (see `printer_probe` binary).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplexProbeReport {
    pub printer: String,
    pub requested_sides: String,
    pub base_duplex: i16,
    pub requested_duplex: i16,
    pub validated_duplex: i16,
    pub driver_honored_request: bool,
}

/// Driver-level paper source report for diagnostics (see `printer_probe` binary).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperSourceProbeReport {
    pub printer: String,
    pub requested_source: i16,
    pub base_source: i16,
    pub validated_source: i16,
    pub driver_honored_request: bool,
}

/// Diagnostic: build the same DEVMODE a real job would submit, let the driver
/// validate it, and report the `dmDuplex` value the driver actually kept.
///
/// `dmDuplex`: 1 = simplex, 2 = duplex long edge, 3 = duplex short edge.
/// A validated value that differs from the request means the driver silently
/// downgrades duplex — no code fix on our side can make that printer duplex.
pub fn probe_duplex_devmode(
    printer_name: &str,
    sides: PrintSides,
) -> Result<DuplexProbeReport, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }
    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let mut printer_handle = HANDLE::default();
    unsafe {
        OpenPrinterW(PCWSTR(printer_wide.as_ptr()), &mut printer_handle, None)
            .map_err(|error| format!("打开打印机失败：{error}"))?;
    }
    let _printer_guard = PrinterGuard(printer_handle);

    let base_devmode = query_devmode(printer_handle, &printer_wide)?;
    let base_duplex = read_devmode_duplex(&base_devmode)?;

    let mut requested_devmode = base_devmode.clone();
    set_duplex_from_sides(&mut requested_devmode, sides);
    let requested_duplex = read_devmode_duplex(&requested_devmode)?;

    // Mirror the real job path: merge through DocumentPropertiesW and keep
    // whatever the driver returns.
    let mut validated = vec![0_u8; requested_devmode.len()];
    let result = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(validated.as_mut_ptr() as *mut DEVMODEW),
            Some(requested_devmode.as_ptr() as *const DEVMODEW),
            DM_IN_BUFFER.0 | DM_OUT_BUFFER.0,
        )
    };
    if result < 0 {
        return Err(format!("驱动校验 DEVMODE 失败：返回码 {result}"));
    }
    let validated_duplex = read_devmode_duplex(&validated)?;

    Ok(DuplexProbeReport {
        printer: printer_name.to_string(),
        requested_sides: describe_print_sides(sides).to_string(),
        base_duplex,
        requested_duplex,
        validated_duplex,
        driver_honored_request: validated_duplex == requested_duplex,
    })
}

/// Diagnostic: 驱动是否保留请求的纸盒编号。
///
/// 校验后的值与请求值不同，说明驱动不认这个值，选中纸盒会被静默忽略。
pub fn probe_paper_source_devmode(
    printer_name: &str,
    paper_source: u16,
) -> Result<PaperSourceProbeReport, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }
    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let mut printer_handle = HANDLE::default();
    unsafe {
        OpenPrinterW(PCWSTR(printer_wide.as_ptr()), &mut printer_handle, None)
            .map_err(|error| format!("打开打印机失败：{error}"))?;
    }
    let _printer_guard = PrinterGuard(printer_handle);

    let base_devmode = query_devmode(printer_handle, &printer_wide)?;
    let base_source = read_devmode_paper_source(&base_devmode)?;

    let mut requested_devmode = base_devmode.clone();
    set_paper_source_from_code(&mut requested_devmode, paper_source);
    let requested_source = read_devmode_paper_source(&requested_devmode)?;

    let mut validated = vec![0_u8; requested_devmode.len()];
    let result = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(validated.as_mut_ptr() as *mut DEVMODEW),
            Some(requested_devmode.as_ptr() as *const DEVMODEW),
            DM_IN_BUFFER.0 | DM_OUT_BUFFER.0,
        )
    };
    if result < 0 {
        return Err(format!("驱动校验 DEVMODE 失败：返回码 {result}"));
    }
    let validated_source = read_devmode_paper_source(&validated)?;

    Ok(PaperSourceProbeReport {
        printer: printer_name.to_string(),
        requested_source,
        base_source,
        validated_source,
        driver_honored_request: validated_source == requested_source,
    })
}

/// DEVMODE 探测报告：公开字段与驱动私有区。
///
/// 纸盒与纸型的绑定关系若存在，只会出现在驱动私有区（`dmDriverExtra`）里，
/// 格式由驱动自己决定。这里只如实导出，供人工判断，不做解析假设。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevmodeDumpReport {
    pub printer: String,
    pub dm_size: u16,
    pub dm_driver_extra: u16,
    pub buffer_len: usize,
    pub dm_fields: u32,
    pub paper_size: i16,
    pub paper_width: i16,
    pub paper_length: i16,
    pub default_source: i16,
    pub media_type: i16,
    pub driver_extra_hex: String,
    pub driver_extra_strings: Vec<String>,
}

/// Diagnostic: 导出当前 DEVMODE 的公开字段与驱动私有区字节。
pub fn probe_devmode_dump(printer_name: &str) -> Result<DevmodeDumpReport, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }
    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let mut printer_handle = HANDLE::default();
    unsafe {
        OpenPrinterW(PCWSTR(printer_wide.as_ptr()), &mut printer_handle, None)
            .map_err(|error| format!("打开打印机失败：{error}"))?;
    }
    let _printer_guard = PrinterGuard(printer_handle);

    let buffer = query_devmode(printer_handle, &printer_wide)?;
    if buffer.len() < size_of::<DEVMODEW>() {
        return Err("DEVMODE 缓冲区过短".to_string());
    }

    let devmode = unsafe { &*(buffer.as_ptr() as *const DEVMODEW) };
    let dm_size = devmode.dmSize;
    let dm_driver_extra = devmode.dmDriverExtra;

    let private_start = (dm_size as usize).max(size_of::<DEVMODEW>());
    let private_end = private_start
        .saturating_add(dm_driver_extra as usize)
        .min(buffer.len());
    let private_bytes = if private_start < private_end {
        &buffer[private_start..private_end]
    } else {
        &[][..]
    };

    // union 字段必须 unsafe 读取。
    let (paper_size, paper_width, paper_length, default_source) = unsafe {
        (
            devmode.Anonymous1.Anonymous1.dmPaperSize,
            devmode.Anonymous1.Anonymous1.dmPaperWidth,
            devmode.Anonymous1.Anonymous1.dmPaperLength,
            devmode.Anonymous1.Anonymous1.dmDefaultSource,
        )
    };

    Ok(DevmodeDumpReport {
        printer: printer_name.to_string(),
        dm_size,
        dm_driver_extra,
        buffer_len: buffer.len(),
        dm_fields: devmode.dmFields.0,
        paper_size,
        paper_width,
        paper_length,
        default_source,
        media_type: devmode.dmMediaType as i16,
        driver_extra_hex: hex_preview(private_bytes, 512),
        driver_extra_strings: extract_readable_strings(private_bytes),
    })
}

fn hex_preview(bytes: &[u8], limit: usize) -> String {
    bytes
        .iter()
        .take(limit)
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_readable_wide(unit: u16) -> bool {
    if unit == 0 {
        return false;
    }
    (0x20..=0x7e).contains(&unit) || (0x4e00..=0x9fff).contains(&unit)
}

/// 从私有区提取可读字符串：ASCII 连续段与 UTF-16LE 连续段。
fn extract_readable_strings(bytes: &[u8]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();

    let mut ascii = String::new();
    for &byte in bytes {
        if (0x20..=0x7e).contains(&byte) {
            ascii.push(byte as char);
        } else {
            if ascii.len() >= 4 {
                found.push(ascii.clone());
            }
            ascii.clear();
        }
    }
    if ascii.len() >= 4 {
        found.push(ascii);
    }

    let mut wide = String::new();
    let mut index = 0;
    while index + 1 < bytes.len() {
        let unit = u16::from_le_bytes([bytes[index], bytes[index + 1]]);
        if is_readable_wide(unit) {
            wide.push(char::from_u32(unit as u32).unwrap_or('?'));
        } else {
            if wide.chars().count() >= 4 {
                found.push(wide.clone());
            }
            wide.clear();
        }
        index += 2;
    }
    if wide.chars().count() >= 4 {
        found.push(wide);
    }

    found.sort();
    found.dedup();
    found.truncate(64);
    found
}
/// Diagnostic: 取打印机 PrintCapabilities XML（PrintTicket API）。
///
/// 纸盒与纸张尺寸的关联若存在，会体现在 JobInputBin 与 PageMediaSize 两个特性里。
pub fn probe_print_capabilities(printer_name: &str) -> Result<String, String> {
    if printer_name.trim().is_empty() {
        return Err("打印机名称不能为空".to_string());
    }

    let init_result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let should_uninitialize = init_result.is_ok();
    if init_result.is_err() {
        let code = init_result.0 as u32;
        // RPC_E_CHANGED_MODE：已有其它套间，COM 仍可用。
        if code != 0x8001_0106 {
            return Err(format!("初始化 COM 失败：0x{code:08X}"));
        }
    }

    let printer_wide = os_str_to_wide(OsStr::new(printer_name));
    let provider = match unsafe { PTOpenProvider(PCWSTR(printer_wide.as_ptr()), 1) } {
        Ok(provider) => provider,
        Err(error) => {
            if should_uninitialize {
                unsafe { CoUninitialize() };
            }
            return Err(format!("打开 PrintTicket 提供程序失败：{error}"));
        }
    };

    let result = read_print_capabilities(provider);

    unsafe {
        let _ = PTCloseProvider(provider);
    }
    if should_uninitialize {
        unsafe { CoUninitialize() };
    }

    result
}

fn read_print_capabilities(
    provider: windows::Win32::Graphics::Printing::PrintTicket::HPTPROVIDER,
) -> Result<String, String> {
    let stream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), BOOL::from(true)) }
        .map_err(|error| format!("创建内存流失败：{error}"))?;

    unsafe { PTGetPrintCapabilities(provider, None, &stream, None) }
        .map_err(|error| format!("读取 PrintCapabilities 失败：{error}"))?;

    let mut end = 0_u64;
    unsafe { stream.Seek(0, STREAM_SEEK_END, Some(&mut end)) }
        .map_err(|error| format!("定位流末尾失败：{error}"))?;
    unsafe { stream.Seek(0, STREAM_SEEK_SET, None) }
        .map_err(|error| format!("回到流开头失败：{error}"))?;
    if end == 0 {
        return Err("PrintCapabilities 为空".to_string());
    }

    let mut buffer = vec![0_u8; end as usize];
    let mut bytes_read = 0_u32;
    let read_result = unsafe {
        stream.Read(
            buffer.as_mut_ptr().cast(),
            end as u32,
            Some(&mut bytes_read),
        )
    };
    read_result
        .ok()
        .map_err(|error| format!("读取流内容失败：{error}"))?;
    buffer.truncate(bytes_read as usize);

    String::from_utf8(buffer).map_err(|error| format!("PrintCapabilities 不是合法 UTF-8：{error}"))
}
pub fn describe_print_sides(sides: PrintSides) -> &'static str {
    match sides {
        PrintSides::Simplex => "simplex",
        PrintSides::DuplexLongEdge => "duplex-long-edge",
        PrintSides::DuplexShortEdge => "duplex-short-edge",
    }
}

fn read_devmode_duplex(devmode_bytes: &[u8]) -> Result<i16, String> {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return Err("DEVMODE 缓冲区过短".to_string());
    }
    let devmode = unsafe { &*(devmode_bytes.as_ptr() as *const DEVMODEW) };
    Ok(devmode.dmDuplex.0)
}

/// DEVMODE 里当前记录的纸盒编号。
fn read_devmode_paper_source(devmode_bytes: &[u8]) -> Result<i16, String> {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return Err("DEVMODE 缓冲区过短".to_string());
    }
    let devmode = unsafe { &*(devmode_bytes.as_ptr() as *const DEVMODEW) };
    Ok(unsafe { devmode.Anonymous1.Anonymous1.dmDefaultSource })
}

/// 把驱动枚举到的纸盒编号写进 `dmDefaultSource`。
///
/// 编号来自 `DeviceCapabilitiesW(DC_BINS)`，只能原样回写。
/// 同一物理纸盒在不同驱动下编号不同，跨驱动不可换算。
fn set_paper_source_from_code(devmode_bytes: &mut [u8], code: u16) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }
    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    devmode.dmFields |= DM_DEFAULTSOURCE;
    devmode.Anonymous1.Anonymous1.dmDefaultSource = code as i16;
}

/// 驱动可能改写 `dmDefaultSource`。改写即代表纸盒选择会被忽略，
/// 这里直接失败，避免打到错误纸盒却报告成功。
fn verify_paper_source(devmode_bytes: &[u8], paper_source: Option<u16>) -> Result<(), String> {
    let Some(code) = paper_source else {
        return Ok(());
    };
    let validated = read_devmode_paper_source(devmode_bytes)?;
    if validated != code as i16 {
        return Err(format!(
            "驱动未接受纸盒编号 {code}（校验后为 {validated}），已阻止静默忽略"
        ));
    }
    Ok(())
}

fn query_devmode(printer_handle: HANDLE, printer_wide: &[u16]) -> Result<Vec<u8>, String> {
    let needed = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            None,
            None,
            0,
        )
    };
    if needed <= 0 {
        return Err("查询打印机 DEVMODE 大小失败".to_string());
    }

    let mut buffer = vec![0_u8; needed as usize];
    let filled = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(buffer.as_mut_ptr() as *mut DEVMODEW),
            None,
            DM_OUT_BUFFER.0,
        )
    };
    if filled < 0 {
        return Err("读取打印机 DEVMODE 失败".to_string());
    }
    Ok(buffer)
}

/// Clone base DEVMODE, apply content-matched orientation, duplex, color and paper source,
/// then let the driver validate/merge via DocumentPropertiesW(DM_IN_BUFFER | DM_OUT_BUFFER).
fn prepare_page_devmode(
    printer_handle: HANDLE,
    printer_wide: &[u16],
    base_devmode: &[u8],
    content_width: u32,
    content_height: u32,
    sides: PrintSides,
    color_mode: PrintColorMode,
    paper_source: Option<u16>,
) -> Result<Vec<u8>, String> {
    let mut modified = base_devmode.to_vec();
    set_page_orientation_from_content(&mut modified, content_width, content_height);
    set_duplex_from_sides(&mut modified, sides);
    set_color_from_mode(&mut modified, color_mode);
    if let Some(code) = paper_source {
        set_paper_source_from_code(&mut modified, code);
    }

    let mut validated = vec![0_u8; modified.len()];
    let result = unsafe {
        DocumentPropertiesW(
            HWND::default(),
            printer_handle,
            PCWSTR(printer_wide.as_ptr()),
            Some(validated.as_mut_ptr() as *mut DEVMODEW),
            Some(modified.as_ptr() as *const DEVMODEW),
            DM_IN_BUFFER.0 | DM_OUT_BUFFER.0,
        )
    };
    if result < 0 {
        // Some virtual printers reject custom sizes; fall back to our modified DEVMODE.
        return Ok(modified);
    }
    // Keep validated buffer if driver wrote a full DEVMODE; otherwise use modified.
    if validated.len() >= size_of::<DEVMODEW>() {
        let size = unsafe { (*(validated.as_ptr() as *const DEVMODEW)).dmSize as usize };
        if size >= size_of::<DEVMODEW>() {
            verify_paper_source(&validated, paper_source)?;
            return Ok(validated);
        }
    }
    Ok(modified)
}

/// Select the printer coordinate system that matches the rendered page.
///
/// Paper size and dimensions must remain unchanged. Combining portrait
/// orientation with landscape custom dimensions gives drivers conflicting
/// signals and can make them rotate already-oriented content by 90 degrees.
fn set_page_orientation_from_content(
    devmode_bytes: &mut [u8],
    content_width: u32,
    content_height: u32,
) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }

    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    let requested_orientation = if content_width > content_height {
        DMORIENT_LANDSCAPE
    } else {
        DMORIENT_PORTRAIT
    };

    devmode.dmFields |= DM_ORIENTATION;
    devmode.Anonymous1.Anonymous1.dmOrientation = requested_orientation as i16;
}

/// Apply the resolved duplex intent to the DEVMODE.
///
/// `DMDUP_VERTICAL` flips on the long edge, `DMDUP_HORIZONTAL` on the short
/// edge — matching the UI's 双面长边/双面短边 wording. Setting `DMDUP_SIMPLEX`
/// explicitly also protects against a driver default that is duplex.
fn set_duplex_from_sides(devmode_bytes: &mut [u8], sides: PrintSides) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }

    let requested_duplex: DEVMODE_DUPLEX = match sides {
        PrintSides::Simplex => DMDUP_SIMPLEX,
        PrintSides::DuplexLongEdge => DMDUP_VERTICAL,
        PrintSides::DuplexShortEdge => DMDUP_HORIZONTAL,
    };

    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    devmode.dmFields |= DM_DUPLEX;
    devmode.dmDuplex = requested_duplex;
}

/// Apply the resolved color mode (`dmColor`) to the DEVMODE so physical color
/// printers switch hardware toner/ink paths appropriately.
fn set_color_from_mode(devmode_bytes: &mut [u8], color_mode: PrintColorMode) {
    if devmode_bytes.len() < size_of::<DEVMODEW>() {
        return;
    }

    let requested_color: DEVMODE_COLOR = match color_mode {
        PrintColorMode::Monochrome => DMCOLOR_MONOCHROME,
        PrintColorMode::Color => DMCOLOR_COLOR,
    };

    let devmode = unsafe { &mut *(devmode_bytes.as_mut_ptr() as *mut DEVMODEW) };
    devmode.dmFields |= DM_COLOR;
    devmode.dmColor = requested_color;
}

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

fn query_printer_page_metrics(hdc: HDC) -> Result<PrinterPageMetrics, String> {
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

/// 两页并排时整张纸的合成尺寸：宽度相加，高度取高者。
///
/// 这个尺寸只用于选出匹配的打印机坐标系（横向/纵向），不参与像素运算。
#[cfg(test)]
fn sheet_dimensions(group: &[DecodedImage]) -> (u32, u32) {
    let width = group
        .iter()
        .map(|page| page.width as u64)
        .sum::<u64>()
        .min(u64::from(u32::MAX)) as u32;
    let height = group.iter().map(|page| page.height).max().unwrap_or(1);
    (width.max(1), height.max(1))
}

fn sheet_dimensions_cow(group: &[Cow<'_, DecodedImage>]) -> (u32, u32) {
    let width = group
        .iter()
        .map(|page| page.width as u64)
        .sum::<u64>()
        .min(u64::from(u32::MAX)) as u32;
    let height = group.iter().map(|page| page.height).max().unwrap_or(1);
    (width.max(1), height.max(1))
}

/// 把一组页面并排画进同一张纸的等宽单元格（讲义版面）。
///
/// 每格内部固定按「适合页面」等比缩放居中：并排场景下逐页 1:1 物理尺寸
/// 既会裁切也无意义，界面在选定讲义版面时同步禁用「页面缩放」。
/// 页数为奇数时末页留在左侧一格，与 Acrobat / PowerPoint 讲义一致。
fn draw_handout_sheet_cow(hdc: HDC, group: &[Cow<'_, DecodedImage>]) -> Result<(), String> {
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

fn draw_image_on_page(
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

fn path_to_wide(path: &Path) -> Vec<u16> {
    os_str_to_wide(path.as_os_str())
}

fn os_str_to_wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}

struct PrinterGuard(HANDLE);
impl Drop for PrinterGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = ClosePrinter(self.0);
        }
    }
}

struct DcGuard(HDC);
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

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Gdi::{DM_PAPERLENGTH, DM_PAPERSIZE, DM_PAPERWIDTH};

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
        );
        assert!(result.is_err());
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
        assert_eq!(
            orientation,
            windows::Win32::Graphics::Gdi::DMORIENT_LANDSCAPE as i16
        );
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
        let rect = compute_page_destination_rect(
            metrics,
            2480,
            3508,
            Some(a4_inches),
            PageScaleMode::Actual,
        );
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
        let rect = compute_page_destination_rect(
            metrics,
            2480,
            3508,
            Some(a4_inches),
            PageScaleMode::Actual,
        );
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
        let rect = compute_page_destination_rect(
            metrics,
            3508,
            4961,
            Some(a3_inches),
            PageScaleMode::Shrink,
        );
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
}
