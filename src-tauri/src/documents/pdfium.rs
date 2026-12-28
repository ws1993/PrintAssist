//! In-process PDFium rendering engine (dynamic `pdfium.dll` via Win32 LoadLibraryW).
//!
//! Why PDFium instead of WinRT `Windows.Data.Pdf`:
//! - WinRT `Windows.Data.Pdf` frequently omits electronic signature widgets
//!   (`/Subtype /Widget`, `/FT /Sig`) and stamp annotations (`/Subtype /Stamp`),
//!   and exposes no flags for annotation or print-mode rendering.
//! - PDFium renders both standard annotations (`FPDF_ANNOT | FPDF_PRINTING`)
//!   and AcroForm / signature appearance streams (`FPDF_FFLDraw`) without
//!   requiring certificate validation, matching Chrome/Edge print output.
//!
//! Thread safety:
//! - PDFium is not thread-safe across calls. All access goes through a single
//!   global `Mutex<PdfiumRuntime>` initialized on first use.

use std::ffi::{c_char, c_int, c_uint, c_ulong, c_void, CString};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::{Mutex, OnceLock};

use windows::core::{PCSTR, PCWSTR};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

use super::image_print::DecodedImage;
use super::pdf_load::{PDF_PASSWORD_INVALID, PDF_PASSWORD_REQUIRED};

/// PDF points are defined at 72 units/inch.
pub const PDF_POINTS_PER_INCH: f64 = 72.0;

/// Render annotations (stamps, highlights, comments, widgets).
const FPDF_ANNOT: c_int = 0x01;
/// Render using printing rules (include Print-flagged annotations, skip NoPrint).
const FPDF_PRINTING: c_int = 0x800;
/// 4 bytes per pixel in BGRA byte order (matches `DecodedImage` / GDI `StretchDIBits`).
const FPDF_BITMAP_BGRA: c_int = 4;

type FpdfDocument = *mut c_void;
type FpdfPage = *mut c_void;
type FpdfBitmap = *mut c_void;
type FpdfFormHandle = *mut c_void;

/// Minimal zeroed `FPDF_FORMFILLINFO` (version 1) for static appearance rendering
/// via `FPDF_FFLDraw`. All optional callbacks stay NULL so PDFium safely skips them.
#[repr(C)]
struct FpdfFormFillInfo {
    version: c_int,
    callbacks: [*mut c_void; 64],
}

impl FpdfFormFillInfo {
    fn new() -> Self {
        Self {
            version: 1,
            callbacks: [ptr::null_mut(); 64],
        }
    }
}

type FnInitLibrary = unsafe extern "system" fn();
type FnLoadMemDocument = unsafe extern "system" fn(
    data_buf: *const c_void,
    size: c_int,
    password: *const c_char,
) -> FpdfDocument;
type FnCloseDocument = unsafe extern "system" fn(document: FpdfDocument);
type FnGetPageCount = unsafe extern "system" fn(document: FpdfDocument) -> c_int;
type FnLoadPage = unsafe extern "system" fn(document: FpdfDocument, page_index: c_int) -> FpdfPage;
type FnClosePage = unsafe extern "system" fn(page: FpdfPage);
type FnGetPageWidthF = unsafe extern "system" fn(page: FpdfPage) -> f32;
type FnGetPageHeightF = unsafe extern "system" fn(page: FpdfPage) -> f32;
type FnBitmapCreateEx = unsafe extern "system" fn(
    width: c_int,
    height: c_int,
    format: c_int,
    first_scan: *mut c_void,
    stride: c_int,
) -> FpdfBitmap;
type FnBitmapFillRect = unsafe extern "system" fn(
    bitmap: FpdfBitmap,
    left: c_int,
    top: c_int,
    width: c_int,
    height: c_int,
    color: c_ulong,
);
type FnBitmapDestroy = unsafe extern "system" fn(bitmap: FpdfBitmap);
type FnRenderPageBitmap = unsafe extern "system" fn(
    bitmap: FpdfBitmap,
    page: FpdfPage,
    start_x: c_int,
    start_y: c_int,
    size_x: c_int,
    size_y: c_int,
    rotate: c_int,
    flags: c_int,
);
type FnInitFormFillEnvironment = unsafe extern "system" fn(
    document: FpdfDocument,
    form_info: *mut FpdfFormFillInfo,
) -> FpdfFormHandle;
type FnExitFormFillEnvironment = unsafe extern "system" fn(hhandle: FpdfFormHandle);
type FnFormOnAfterLoadPage = unsafe extern "system" fn(page: FpdfPage, hhandle: FpdfFormHandle);
type FnFormOnBeforeClosePage = unsafe extern "system" fn(page: FpdfPage, hhandle: FpdfFormHandle);
type FnFflDraw = unsafe extern "system" fn(
    hhandle: FpdfFormHandle,
    bitmap: FpdfBitmap,
    page: FpdfPage,
    start_x: c_int,
    start_y: c_int,
    size_x: c_int,
    size_y: c_int,
    rotate: c_int,
    flags: c_int,
);
type FnGetLastError = unsafe extern "system" fn() -> c_ulong;

struct PdfiumApi {
    _module: HMODULE,
    load_mem_document: FnLoadMemDocument,
    close_document: FnCloseDocument,
    get_page_count: FnGetPageCount,
    load_page: FnLoadPage,
    close_page: FnClosePage,
    get_page_width_f: FnGetPageWidthF,
    get_page_height_f: FnGetPageHeightF,
    bitmap_create_ex: FnBitmapCreateEx,
    bitmap_fill_rect: FnBitmapFillRect,
    bitmap_destroy: FnBitmapDestroy,
    render_page_bitmap: FnRenderPageBitmap,
    init_form_fill_environment: Option<FnInitFormFillEnvironment>,
    exit_form_fill_environment: Option<FnExitFormFillEnvironment>,
    form_on_after_load_page: Option<FnFormOnAfterLoadPage>,
    form_on_before_close_page: Option<FnFormOnBeforeClosePage>,
    ffl_draw: Option<FnFflDraw>,
    get_last_error: Option<FnGetLastError>,
}

// SAFETY: All calls to `PdfiumApi` are serialized behind `PDFIUM_RUNTIME`'s `Mutex`.
unsafe impl Send for PdfiumApi {}

static PDFIUM_RUNTIME: OnceLock<Result<Mutex<PdfiumApi>, String>> = OnceLock::new();

fn pdfium_runtime() -> Result<&'static Mutex<PdfiumApi>, String> {
    match PDFIUM_RUNTIME.get_or_init(|| PdfiumApi::load().map(Mutex::new)) {
        Ok(mutex) => Ok(mutex),
        Err(error) => Err(error.clone()),
    }
}

/// Returns `true` when `pdfium.dll` can be located and loaded cleanly.
pub fn is_available() -> bool {
    pdfium_runtime().is_ok()
}

fn candidate_dll_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(override_path) = std::env::var_os("PRINTASSIST_PDFIUM_PATH") {
        if !override_path.is_empty() {
            paths.push(PathBuf::from(override_path));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            paths.push(dir.join("pdfium.dll"));
            paths.push(dir.join("resources").join("pdfium.dll"));
        }
    }
    // Development & `cargo test` path inside `src-tauri/resources/pdfium.dll`.
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    paths.push(manifest_dir.join("resources").join("pdfium.dll"));
    paths
}

fn resolve_dll_path() -> Result<PathBuf, String> {
    let candidates = candidate_dll_paths();
    for path in &candidates {
        if path.is_file() {
            return Ok(path.clone());
        }
    }
    let searched: Vec<String> = candidates.iter().map(|p| p.display().to_string()).collect();
    Err(format!(
        "未找到 pdfium.dll（已检查：{}）",
        searched.join("；")
    ))
}

unsafe fn load_symbol<T: Copy>(module: HMODULE, name: &[u8]) -> Result<T, String> {
    debug_assert!(name.ends_with(b"\0"));
    let proc = GetProcAddress(module, PCSTR(name.as_ptr())).ok_or_else(|| {
        let label = String::from_utf8_lossy(&name[..name.len().saturating_sub(1)]);
        format!("pdfium.dll 缺少导出符号 {label}")
    })?;
    Ok(std::mem::transmute_copy(&proc))
}

unsafe fn load_optional_symbol<T: Copy>(module: HMODULE, name: &[u8]) -> Option<T> {
    debug_assert!(name.ends_with(b"\0"));
    let proc = GetProcAddress(module, PCSTR(name.as_ptr()))?;
    Some(std::mem::transmute_copy(&proc))
}

impl PdfiumApi {
    fn load() -> Result<Self, String> {
        let dll_path = resolve_dll_path()?;
        let mut wide: Vec<u16> = dll_path
            .as_os_str()
            .to_string_lossy()
            .encode_utf16()
            .collect();
        wide.push(0);

        let module = unsafe { LoadLibraryW(PCWSTR(wide.as_ptr())) }
            .map_err(|error| format!("加载 {} 失败：{error}", dll_path.display()))?;

        unsafe {
            let init_library: FnInitLibrary = load_symbol(module, b"FPDF_InitLibrary\0")?;
            let load_mem_document = load_symbol(module, b"FPDF_LoadMemDocument\0")?;
            let close_document = load_symbol(module, b"FPDF_CloseDocument\0")?;
            let get_page_count = load_symbol(module, b"FPDF_GetPageCount\0")?;
            let load_page = load_symbol(module, b"FPDF_LoadPage\0")?;
            let close_page = load_symbol(module, b"FPDF_ClosePage\0")?;
            let get_page_width_f = load_symbol(module, b"FPDF_GetPageWidthF\0")?;
            let get_page_height_f = load_symbol(module, b"FPDF_GetPageHeightF\0")?;
            let bitmap_create_ex = load_symbol(module, b"FPDFBitmap_CreateEx\0")?;
            let bitmap_fill_rect = load_symbol(module, b"FPDFBitmap_FillRect\0")?;
            let bitmap_destroy = load_symbol(module, b"FPDFBitmap_Destroy\0")?;
            let render_page_bitmap = load_symbol(module, b"FPDF_RenderPageBitmap\0")?;

            let init_form_fill_environment =
                load_optional_symbol(module, b"FPDFDOC_InitFormFillEnvironment\0");
            let exit_form_fill_environment =
                load_optional_symbol(module, b"FPDFDOC_ExitFormFillEnvironment\0");
            let form_on_after_load_page = load_optional_symbol(module, b"FORM_OnAfterLoadPage\0");
            let form_on_before_close_page =
                load_optional_symbol(module, b"FORM_OnBeforeClosePage\0");
            let ffl_draw = load_optional_symbol(module, b"FPDF_FFLDraw\0");
            let get_last_error = load_optional_symbol(module, b"FPDF_GetLastError\0");

            init_library();

            Ok(Self {
                _module: module,
                load_mem_document,
                close_document,
                get_page_count,
                load_page,
                close_page,
                get_page_width_f,
                get_page_height_f,
                bitmap_create_ex,
                bitmap_fill_rect,
                bitmap_destroy,
                render_page_bitmap,
                init_form_fill_environment,
                exit_form_fill_environment,
                form_on_after_load_page,
                form_on_before_close_page,
                ffl_draw,
                get_last_error,
            })
        }
    }

    fn last_error_code(&self) -> c_ulong {
        self.get_last_error.map(|f| unsafe { f() }).unwrap_or(0)
    }

    fn describe_last_error(&self) -> String {
        let code = self.last_error_code();
        match code {
            1 => "未知错误".to_string(),
            2 => "文件未找到或无法打开".to_string(),
            3 => "文件不是有效的 PDF 或已损坏".to_string(),
            4 => "PDF 受密码保护".to_string(),
            5 => "不支持的安全加密方案".to_string(),
            6 => "页面未找到或内容异常".to_string(),
            _ => format!("错误码 {code}"),
        }
    }
}

/// RAII wrapper for a loaded PDFium document + optional form-fill environment.
/// Keeps the backing PDF bytes alive until `FPDF_CloseDocument` completes.
struct LoadedDoc<'a> {
    api: &'a PdfiumApi,
    _bytes: Vec<u8>,
    _form_info: Box<FpdfFormFillInfo>,
    doc: FpdfDocument,
    form: FpdfFormHandle,
}

impl<'a> LoadedDoc<'a> {
    fn open(api: &'a PdfiumApi, path: &Path, password: Option<&str>) -> Result<Self, String> {
        let bytes = std::fs::read(path).map_err(|error| format!("读取 PDF 文件失败：{error}"))?;
        let byte_len =
            c_int::try_from(bytes.len()).map_err(|_| "PDF 文件体积超出支持范围".to_string())?;
        if byte_len == 0 {
            return Err("PDF 文件为空".to_string());
        }

        // 空字符串按「未提供密码」处理，避免把空密码误报成密码错误。
        let password_c = match password.filter(|value| !value.is_empty()) {
            Some(value) => Some(
                CString::new(value)
                    .map_err(|_| format!("{PDF_PASSWORD_INVALID}：PDF 打开密码包含非法字符"))?,
            ),
            None => None,
        };
        let password_ptr = password_c
            .as_ref()
            .map_or(ptr::null(), |value| value.as_ptr() as *const c_char);
        let doc = unsafe { (api.load_mem_document)(bytes.as_ptr().cast(), byte_len, password_ptr) };
        if doc.is_null() {
            let code = api.last_error_code();
            if code == 4 {
                return Err(if password_c.is_some() {
                    format!("{PDF_PASSWORD_INVALID}：PDF 打开密码不正确，请重新输入")
                } else {
                    format!("{PDF_PASSWORD_REQUIRED}：该 PDF 受密码保护，请输入打开密码")
                });
            }
            return Err(format!(
                "PDFium 加载 PDF 失败：{}",
                api.describe_last_error()
            ));
        }

        let mut form_info = Box::new(FpdfFormFillInfo::new());
        let form = match (
            api.init_form_fill_environment,
            api.exit_form_fill_environment,
        ) {
            (Some(init_form), Some(_)) => unsafe { init_form(doc, form_info.as_mut()) },
            _ => ptr::null_mut(),
        };

        Ok(Self {
            api,
            _bytes: bytes,
            _form_info: form_info,
            doc,
            form,
        })
    }

    fn page_count(&self) -> Result<u32, String> {
        let count = unsafe { (self.api.get_page_count)(self.doc) };
        if count <= 0 {
            return Err("PDF 不含任何页面".to_string());
        }
        Ok(count as u32)
    }

    fn render_page_bgra(
        &self,
        page_number: u32,
        size_resolver: impl FnOnce(f32, f32) -> Result<(u32, u32), String>,
    ) -> Result<DecodedImage, String> {
        let page_index = c_int::try_from(
            page_number
                .checked_sub(1)
                .ok_or_else(|| "PDF 页码必须从 1 开始".to_string())?,
        )
        .map_err(|_| "PDF 页码超出支持范围".to_string())?;

        let page = unsafe { (self.api.load_page)(self.doc, page_index) };
        if page.is_null() {
            return Err(format!("PDFium 无法加载第 {page_number} 页"));
        }

        let result = (|| {
            if !self.form.is_null() {
                if let Some(after_load) = self.api.form_on_after_load_page {
                    unsafe { after_load(page, self.form) };
                }
            }

            let width_pts = unsafe { (self.api.get_page_width_f)(page) };
            let height_pts = unsafe { (self.api.get_page_height_f)(page) };
            if !width_pts.is_finite()
                || !height_pts.is_finite()
                || width_pts <= 0.0
                || height_pts <= 0.0
            {
                return Err(format!("第 {page_number} 页尺寸无效"));
            }

            let (width, height) = size_resolver(width_pts, height_pts)?;
            let width_i32 = c_int::try_from(width).map_err(|_| "渲染宽度超出限制".to_string())?;
            let height_i32 = c_int::try_from(height).map_err(|_| "渲染高度超出限制".to_string())?;
            let stride_usize = (width as usize)
                .checked_mul(4)
                .ok_or_else(|| "渲染步长溢出".to_string())?;
            let stride_i32 =
                c_int::try_from(stride_usize).map_err(|_| "渲染步长超出限制".to_string())?;
            let total_bytes = stride_usize
                .checked_mul(height as usize)
                .ok_or_else(|| "渲染缓冲区尺寸过大".to_string())?;

            let mut pixels = vec![0xFF_u8; total_bytes];
            let bitmap = unsafe {
                (self.api.bitmap_create_ex)(
                    width_i32,
                    height_i32,
                    FPDF_BITMAP_BGRA,
                    pixels.as_mut_ptr().cast(),
                    stride_i32,
                )
            };
            if bitmap.is_null() {
                return Err("PDFium 创建位图失败".to_string());
            }

            let flags = FPDF_ANNOT | FPDF_PRINTING;
            unsafe {
                (self.api.bitmap_fill_rect)(bitmap, 0, 0, width_i32, height_i32, 0xFFFF_FFFF);
                (self.api.render_page_bitmap)(bitmap, page, 0, 0, width_i32, height_i32, 0, flags);
                if !self.form.is_null() {
                    if let Some(ffl_draw) = self.api.ffl_draw {
                        ffl_draw(
                            self.form, bitmap, page, 0, 0, width_i32, height_i32, 0, flags,
                        );
                    }
                }
                (self.api.bitmap_destroy)(bitmap);
            }

            Ok(DecodedImage {
                width,
                height,
                pixels,
                physical_size_inches: Some((
                    f64::from(width_pts) / PDF_POINTS_PER_INCH,
                    f64::from(height_pts) / PDF_POINTS_PER_INCH,
                )),
            })
        })();

        if !self.form.is_null() {
            if let Some(before_close) = self.api.form_on_before_close_page {
                unsafe { before_close(page, self.form) };
            }
        }
        unsafe { (self.api.close_page)(page) };

        result
    }
}

impl Drop for LoadedDoc<'_> {
    fn drop(&mut self) {
        if !self.form.is_null() {
            if let Some(exit_form) = self.api.exit_form_fill_environment {
                unsafe { exit_form(self.form) };
            }
        }
        unsafe { (self.api.close_document)(self.doc) };
    }
}

/// Computes target pixel dimensions from PDF page points (72 DPI) for a target print DPI.
pub fn destination_pixels_for_points(
    width_pts: f32,
    height_pts: f32,
    target_dpi: u32,
    max_edge: u32,
) -> (u32, u32) {
    let scale = f64::from(target_dpi) / PDF_POINTS_PER_INCH;
    let mut width = (f64::from(width_pts) * scale).max(1.0);
    let mut height = (f64::from(height_pts) * scale).max(1.0);
    let max_side = width.max(height);
    if max_side > f64::from(max_edge) {
        let fit = f64::from(max_edge) / max_side;
        width *= fit;
        height *= fit;
    }
    (
        width.round().clamp(1.0, f64::from(u32::MAX)) as u32,
        height.round().clamp(1.0, f64::from(u32::MAX)) as u32,
    )
}

/// Reads the page count of a PDF using PDFium. `password` is the PDF open
/// password (`None` when the file is not protected).
pub fn count_pages(path: &Path, password: Option<&str>) -> Result<u32, String> {
    let runtime = pdfium_runtime()?;
    let api = runtime
        .lock()
        .map_err(|_| "PDFium 渲染锁已失效".to_string())?;
    let doc = LoadedDoc::open(&api, path, password)?;
    doc.page_count()
}

/// Renders a single 1-based page at `target_dpi` (capped to `max_edge`) as BGRA8.
pub fn render_page_at_dpi(
    path: &Path,
    page_number: u32,
    target_dpi: u32,
    max_edge: u32,
    password: Option<&str>,
) -> Result<DecodedImage, String> {
    let runtime = pdfium_runtime()?;
    let api = runtime
        .lock()
        .map_err(|_| "PDFium 渲染锁已失效".to_string())?;
    let doc = LoadedDoc::open(&api, path, password)?;
    let page_count = doc.page_count()?;
    if page_number < 1 || page_number > page_count {
        return Err(format!("页码 {page_number} 超出文档总页数 {page_count}"));
    }
    doc.render_page_bgra(page_number, |w, h| {
        Ok(destination_pixels_for_points(w, h, target_dpi, max_edge))
    })
}

/// Opens a PDF once and streams rendered pages to `consumer`, avoiding repeated
/// document parsing on multi-page print jobs while keeping peak RAM bounded to one page.
pub fn render_selected_pages_streaming(
    path: &Path,
    selected_pages: Option<&[u32]>,
    target_dpi: u32,
    max_edge: u32,
    password: Option<&str>,
    mut on_document_ready: impl FnMut(
        u32,
        &mut dyn FnMut(u32) -> Result<DecodedImage, String>,
    ) -> Result<(), String>,
) -> Result<(), String> {
    let runtime = pdfium_runtime()?;
    let api = runtime
        .lock()
        .map_err(|_| "PDFium 渲染锁已失效".to_string())?;
    let doc = LoadedDoc::open(&api, path, password)?;
    let page_count = doc.page_count()?;
    if let Some(pages) = selected_pages {
        if pages.is_empty() {
            return Err("页码范围未匹配到任何页面".to_string());
        }
        for &p in pages {
            if p < 1 || p > page_count {
                return Err(format!("页码 {p} 超出文档总页数 {page_count}"));
            }
        }
    }
    let mut render_one = |page_number: u32| -> Result<DecodedImage, String> {
        doc.render_page_bgra(page_number, |w, h| {
            Ok(destination_pixels_for_points(w, h, target_dpi, max_edge))
        })
    };
    on_document_ready(page_count, &mut render_one)
}

/// Renders a single 1-based page bounded by `max_edge` pixels and encodes it as PNG.
pub fn render_preview_page_png(
    path: &Path,
    page_number: u32,
    max_edge: u32,
    password: Option<&str>,
) -> Result<(u32, u32, Vec<u8>), String> {
    let decoded = {
        let runtime = pdfium_runtime()?;
        let api = runtime
            .lock()
            .map_err(|_| "PDFium 渲染锁已失效".to_string())?;
        let doc = LoadedDoc::open(&api, path, password)?;
        let page_count = doc.page_count()?;
        if page_number == 0 {
            return Err("预览页码必须从 1 开始".to_string());
        }
        if page_number > page_count {
            return Err(format!(
                "预览页码 {page_number} 超出 PDF 页数范围 1..={page_count}"
            ));
        }
        doc.render_page_bgra(page_number, |w_pts, h_pts| {
            // Convert points (72 DPI) to 96-DPI baseline so preview sizing matches WinRT DIPs.
            let dip_scale = 96.0 / PDF_POINTS_PER_INCH;
            let w_dip = f64::from(w_pts) * dip_scale;
            let h_dip = f64::from(h_pts) * dip_scale;
            let longest = w_dip.max(h_dip);
            let scale = (f64::from(max_edge) / longest).min(1.0);
            let width = (w_dip * scale).round().max(1.0) as u32;
            let height = (h_dip * scale).round().max(1.0) as u32;
            Ok((width.min(max_edge), height.min(max_edge)))
        })?
    };

    let png_bytes = encode_bgra_to_png(decoded.width, decoded.height, &decoded.pixels)?;
    Ok((decoded.width, decoded.height, png_bytes))
}

fn encode_bgra_to_png(width: u32, height: u32, bgra: &[u8]) -> Result<Vec<u8>, String> {
    let mut rgba = Vec::with_capacity(bgra.len());
    for pixel in bgra.chunks_exact(4) {
        rgba.push(pixel[2]); // R
        rgba.push(pixel[1]); // G
        rgba.push(pixel[0]); // B
        rgba.push(pixel[3]); // A
    }

    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder
            .write_header()
            .map_err(|error| format!("写入预览 PNG 头失败：{error}"))?;
        writer
            .write_image_data(&rgba)
            .map_err(|error| format!("编码预览 PNG 失败：{error}"))?;
    }
    Ok(out)
}

// Keep unused type alias warning away on targets where FPDF_InitLibraryWithConfig isn't called.
#[allow(dead_code)]
const _: c_uint = 0;

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document, Object, Stream};
    use std::fs;

    /// Builds a valid PDF containing:
    /// - A Signature Form Field Widget (`/Subtype /Widget`, `/FT /Sig`) with a red
    ///   appearance stream (`/AP << /N ... >>`) at `[50, 50, 200, 200]`
    /// - A Stamp Annotation (`/Subtype /Stamp`) with a red appearance stream
    ///   at `[250, 50, 400, 200]`
    fn write_pdf_with_signature_and_stamp(path: &Path) {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();

        let page_content_id = doc.add_object(Stream::new(dictionary! {}, Vec::new()));

        // Appearance stream drawing a solid red seal rectangle (1 0 0 rg).
        let seal_ap_stream = b"q 0.85 0.08 0.08 rg 0 0 150 150 re f Q".to_vec();
        let sig_ap_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 150.into(), 150.into()],
            },
            seal_ap_stream.clone(),
        ));
        let stamp_ap_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 150.into(), 150.into()],
            },
            seal_ap_stream,
        ));

        let page_id = doc.new_object_id();

        // Electronic signature widget (/FT /Sig, /F 4 = Print flag).
        let sig_widget_id = doc.add_object(dictionary! {
            "Type" => "Annot",
            "Subtype" => "Widget",
            "FT" => "Sig",
            "T" => Object::string_literal("Signature1"),
            "Rect" => vec![50.into(), 50.into(), 200.into(), 200.into()],
            "F" => 4_i64,
            "P" => page_id,
            "AP" => dictionary! {
                "N" => sig_ap_id,
            },
        });

        // Stamp annotation (/Subtype /Stamp, /F 4 = Print flag).
        let stamp_annot_id = doc.add_object(dictionary! {
            "Type" => "Annot",
            "Subtype" => "Stamp",
            "Name" => "Approved",
            "Rect" => vec![250.into(), 50.into(), 400.into(), 200.into()],
            "F" => 4_i64,
            "P" => page_id,
            "AP" => dictionary! {
                "N" => stamp_ap_id,
            },
        });

        doc.objects.insert(
            page_id,
            Object::Dictionary(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
                "Contents" => page_content_id,
                "Annots" => vec![sig_widget_id.into(), stamp_annot_id.into()],
            }),
        );

        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Count" => 1_i64,
                "Kids" => vec![page_id.into()],
            }),
        );

        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
            "AcroForm" => dictionary! {
                "Fields" => vec![sig_widget_id.into()],
                "SigFlags" => 3_i64,
            },
        });
        doc.trailer.set("Root", catalog_id);
        doc.save(path).expect("save signature fixture pdf");
    }

    fn count_red_pixels(image: &DecodedImage) -> usize {
        image
            .pixels
            .chunks_exact(4)
            .filter(|px| {
                let b = px[0];
                let g = px[1];
                let r = px[2];
                r > 180 && g < 80 && b < 80
            })
            .count()
    }

    #[test]
    fn destination_pixels_scale_from_72_dpi_points_and_cap_edge() {
        // US Letter landscape: 792 x 612 pts = 11 x 8.5 in → at 300 DPI = 3300 x 2550 px
        let (w, h) = destination_pixels_for_points(792.0, 612.0, 300, 5000);
        assert_eq!((w, h), (3300, 2550));

        let (cw, ch) = destination_pixels_for_points(20000.0, 10000.0, 300, 5000);
        assert!(cw <= 5000 && ch <= 5000);
    }

    #[test]
    fn renders_electronic_signature_widget_and_stamp_annotations() {
        assert!(
            is_available(),
            "pdfium.dll 未就绪，请先运行 `npm run pdfium:fetch`"
        );

        let dir = std::env::temp_dir().join(format!(
            "printassist-pdfium-中文测试-{}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let pdf_path = dir.join("电子签章测试.pdf");
        write_pdf_with_signature_and_stamp(&pdf_path);

        assert_eq!(count_pages(&pdf_path, None).expect("count pages"), 1);

        let rendered =
            render_page_at_dpi(&pdf_path, 1, 144, 5000, None).expect("render with pdfium");
        let red_pixels = count_red_pixels(&rendered);
        let (phys_w, phys_h) = rendered
            .physical_size_inches
            .expect("physical inches present");

        // Also test preview PNG output on the same signed PDF.
        let (pw, ph, png_bytes) =
            render_preview_page_png(&pdf_path, 1, 240, None).expect("render preview png");

        let _ = fs::remove_dir_all(&dir);

        // Two 150x150 pt red seals at 144 DPI = two 300x300 px squares = 180,000 red pixels.
        assert!(
            red_pixels > 100_000,
            "expected electronic signature & stamp red pixels to be rendered, got only {red_pixels}"
        );
        assert!((phys_w - 595.0 / 72.0).abs() < 0.05, "phys_w={phys_w}");
        assert!((phys_h - 842.0 / 72.0).abs() < 0.05, "phys_h={phys_h}");
        assert!(pw > 0 && ph > 0 && pw <= 240 && ph <= 240);
        assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
