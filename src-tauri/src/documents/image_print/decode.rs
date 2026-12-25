use std::path::Path;
use std::ptr;

use windows::core::{Interface, PCWSTR, PROPVARIANT};
use windows::Win32::Foundation::GENERIC_READ;
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_WICPixelFormat32bppBGRA, IWICBitmapFrameDecode, IWICBitmapSource,
    IWICImagingFactory, WICBitmapTransformFlipHorizontal, WICBitmapTransformFlipVertical,
    WICBitmapTransformOptions, WICBitmapTransformRotate180, WICBitmapTransformRotate270,
    WICBitmapTransformRotate90, WICConvertBitmapSource, WICDecodeMetadataCacheOnDemand,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};

use super::gdi::path_to_wide;

#[derive(Clone)]
pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    /// BGRA8 pixels, row-major, top-down.
    pub pixels: Vec<u8>,
    /// Physical page size in inches `(width, height)` when known (e.g. from PDF page DIPs,
    /// or derived from an image's DPI metadata). `None` falls back to printable-area Fit.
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

        let orientation = read_exif_orientation(&frame).unwrap_or(1);
        let oriented = apply_exif_orientation(&factory, &converted, orientation)?;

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

        // 图片的「实际大小」按 DPI 元数据换算物理尺寸；EXIF 旋转 90°/270° 时，
        // 像素宽高已被交换，DPI 的横纵轴也要跟着交换。
        let (dpi_x, dpi_y) = read_frame_resolution(&frame);
        let (dpi_x, dpi_y) = if orientation_swaps_axes(orientation) {
            (dpi_y, dpi_x)
        } else {
            (dpi_x, dpi_y)
        };
        let physical_size_inches = Some(physical_size_inches_from_dpi(width, height, dpi_x, dpi_y));

        Ok(DecodedImage {
            width,
            height,
            pixels,
            physical_size_inches,
        })
    })();

    if should_uninitialize {
        unsafe {
            CoUninitialize();
        }
    }
    result
}

fn apply_exif_orientation(
    factory: &IWICImagingFactory,
    source: &IWICBitmapSource,
    orientation: u16,
) -> Result<IWICBitmapSource, String> {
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

/// Windows 图片默认按 96 DPI（1 像素 = 1/96 英寸）解释物理大小。
pub(super) const DEFAULT_IMAGE_DPI: f64 = 96.0;

/// 把像素尺寸与 DPI 元数据换算成物理尺寸（英寸）。
///
/// DPI 缺失（非有限值 / 0 / 明显异常）时回退到 96 DPI，保证「实际大小」始终有确定含义。
pub(super) fn physical_size_inches_from_dpi(
    width: u32,
    height: u32,
    dpi_x: f64,
    dpi_y: f64,
) -> (f64, f64) {
    (
        f64::from(width.max(1)) / sanitize_dpi(dpi_x),
        f64::from(height.max(1)) / sanitize_dpi(dpi_y),
    )
}

fn sanitize_dpi(dpi: f64) -> f64 {
    if dpi.is_finite() && (1.0..=10_000.0).contains(&dpi) {
        dpi
    } else {
        DEFAULT_IMAGE_DPI
    }
}

fn read_frame_resolution(frame: &IWICBitmapFrameDecode) -> (f64, f64) {
    let mut dpi_x = 0.0_f64;
    let mut dpi_y = 0.0_f64;
    match unsafe { frame.GetResolution(&mut dpi_x, &mut dpi_y) } {
        Ok(()) => (dpi_x, dpi_y),
        Err(_) => (DEFAULT_IMAGE_DPI, DEFAULT_IMAGE_DPI),
    }
}

/// EXIF 方向 5~8 表示旋转了 90°/270°，宽高与 DPI 横纵轴都要交换。
fn orientation_swaps_axes(orientation: u16) -> bool {
    matches!(orientation, 5..=8)
}
