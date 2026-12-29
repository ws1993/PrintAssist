//! Low-resolution document previews, isolated from the high-quality print path.

use super::{
    detect_document_kind, office::convert_office_to_pdf_with_options, DocumentKind,
    ExcelOrientation, ExcelPageOptions, ExcelScaleMode,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const DEFAULT_PREVIEW_MAX_EDGE: u32 = 240;
const MIN_PREVIEW_MAX_EDGE: u32 = 64;
const MAX_PREVIEW_MAX_EDGE: u32 = 2048;
/// Cross-process persistent cache retention (7 days) and total disk budget (512 MB).
const PREVIEW_CACHE_TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const PREVIEW_CACHE_MAX_BYTES: u64 = 512 * 1024 * 1024;
/// 转换产物格式/逻辑变化时改这个值，旧的缓存 PDF 立即失效。
/// 2：加入 WPS 单元格图片归一化与图片行 customHeight 修正。
const PREVIEW_CONVERSION_REVISION: &[u8] = b"conversion-rev-2";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedDocumentPreview {
    pub pdf_path: String,
    pub page_count: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedPreviewPage {
    pub page_number: u32,
    pub width: u32,
    pub height: u32,
    pub png_base64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SourceFingerprint {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    excel_options: ExcelPageOptions,
}

struct CachedOfficePreview {
    fingerprint: SourceFingerprint,
    prepared: PreparedDocumentPreview,
}

static OFFICE_PREVIEW_CACHE: OnceLock<
    Mutex<HashMap<(PathBuf, ExcelPageOptions), CachedOfficePreview>>,
> = OnceLock::new();

/// Separate conversion serialization lock so slow Office COM exports never block
/// fast memory/disk cache hits for already-converted documents.
static OFFICE_CONVERT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static PREVIEW_CACHE_CLEANUP_ONCE: OnceLock<()> = OnceLock::new();

fn office_preview_cache(
) -> &'static Mutex<HashMap<(PathBuf, ExcelPageOptions), CachedOfficePreview>> {
    OFFICE_PREVIEW_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn office_convert_lock() -> &'static Mutex<()> {
    OFFICE_CONVERT_LOCK.get_or_init(|| Mutex::new(()))
}

#[tauri::command]
pub async fn prepare_document_preview(
    app: tauri::AppHandle,
    path: String,
    excel_options: Option<ExcelPageOptions>,
    password: Option<String>,
) -> Result<PreparedDocumentPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        prepare_document_preview_blocking(
            Some(&app),
            path,
            excel_options.unwrap_or_default(),
            password,
        )
    })
    .await
    .map_err(|error| format!("准备文档预览任务失败: {error}"))?
}

fn prepare_document_preview_blocking(
    app: Option<&tauri::AppHandle>,
    path: String,
    excel_options: ExcelPageOptions,
    password: Option<String>,
) -> Result<PreparedDocumentPreview, String> {
    let source_path = PathBuf::from(path);
    let kind = detect_document_kind(&source_path);

    match kind {
        DocumentKind::Pdf => {
            let started_at = Instant::now();
            let page_count = pdf_page_count(&source_path, password.as_deref())?;
            crate::logging::info(
                "preview",
                &format!(
                    "pdf-page-count pages={page_count} ms={} path={}",
                    started_at.elapsed().as_millis(),
                    source_path.display()
                ),
            );
            Ok(PreparedDocumentPreview {
                pdf_path: source_path.to_string_lossy().into_owned(),
                page_count,
            })
        }
        DocumentKind::Word | DocumentKind::Excel | DocumentKind::PowerPoint => {
            let effective_options = if kind == DocumentKind::Excel {
                excel_options
            } else {
                ExcelPageOptions::default()
            };
            prepare_office_preview(source_path, kind, effective_options)
        }
        DocumentKind::Markdown => {
            // 同一个 PDF 既供逐页预览，也供实际打印：预览到的分页就是打印的分页。
            let app = app.ok_or_else(|| "Markdown 分页需要应用运行时上下文".to_string())?;
            let prepared = crate::documents::markdown_pdf::prepare_markdown_pdf(
                app,
                &source_path,
                &preview_cache_root_dir(),
            )?;
            Ok(PreparedDocumentPreview {
                pdf_path: prepared.pdf_path.to_string_lossy().into_owned(),
                page_count: prepared.page_count,
            })
        }
        DocumentKind::Image | DocumentKind::Text | DocumentKind::Unknown => Err(format!(
            "不支持预览此文件格式: {}",
            source_path
                .extension()
                .and_then(|extension| extension.to_str())
                .unwrap_or("无扩展名")
        )),
    }
}

/// Shared entry point for the print pipeline (`fallback_office_via_pdf`):
/// reuses an unchanged Office document's already-converted PDF from the
/// persistent preview cache so "preview then print" (or "print then reprint")
/// avoids launching a second Office COM process.
pub fn get_or_convert_office_pdf(
    source_path: &Path,
    kind: DocumentKind,
    excel_options: ExcelPageOptions,
) -> Result<PathBuf, String> {
    let effective_options = if kind == DocumentKind::Excel {
        excel_options
    } else {
        ExcelPageOptions::default()
    };
    let prepared = prepare_office_preview(source_path.to_path_buf(), kind, effective_options)?;
    Ok(PathBuf::from(prepared.pdf_path))
}

fn prepare_office_preview(
    source_path: PathBuf,
    kind: DocumentKind,
    excel_options: ExcelPageOptions,
) -> Result<PreparedDocumentPreview, String> {
    PREVIEW_CACHE_CLEANUP_ONCE.get_or_init(cleanup_stale_preview_files);
    let source_path = fs::canonicalize(&source_path)
        .map_err(|error| format!("无法解析 Office 源文件路径: {error}"))?;
    let fingerprint = source_fingerprint(&source_path, excel_options)?;
    let cache_key = (fingerprint.path.clone(), fingerprint.excel_options);
    let started_at = Instant::now();
    let source_label = fingerprint.path.display().to_string();

    // 1. Fast in-memory hit (lock held only for HashMap lookup).
    {
        let cache = office_preview_cache()
            .lock()
            .map_err(|_| "Office 预览缓存锁已失效".to_string())?;
        if let Some(cached) = cache.get(&cache_key) {
            if cached.fingerprint == fingerprint
                && Path::new(&cached.prepared.pdf_path).is_file()
                && cached.prepared.page_count > 0
            {
                crate::logging::info(
                    "preview",
                    &format!(
                        "preview-hit memory {} ms={} path={}",
                        cached.prepared.page_count,
                        started_at.elapsed().as_millis(),
                        source_label
                    ),
                );
                return Ok(cached.prepared.clone());
            }
        }
    }

    let cache_path = preview_cache_path(&fingerprint);

    // 2. Persistent cross-process disk cache hit (survives app restarts).
    if let Some(disk_hit) = try_load_cached_pdf(&cache_key, &fingerprint, &cache_path) {
        crate::logging::info(
            "preview",
            &format!(
                "preview-hit disk {} ms={} path={}",
                disk_hit.page_count,
                started_at.elapsed().as_millis(),
                source_label
            ),
        );
        return Ok(disk_hit);
    }

    // 3. Serialize actual Office COM conversions without blocking cache readers above.
    let _convert_guard = office_convert_lock()
        .lock()
        .map_err(|_| "Office 转换互斥锁已失效".to_string())?;

    // Double-check after acquiring the conversion lock in case a concurrent request
    // for the exact same document+options just finished converting.
    if let Some(disk_hit) = try_load_cached_pdf(&cache_key, &fingerprint, &cache_path) {
        crate::logging::info(
            "preview",
            &format!(
                "preview-hit disk-after-lock {} ms={} path={}",
                disk_hit.page_count,
                started_at.elapsed().as_millis(),
                source_label
            ),
        );
        return Ok(disk_hit);
    }

    let convert_started_at = Instant::now();
    let generated_pdf = convert_office_to_pdf_with_options(&fingerprint.path, kind, excel_options)?;
    let convert_ms = convert_started_at.elapsed().as_millis();
    move_to_preview_cache(&generated_pdf, &cache_path)?;
    let page_count = match pdf_page_count(&cache_path, None) {
        Ok(page_count) => page_count,
        Err(error) => {
            let _ = fs::remove_file(&cache_path);
            return Err(error);
        }
    };
    let prepared = PreparedDocumentPreview {
        pdf_path: cache_path.to_string_lossy().into_owned(),
        page_count,
    };
    crate::logging::info(
        "preview",
        &format!(
            "preview-miss convert_ms={convert_ms} pages={page_count} total_ms={} path={source_label}",
            started_at.elapsed().as_millis()
        ),
    );

    if let Ok(mut cache) = office_preview_cache().lock() {
        if let Some(previous) = cache.insert(
            cache_key,
            CachedOfficePreview {
                fingerprint,
                prepared: prepared.clone(),
            },
        ) {
            if previous.prepared.pdf_path != prepared.pdf_path {
                let _ = fs::remove_file(previous.prepared.pdf_path);
            }
        }
    }
    Ok(prepared)
}

fn try_load_cached_pdf(
    cache_key: &(PathBuf, ExcelPageOptions),
    fingerprint: &SourceFingerprint,
    cache_path: &Path,
) -> Option<PreparedDocumentPreview> {
    if !cache_path.is_file() {
        return None;
    }
    let page_count = match pdf_page_count(cache_path, None) {
        Ok(count) if count > 0 => count,
        _ => {
            let _ = fs::remove_file(cache_path);
            return None;
        }
    };
    let prepared = PreparedDocumentPreview {
        pdf_path: cache_path.to_string_lossy().into_owned(),
        page_count,
    };
    if let Ok(mut cache) = office_preview_cache().lock() {
        cache.insert(
            cache_key.clone(),
            CachedOfficePreview {
                fingerprint: fingerprint.clone(),
                prepared: prepared.clone(),
            },
        );
    }
    Some(prepared)
}

pub(crate) fn preview_cache_root_dir() -> PathBuf {
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        if !base.as_os_str().is_empty() {
            return base.join("PrintAssist").join("preview-cache-v4");
        }
    }
    std::env::temp_dir().join("printassist-document-preview-v4")
}

fn cleanup_stale_preview_files() {
    // Clean legacy v1/v2/v3 preview caches (v2 stored WinRT renders that could miss PDF seals; v3 may hold pre-WPS-cellimage PDFs).
    let legacy_v1 = std::env::temp_dir().join("printassist-document-preview-v1");
    let _ = fs::remove_dir_all(legacy_v1);
    let legacy_v2_temp = std::env::temp_dir().join("printassist-document-preview-v2");
    let _ = fs::remove_dir_all(legacy_v2_temp);
    let legacy_v3_temp = std::env::temp_dir().join("printassist-document-preview-v3");
    let _ = fs::remove_dir_all(legacy_v3_temp);
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        if !base.as_os_str().is_empty() {
            let _ = fs::remove_dir_all(base.join("PrintAssist").join("preview-cache-v2"));
            // v3 缓存可能含 WPS 单元格图片归一化之前生成的旧 PDF，升级后一并清掉。
            let _ = fs::remove_dir_all(base.join("PrintAssist").join("preview-cache-v3"));
        }
    }

    let root = preview_cache_root_dir();
    let mut candidates: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
    let now = SystemTime::now();

    for dir in [root.clone(), root.join("pages")] {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let ext = path.extension().and_then(|value| value.to_str());
            if !matches!(ext, Some("pdf" | "png" | "tmp")) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let modified = meta.modified().unwrap_or(UNIX_EPOCH);
            if ext == Some("tmp")
                || now
                    .duration_since(modified)
                    .is_ok_and(|age| age > PREVIEW_CACHE_TTL)
            {
                let _ = fs::remove_file(&path);
                continue;
            }
            candidates.push((path, modified, meta.len()));
        }
    }

    let mut total_bytes: u64 = candidates.iter().map(|(_, _, len)| *len).sum();
    if total_bytes <= PREVIEW_CACHE_MAX_BYTES {
        return;
    }

    // Evict oldest files first until under budget.
    candidates.sort_by_key(|(_, modified, _)| *modified);
    for (path, _, len) in candidates {
        if total_bytes <= PREVIEW_CACHE_MAX_BYTES {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
        }
    }
}

fn source_fingerprint(
    path: &Path,
    excel_options: ExcelPageOptions,
) -> Result<SourceFingerprint, String> {
    let metadata = fs::metadata(path).map_err(|error| format!("无法读取源文件信息: {error}"))?;
    if !metadata.is_file() {
        return Err("预览源路径不是文件".to_string());
    }
    let modified = metadata
        .modified()
        .map_err(|error| format!("无法读取源文件修改时间: {error}"))?;

    Ok(SourceFingerprint {
        path: path.to_path_buf(),
        size: metadata.len(),
        modified,
        excel_options,
    })
}

/// Deterministic 128-bit FNV-1a/SplitMix64 digest so cache filenames stay
/// stable across process restarts without external crypto/hash dependencies.
fn deterministic_digest_128(chunks: &[&[u8]]) -> (u64, u64) {
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h2: u64 = 0x8422_2325_cbf2_9ce4;
    for chunk in chunks {
        for &byte in *chunk {
            h1 ^= u64::from(byte);
            h1 = h1.wrapping_mul(0x0000_0100_0000_01b3);
            h2 = h2.wrapping_add(u64::from(byte) ^ 0x9e);
            h2 = h2.wrapping_mul(0x9e37_79b9_7f4a_7c15);
            h2 ^= h2 >> 29;
        }
        // Field separator byte
        h1 ^= 0xff;
        h1 = h1.wrapping_mul(0x0000_0100_0000_01b3);
    }
    (h1, h2)
}

fn preview_cache_path(fingerprint: &SourceFingerprint) -> PathBuf {
    let path_str = fingerprint.path.to_string_lossy();
    let size_bytes = fingerprint.size.to_le_bytes();
    let (secs, nanos) = match fingerprint.modified.duration_since(UNIX_EPOCH) {
        Ok(duration) => (duration.as_secs(), duration.subsec_nanos()),
        Err(_) => (0, 0),
    };
    let secs_bytes = secs.to_le_bytes();
    let nanos_bytes = nanos.to_le_bytes();
    let scale_code: u8 = match fingerprint.excel_options.scale_mode {
        ExcelScaleMode::Original => 0,
        ExcelScaleMode::FitSheet => 1,
        ExcelScaleMode::FitAllColumns => 2,
        ExcelScaleMode::FitAllRows => 3,
    };
    let orient_code: u8 = match fingerprint.excel_options.orientation {
        ExcelOrientation::Original => 0,
        ExcelOrientation::Landscape => 1,
        ExcelOrientation::Portrait => 2,
    };
    let option_bytes = [scale_code, orient_code];
    let (hi, lo) = deterministic_digest_128(&[
        path_str.as_bytes(),
        &size_bytes,
        &secs_bytes,
        &nanos_bytes,
        &option_bytes,
        PREVIEW_CONVERSION_REVISION,
    ]);
    preview_cache_root_dir().join(format!("{hi:016x}{lo:016x}.pdf"))
}

fn read_png_ihdr_dimensions(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 24 || !png.starts_with(b"\x89PNG\r\n\x1a\n") || &png[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
    let height = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
    if width == 0 || height == 0 {
        return None;
    }
    Some((width, height))
}

fn move_to_preview_cache(generated: &Path, destination: &Path) -> Result<(), String> {
    let parent = destination
        .parent()
        .ok_or_else(|| "预览缓存路径没有父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建预览缓存目录: {error}"))?;

    if destination.exists() {
        fs::remove_file(destination)
            .map_err(|error| format!("无法替换旧的预览缓存文件: {error}"))?;
    }

    match fs::rename(generated, destination) {
        Ok(()) => Ok(()),
        Err(rename_error) => {
            fs::copy(generated, destination).map_err(|copy_error| {
                format!(
                    "无法保存 Office 预览 PDF（移动失败: {rename_error}；复制失败: {copy_error}）"
                )
            })?;
            fs::remove_file(generated)
                .map_err(|error| format!("无法清理 Office 转换临时文件: {error}"))?;
            Ok(())
        }
    }
}

/// 页数缓存键：路径 + 大小 + 修改时间 + 密码。任一变化即视为不同文档。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct PageCountCacheKey {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    password: Option<String>,
}

const PDF_PAGE_COUNT_CACHE_CAPACITY: usize = 128;

static PDF_PAGE_COUNT_CACHE: OnceLock<Mutex<HashMap<PageCountCacheKey, u32>>> = OnceLock::new();

fn pdf_page_count_cache() -> &'static Mutex<HashMap<PageCountCacheKey, u32>> {
    PDF_PAGE_COUNT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn page_count_cache_key(path: &Path, password: Option<&str>) -> Option<PageCountCacheKey> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok()?;
    Some(PageCountCacheKey {
        path: path.to_path_buf(),
        size: metadata.len(),
        modified,
        password: password.map(str::to_owned),
    })
}

fn pdf_page_count(path: &Path, password: Option<&str>) -> Result<u32, String> {
    let cache_key = page_count_cache_key(path, password);
    if let Some(key) = cache_key.as_ref() {
        if let Ok(cache) = pdf_page_count_cache().lock() {
            if let Some(pages) = cache.get(key) {
                return Ok(*pages);
            }
        }
    }
    // Shared lenient loader: files with a broken tail would otherwise fail here
    // even though WinRT renders them fine.
    let count = crate::documents::pdf_load::count_pdf_pages(path, password)
        .map_err(|error| format!("无法读取预览 PDF（{}）: {error}", path.display()))?;
    if let Some(key) = cache_key {
        if let Ok(mut cache) = pdf_page_count_cache().lock() {
            if cache.len() >= PDF_PAGE_COUNT_CACHE_CAPACITY {
                cache.clear();
            }
            cache.insert(key, count.pages);
        }
    }
    Ok(count.pages)
}

#[cfg(test)]
mod page_count_cache_tests {
    use super::*;

    #[test]
    fn page_count_cache_key_tracks_size_and_password() {
        let dir = std::env::temp_dir().join(format!(
            "printassist-page-count-cache-{}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("probe.pdf");
        fs::write(&path, b"%PDF-1.4").expect("write probe");

        let first = page_count_cache_key(&path, None).expect("key");
        let same = page_count_cache_key(&path, None).expect("key");
        assert_eq!(first, same);

        fs::write(&path, b"%PDF-1.4%extra").expect("rewrite probe");
        let changed = page_count_cache_key(&path, None).expect("key");
        assert_ne!(first, changed);

        let with_password = page_count_cache_key(&path, Some("secret")).expect("key");
        assert_ne!(changed, with_password);

        let _ = fs::remove_dir_all(&dir);
    }
}

#[tauri::command]
pub async fn render_document_preview_page(
    path: String,
    page_number: u32,
    max_edge: Option<u32>,
    password: Option<String>,
) -> Result<RenderedPreviewPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        render_document_preview_page_blocking(path, page_number, max_edge, password)
    })
    .await
    .map_err(|error| format!("渲染文档预览任务失败: {error}"))?
}

#[cfg(windows)]
fn render_document_preview_page_blocking(
    path: String,
    page_number: u32,
    max_edge: Option<u32>,
    password: Option<String>,
) -> Result<RenderedPreviewPage, String> {
    let started_at = Instant::now();
    let rendered = winrt_preview::render_page(
        &path,
        page_number,
        normalized_max_edge(max_edge),
        password.as_deref(),
    )?;
    crate::logging::info(
        "preview",
        &format!(
            "preview-render page={page_number} ms={} path={path}",
            started_at.elapsed().as_millis()
        ),
    );
    Ok(rendered)
}

#[cfg(not(windows))]
fn render_document_preview_page_blocking(
    path: String,
    page_number: u32,
    max_edge: Option<u32>,
    password: Option<String>,
) -> Result<RenderedPreviewPage, String> {
    let _ = (path, page_number, max_edge, password);
    Err("当前平台不支持原生 PDF 预览渲染，请在 Windows 上使用此命令".to_string())
}

fn normalized_max_edge(max_edge: Option<u32>) -> u32 {
    max_edge
        .unwrap_or(DEFAULT_PREVIEW_MAX_EDGE)
        .clamp(MIN_PREVIEW_MAX_EDGE, MAX_PREVIEW_MAX_EDGE)
}

fn validate_page_number(page_number: u32, page_count: u32) -> Result<(), String> {
    if page_count == 0 {
        return Err("PDF 不含可预览页面".to_string());
    }
    if page_number == 0 {
        return Err("预览页码必须从 1 开始".to_string());
    }
    if page_number > page_count {
        return Err(format!(
            "预览页码 {page_number} 超出 PDF 页数范围 1..={page_count}"
        ));
    }
    Ok(())
}

fn preview_dimensions(
    source_width: f32,
    source_height: f32,
    max_edge: u32,
) -> Result<(u32, u32), String> {
    if !source_width.is_finite()
        || !source_height.is_finite()
        || source_width <= 0.0
        || source_height <= 0.0
    {
        return Err("PDF 页面尺寸无效".to_string());
    }

    let source_width = f64::from(source_width);
    let source_height = f64::from(source_height);
    let longest_edge = source_width.max(source_height);
    let scale = (f64::from(max_edge) / longest_edge).min(1.0);
    let width = (source_width * scale).round().max(1.0) as u32;
    let height = (source_height * scale).round().max(1.0) as u32;
    Ok((width.min(max_edge), height.min(max_edge)))
}

fn encode_base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);

        encoded.push(ALPHABET[usize::from(first >> 2)] as char);
        encoded.push(ALPHABET[usize::from(((first & 0b0000_0011) << 4) | (second >> 4))] as char);
        if chunk.len() > 1 {
            encoded
                .push(ALPHABET[usize::from(((second & 0b0000_1111) << 2) | (third >> 6))] as char);
        } else {
            encoded.push('=');
        }
        if chunk.len() > 2 {
            encoded.push(ALPHABET[usize::from(third & 0b0011_1111)] as char);
        } else {
            encoded.push('=');
        }
    }
    encoded
}

#[cfg(windows)]
mod winrt_preview {
    use super::{
        deterministic_digest_128, encode_base64, preview_cache_root_dir, preview_dimensions,
        read_png_ihdr_dimensions, validate_page_number, RenderedPreviewPage,
        PREVIEW_CACHE_CLEANUP_ONCE,
    };
    use crate::documents::office_com::{absolute_path_text, ComApartment};
    use std::collections::VecDeque;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, OnceLock};
    use std::time::{SystemTime, UNIX_EPOCH};
    use windows::{
        core::HSTRING,
        Data::Pdf::{PdfDocument, PdfPage, PdfPageRenderOptions},
        Storage::{
            StorageFile,
            Streams::{DataReader, InMemoryRandomAccessStream},
        },
    };

    const PDF_DOC_POOL_CAPACITY: usize = 4;

    #[derive(Clone, PartialEq, Eq)]
    struct PdfDocPoolKey {
        path: PathBuf,
        size: u64,
        modified: SystemTime,
    }

    static PDF_DOC_POOL: OnceLock<Mutex<VecDeque<(PdfDocPoolKey, PdfDocument)>>> = OnceLock::new();

    fn pdf_doc_pool() -> &'static Mutex<VecDeque<(PdfDocPoolKey, PdfDocument)>> {
        PDF_DOC_POOL.get_or_init(|| Mutex::new(VecDeque::with_capacity(PDF_DOC_POOL_CAPACITY)))
    }

    fn page_bitmap_cache_path(key: &PdfDocPoolKey, page_number: u32, max_edge: u32) -> PathBuf {
        let path_str = key.path.to_string_lossy();
        let size_bytes = key.size.to_le_bytes();
        let (secs, nanos) = match key.modified.duration_since(UNIX_EPOCH) {
            Ok(duration) => (duration.as_secs(), duration.subsec_nanos()),
            Err(_) => (0, 0),
        };
        let secs_bytes = secs.to_le_bytes();
        let nanos_bytes = nanos.to_le_bytes();
        let (hi, lo) = deterministic_digest_128(&[
            path_str.as_bytes(),
            &size_bytes,
            &secs_bytes,
            &nanos_bytes,
        ]);
        preview_cache_root_dir()
            .join("pages")
            .join(format!("{hi:016x}{lo:016x}_p{page_number}_e{max_edge}.png"))
    }

    fn load_or_get_pdf_document(
        canonical_path: &Path,
        key: &PdfDocPoolKey,
    ) -> Result<PdfDocument, String> {
        if let Ok(mut pool) = pdf_doc_pool().lock() {
            if let Some(index) = pool.iter().position(|(k, _)| k == key) {
                let entry = pool.remove(index).expect("entry exists");
                let doc = entry.1.clone();
                pool.push_back(entry);
                return Ok(doc);
            }
        }

        let path_text = absolute_path_text(canonical_path)?;
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path_text))
            .map_err(|error| format!("无法打开预览 PDF: {error}"))?
            .get()
            .map_err(|error| format!("等待打开预览 PDF 失败: {error}"))?;
        let document = PdfDocument::LoadFromFileAsync(&file)
            .map_err(|error| format!("无法加载预览 PDF: {error}"))?
            .get()
            .map_err(|error| format!("等待加载预览 PDF 失败: {error}"))?;

        if let Ok(mut pool) = pdf_doc_pool().lock() {
            if let Some(index) = pool.iter().position(|(k, _)| k.path == key.path) {
                pool.remove(index);
            } else if pool.len() >= PDF_DOC_POOL_CAPACITY {
                pool.pop_front();
            }
            pool.push_back((key.clone(), document.clone()));
        }
        Ok(document)
    }

    struct PageGuard(PdfPage);

    impl Drop for PageGuard {
        fn drop(&mut self) {
            let _ = self.0.Close();
        }
    }

    pub(super) fn render_page(
        path: &str,
        page_number: u32,
        max_edge: u32,
        password: Option<&str>,
    ) -> Result<RenderedPreviewPage, String> {
        PREVIEW_CACHE_CLEANUP_ONCE.get_or_init(super::cleanup_stale_preview_files);
        let canonical = std::fs::canonicalize(path)
            .map_err(|error| format!("无法解析预览 PDF 路径: {error}"))?;
        let meta = fs::metadata(&canonical)
            .map_err(|error| format!("无法读取预览 PDF 元信息: {error}"))?;
        let doc_key = PdfDocPoolKey {
            path: canonical.clone(),
            size: meta.len(),
            modified: meta.modified().unwrap_or(UNIX_EPOCH),
        };
        let png_cache = page_bitmap_cache_path(&doc_key, page_number, max_edge);

        // 1. Persistent disk PNG bitmap hit: avoids PDF load altogether (<2 ms).
        if let Ok(cached_png) = fs::read(&png_cache) {
            if let Some((width, height)) = read_png_ihdr_dimensions(&cached_png) {
                return Ok(RenderedPreviewPage {
                    page_number,
                    width,
                    height,
                    png_base64: encode_base64(&cached_png),
                });
            }
        }

        // 2. Prefer PDFium so preview renders electronic signatures/stamps identically to print.
        if crate::documents::pdfium::is_available() {
            let (width, height, png) = crate::documents::pdfium::render_preview_page_png(
                &canonical,
                page_number,
                max_edge,
                password,
            )?;
            if let Some(parent) = png_cache.parent() {
                if fs::create_dir_all(parent).is_ok() {
                    let tmp_path = png_cache.with_extension(format!(
                        "tmp-{}-{}",
                        std::process::id(),
                        page_number
                    ));
                    if fs::write(&tmp_path, &png).is_ok() {
                        let _ = fs::rename(&tmp_path, &png_cache);
                        let _ = fs::remove_file(&tmp_path);
                    }
                }
            }
            return Ok(RenderedPreviewPage {
                page_number,
                width,
                height,
                png_base64: encode_base64(&png),
            });
        }

        // 3. Fallback: Reuse cached WinRT PdfDocument handle when PDFium DLL is unavailable.
        if password.filter(|value| !value.is_empty()).is_some() {
            return Err(
                "当前环境缺少内置 PDF 渲染引擎（pdfium.dll），无法预览带打开密码的 PDF".to_string(),
            );
        }
        let _apartment = ComApartment::enter()?;
        let document = load_or_get_pdf_document(&canonical, &doc_key)?;
        let page_count = document
            .PageCount()
            .map_err(|error| format!("无法读取预览 PDF 页数: {error}"))?;
        validate_page_number(page_number, page_count)?;

        // Load and prepare only the requested page; never enumerate the document.
        let page = PageGuard(
            document
                .GetPage(page_number - 1)
                .map_err(|error| format!("无法加载预览页 {page_number}: {error}"))?,
        );
        page.0
            .PreparePageAsync()
            .map_err(|error| format!("无法准备预览页 {page_number}: {error}"))?
            .get()
            .map_err(|error| format!("等待准备预览页 {page_number} 失败: {error}"))?;
        let page_size = page
            .0
            .Size()
            .map_err(|error| format!("无法读取预览页尺寸: {error}"))?;
        let (width, height) = preview_dimensions(page_size.Width, page_size.Height, max_edge)?;

        let options = PdfPageRenderOptions::new()
            .map_err(|error| format!("无法创建 PDF 预览渲染选项: {error}"))?;
        options
            .SetDestinationWidth(width)
            .map_err(|error| format!("无法设置预览宽度: {error}"))?;
        options
            .SetDestinationHeight(height)
            .map_err(|error| format!("无法设置预览高度: {error}"))?;
        options
            .SetIsIgnoringHighContrast(true)
            .map_err(|error| format!("无法设置预览高对比度选项: {error}"))?;

        let stream = InMemoryRandomAccessStream::new()
            .map_err(|error| format!("无法创建预览 PNG 内存流: {error}"))?;
        page.0
            .RenderWithOptionsToStreamAsync(&stream, &options)
            .map_err(|error| format!("无法渲染预览页 {page_number}: {error}"))?
            .get()
            .map_err(|error| format!("等待渲染预览页 {page_number} 失败: {error}"))?;

        let read_result = read_png_bytes(&stream);
        let close_result = stream.Close();
        let png = read_result?;
        close_result.map_err(|error| format!("关闭预览 PNG 内存流失败: {error}"))?;
        if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("WinRT 预览渲染结果不是 PNG 数据".to_string());
        }

        // Best-effort atomic disk cache write for instant re-opens across sessions.
        if let Some(parent) = png_cache.parent() {
            if fs::create_dir_all(parent).is_ok() {
                let tmp_path =
                    png_cache.with_extension(format!("tmp-{}-{}", std::process::id(), page_number));
                if fs::write(&tmp_path, &png).is_ok() {
                    let _ = fs::rename(&tmp_path, &png_cache);
                    let _ = fs::remove_file(&tmp_path);
                }
            }
        }

        Ok(RenderedPreviewPage {
            page_number,
            width,
            height,
            png_base64: encode_base64(&png),
        })
    }

    fn read_png_bytes(stream: &InMemoryRandomAccessStream) -> Result<Vec<u8>, String> {
        let size = stream
            .Size()
            .map_err(|error| format!("无法读取预览 PNG 大小: {error}"))?;
        let count = u32::try_from(size).map_err(|_| "预览 PNG 数据超出支持范围".to_string())?;
        if count == 0 {
            return Err("WinRT 未生成预览 PNG 数据".to_string());
        }
        let input = stream
            .GetInputStreamAt(0)
            .map_err(|error| format!("无法读取预览 PNG 流: {error}"))?;
        let reader = DataReader::CreateDataReader(&input)
            .map_err(|error| format!("无法创建预览 PNG 读取器: {error}"))?;

        let result = (|| {
            let loaded = reader
                .LoadAsync(count)
                .map_err(|error| format!("无法加载预览 PNG 数据: {error}"))?
                .get()
                .map_err(|error| format!("等待读取预览 PNG 数据失败: {error}"))?;
            if loaded != count {
                return Err(format!(
                    "预览 PNG 读取不完整：预期 {count} 字节，实际 {loaded} 字节"
                ));
            }
            let mut bytes = vec![0_u8; count as usize];
            reader
                .ReadBytes(&mut bytes)
                .map_err(|error| format!("无法复制预览 PNG 数据: {error}"))?;
            Ok(bytes)
        })();
        let close_result = reader.Close();
        let bytes = result?;
        close_result.map_err(|error| format!("关闭预览 PNG 读取器失败: {error}"))?;
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    #[test]
    fn rejects_unsupported_preview_formats_before_io() {
        for path in ["fixture.png", "fixture.txt", "fixture"] {
            let error = prepare_document_preview_blocking(
                None,
                path.to_string(),
                ExcelPageOptions::default(),
                None,
            )
            .unwrap_err();
            assert!(error.contains("不支持预览此文件格式"), "{error}");
        }
    }

    #[test]
    fn clamps_preview_edge_and_uses_default() {
        assert_eq!(normalized_max_edge(None), 240);
        assert_eq!(normalized_max_edge(Some(1)), 64);
        assert_eq!(normalized_max_edge(Some(64)), 64);
        assert_eq!(normalized_max_edge(Some(2048)), 2048);
        assert_eq!(normalized_max_edge(Some(4096)), 2048);
    }

    #[test]
    fn validates_one_based_page_numbers() {
        assert!(validate_page_number(1, 2).is_ok());
        assert!(validate_page_number(2, 2).is_ok());
        assert!(validate_page_number(0, 2)
            .unwrap_err()
            .contains("从 1 开始"));
        assert!(validate_page_number(3, 2).unwrap_err().contains("超出"));
        assert!(validate_page_number(1, 0).is_err());
    }

    #[test]
    fn computes_aspect_preserving_bounded_dimensions() {
        assert_eq!(preview_dimensions(200.0, 100.0, 100).unwrap(), (100, 50));
        assert_eq!(preview_dimensions(100.0, 200.0, 100).unwrap(), (50, 100));
        assert_eq!(preview_dimensions(100.0, 50.0, 240).unwrap(), (100, 50));
        assert_eq!(preview_dimensions(1.0, 1000.0, 100).unwrap(), (1, 100));
        assert!(preview_dimensions(0.0, 100.0, 100).is_err());
        assert!(preview_dimensions(f32::NAN, 100.0, 100).is_err());
    }

    #[test]
    fn fingerprint_changes_with_path_size_and_modification_time() {
        let modified = UNIX_EPOCH + Duration::from_secs(100);
        let original = SourceFingerprint {
            path: PathBuf::from("documents/a/report.docx"),
            size: 10,
            modified,
            excel_options: ExcelPageOptions::default(),
        };
        assert_eq!(original, original.clone());
        assert_ne!(
            original,
            SourceFingerprint {
                size: 11,
                ..original.clone()
            }
        );
        assert_ne!(
            original,
            SourceFingerprint {
                // Windows 的 SystemTime 内部以 FILETIME（100ns）为最小单位，
                // 1ns 的增量会被截断成与 modified 完全相同，使这条断言恒定失败。
                // 用毫秒级增量，才能在不同平台的时钟精度上稳定成立。
                modified: modified + Duration::from_millis(1),
                ..original.clone()
            }
        );
        let same_stem_elsewhere = SourceFingerprint {
            path: PathBuf::from("documents/b/report.docx"),
            ..original.clone()
        };
        assert_ne!(original, same_stem_elsewhere);
        assert_ne!(
            preview_cache_path(&original),
            preview_cache_path(&same_stem_elsewhere)
        );
    }

    #[test]
    fn fingerprint_changes_with_excel_page_options() {
        let modified = UNIX_EPOCH + Duration::from_secs(100);
        let base = SourceFingerprint {
            path: PathBuf::from("documents/report.xlsx"),
            size: 1024,
            modified,
            excel_options: ExcelPageOptions::default(),
        };
        let fit_cols = SourceFingerprint {
            excel_options: ExcelPageOptions::from_strings("fitAllColumns", "original"),
            ..base.clone()
        };
        let landscape = SourceFingerprint {
            excel_options: ExcelPageOptions::from_strings("original", "landscape"),
            ..base.clone()
        };
        assert_ne!(base, fit_cols);
        assert_ne!(base, landscape);
        assert_ne!(fit_cols, landscape);
        assert_ne!(preview_cache_path(&base), preview_cache_path(&fit_cols));
        assert_ne!(preview_cache_path(&base), preview_cache_path(&landscape));
    }

    #[test]
    fn encodes_standard_base64_vectors() {
        for (input, expected) in [
            (&b""[..], ""),
            (&b"f"[..], "Zg=="),
            (&b"fo"[..], "Zm8="),
            (&b"foo"[..], "Zm9v"),
            (&b"foobar"[..], "Zm9vYmFy"),
            (&[0_u8, 255, 16, 128][..], "AP8QgA=="),
        ] {
            assert_eq!(encode_base64(input), expected);
        }
    }

    #[test]
    fn serializes_command_results_with_camel_case_fields() {
        let prepared = serde_json::to_value(PreparedDocumentPreview {
            pdf_path: "preview.pdf".to_string(),
            page_count: 3,
        })
        .unwrap();
        assert_eq!(
            prepared,
            serde_json::json!({"pdfPath": "preview.pdf", "pageCount": 3})
        );

        let rendered = serde_json::to_value(RenderedPreviewPage {
            page_number: 1,
            width: 100,
            height: 200,
            png_base64: "AA==".to_string(),
        })
        .unwrap();
        assert_eq!(
            rendered,
            serde_json::json!({
                "pageNumber": 1,
                "width": 100,
                "height": 200,
                "pngBase64": "AA=="
            })
        );
    }

    #[test]
    fn preview_cache_path_is_deterministic_without_process_id_mixing() {
        let modified = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let fp = SourceFingerprint {
            path: PathBuf::from("C:\\docs\\quarterly.xlsx"),
            size: 4096,
            modified,
            excel_options: ExcelPageOptions::from_strings("fitAllColumns", "landscape"),
        };
        assert_eq!(preview_cache_path(&fp), preview_cache_path(&fp));
    }

    #[test]
    fn parses_png_ihdr_width_and_height() {
        let mut fake_png = Vec::new();
        fake_png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        fake_png.extend_from_slice(&13_u32.to_be_bytes());
        fake_png.extend_from_slice(b"IHDR");
        fake_png.extend_from_slice(&220_u32.to_be_bytes());
        fake_png.extend_from_slice(&311_u32.to_be_bytes());
        assert_eq!(read_png_ihdr_dimensions(&fake_png), Some((220, 311)));
        assert_eq!(read_png_ihdr_dimensions(b"not-a-png"), None);
    }
}
