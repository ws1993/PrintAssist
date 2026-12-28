//! Layered PDF loading shared by page probing, preview and page-range extraction.
//!
//! Strict [`lopdf::Document::load`] rejects real-world files whose trailing
//! incremental-update section is empty, or whose tail carries stray bytes:
//! lopdf reports `Invalid file trailer` even though Windows.Data.Pdf (and Edge)
//! open the very same file. Two recovery layers handle that:
//!
//! 1. Re-read the bytes and retry from each `%%EOF` marker, newest first. This
//!    yields a usable [`Document`], so page-range extraction keeps working.
//! 2. If lopdf still resolves no pages (parse failure, or an encrypted PDF
//!    whose object streams it cannot decrypt), ask PDFium for the page count
//!    and fall back to WinRT `PdfDocument::PageCount` only if PDFium is
//!    unavailable.

use std::path::Path;

use lopdf::Document;

/// 可识别的 PDF 密码错误标记。前端按前缀判断是否需要弹出密码输入框，
/// 标记后的中文文案可直接展示给用户。
pub const PDF_PASSWORD_REQUIRED: &str = "PDF_PASSWORD_REQUIRED";
pub const PDF_PASSWORD_INVALID: &str = "PDF_PASSWORD_INVALID";

/// 判断错误信息是否属于「需要密码 / 密码错误」。
pub fn is_password_error(message: &str) -> bool {
    message.starts_with(PDF_PASSWORD_REQUIRED) || message.starts_with(PDF_PASSWORD_INVALID)
}

/// 去掉错误标记前缀，得到适合直接展示给用户的文案。
pub fn password_error_display_text(message: &str) -> String {
    for marker in [PDF_PASSWORD_REQUIRED, PDF_PASSWORD_INVALID] {
        if let Some(rest) = message.strip_prefix(marker) {
            return rest.trim_start_matches([':', '：', ' ']).to_string();
        }
    }
    message.to_string()
}

/// How many `%%EOF` markers we are willing to retry before giving up.
const MAX_EOF_CANDIDATES: usize = 16;

/// A successfully loaded PDF plus how it was obtained.
pub struct PdfLoadOutcome {
    pub document: Document,
    /// `Some(n)` means the load succeeded only after truncating the tail at
    /// byte `n` (just past a `%%EOF` marker).
    pub recovered_at: Option<usize>,
}

/// Page count plus whether page-range extraction can be performed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PdfPageCount {
    pub pages: u32,
    /// `false` when only WinRT could read the file: the page count is known,
    /// but no lopdf document exists, so custom page ranges cannot be honoured.
    pub page_range_supported: bool,
}

/// Load a PDF with recovery layers. The strict path runs first so normal files
/// pay no extra cost.
pub fn load_pdf_lenient(path: &Path) -> Result<PdfLoadOutcome, String> {
    if !path.exists() {
        return Err(format!("文件不存在：{}", path.display()));
    }

    let strict_error = match Document::load(path) {
        Ok(document) => {
            if !document.get_pages().is_empty() {
                return Ok(PdfLoadOutcome {
                    document,
                    recovered_at: None,
                });
            }
            // lopdf 不解密对象流：加密 PDF（如空用户密码 + 权限限制）容器解析成功，
            // 但页面对象留在加密对象流里解不出来，一页也拿不到。与严格载入失败
            // 同等对待，继续走 %%EOF 恢复与 PDFium / WinRT 兜底。
            "PDF 不含任何页面".to_string()
        }
        Err(error) => error.to_string(),
    };

    let bytes = std::fs::read(path).map_err(|error| format!("读取 PDF 失败：{error}"))?;
    for offset in eof_candidates(&bytes) {
        if let Ok(document) = Document::load_mem(&bytes[..offset]) {
            if !document.get_pages().is_empty() {
                return Ok(PdfLoadOutcome {
                    document,
                    recovered_at: Some(offset),
                });
            }
        }
    }

    Err(format!("读取 PDF 失败：{strict_error}"))
}

/// Byte offsets just past each `%%EOF` marker, newest first.
fn eof_candidates(bytes: &[u8]) -> Vec<usize> {
    const MARKER: &[u8] = b"%%EOF";
    let mut offsets = Vec::new();
    let mut index = 0;
    while index + MARKER.len() <= bytes.len() {
        if bytes[index..index + MARKER.len()] == *MARKER {
            offsets.push(index + MARKER.len());
            index += MARKER.len();
        } else {
            index += 1;
        }
    }
    offsets.reverse();
    offsets.truncate(MAX_EOF_CANDIDATES);
    offsets
}

/// Page count for probing and preview. Falls back to PDFium (then WinRT) when
/// lopdf cannot resolve any page from the file.
///
/// `password` is the PDF open password entered by the user (empty/None when
/// the file is not known to be protected). Password problems surface as the
/// `PDF_PASSWORD_REQUIRED` / `PDF_PASSWORD_INVALID` markers so the UI can prompt.
pub fn count_pdf_pages(path: &Path, password: Option<&str>) -> Result<PdfPageCount, String> {
    let password = password.filter(|value| !value.is_empty());
    match load_pdf_lenient(path) {
        Ok(outcome) => {
            let pages = u32::try_from(outcome.document.get_pages().len())
                .map_err(|_| "PDF 页数超出支持范围".to_string())?;
            if pages == 0 {
                return Err("PDF 不含任何页面".to_string());
            }
            // 加密 PDF 即使页面树能被 lopdf 读出，也要让 PDFium 校验密码：
            // 否则受密码保护的文件会先在探测阶段「成功」，到预览/打印才报错。
            #[cfg(windows)]
            if outcome.document.is_encrypted() && super::pdfium::is_available() {
                match super::pdfium::count_pages(path, password) {
                    Ok(verified) if verified > 0 => {
                        return Ok(PdfPageCount {
                            pages: verified,
                            page_range_supported: true,
                        });
                    }
                    Ok(_) => {}
                    Err(error) if is_password_error(&error) => return Err(error),
                    Err(_) => {}
                }
            }
            Ok(PdfPageCount {
                pages,
                page_range_supported: true,
            })
        }
        Err(lenient_error) => page_count_fallback(path, lenient_error, password),
    }
}

/// Last resort for files lopdf cannot resolve pages from: broken tails it could
/// not recover, or encrypted PDFs whose object streams it cannot decrypt.
/// PDFium can still open and render those files, so custom page ranges stay
/// available on that path (printing streams the selected PDFium pages
/// directly). WinRT only gives a page count, never a document, so page-range
/// extraction must stay disabled when only WinRT can read the file.
#[cfg(windows)]
fn page_count_fallback(
    path: &Path,
    lenient_error: String,
    password: Option<&str>,
) -> Result<PdfPageCount, String> {
    if super::pdfium::is_available() {
        match super::pdfium::count_pages(path, password) {
            Ok(pages) if pages > 0 => {
                return Ok(PdfPageCount {
                    pages,
                    page_range_supported: true,
                });
            }
            Ok(_) => return Err("PDF 不含任何页面".to_string()),
            // 需要密码 / 密码错误：直接抛给调用方，不能落进 WinRT 兜底被替换成别的错误。
            Err(error) if is_password_error(&error) => return Err(error),
            Err(_) => {}
        }
    }

    match winrt_page_count(path) {
        Ok(pages) if pages > 0 => Ok(PdfPageCount {
            pages,
            page_range_supported: false,
        }),
        Ok(_) => Err("PDF 不含任何页面".to_string()),
        // WinRT rejecting the file too is the common case; the lopdf error
        // names the parse problem, so prefer it.
        Err(_) => Err(lenient_error),
    }
}

#[cfg(not(windows))]
fn page_count_fallback(
    _path: &Path,
    lenient_error: String,
    _password: Option<&str>,
) -> Result<PdfPageCount, String> {
    Err(lenient_error)
}

#[cfg(windows)]
fn winrt_page_count(path: &Path) -> Result<u32, String> {
    use crate::documents::office_com::{absolute_path_text, ComApartment};
    use windows::core::HSTRING;
    use windows::Data::Pdf::PdfDocument;
    use windows::Storage::StorageFile;

    let _apartment = ComApartment::enter()?;
    let path_text = absolute_path_text(path)?;
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path_text))
        .map_err(|error| format!("打开 PDF 文件失败：{error}"))?
        .get()
        .map_err(|error| format!("等待打开 PDF 文件失败：{error}"))?;
    let document = PdfDocument::LoadFromFileAsync(&file)
        .map_err(|error| format!("加载 PDF 失败：{error}"))?
        .get()
        .map_err(|error| format!("等待加载 PDF 失败：{error}"))?;
    document
        .PageCount()
        .map_err(|error| format!("读取 PDF 页数失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Object, Stream};
    use std::fs;
    use std::path::PathBuf;

    const FIXTURE_PAGES: u32 = 5;

    fn fixture(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("printassist-pdf-load-{}", std::process::id()));
        fs::create_dir_all(&dir).expect("create fixture dir");
        dir.join(name)
    }

    /// Valid PDF with a single classic xref table.
    fn write_minimal_pdf(path: &Path, page_count: u32) {
        let mut document = Document::with_version("1.7");
        let pages_id = document.new_object_id();
        let font_id = document.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let resources_id = document.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => font_id,
            },
        });

        let mut kids = Vec::new();
        for page_index in 1..=page_count {
            let content = format!("BT /F1 24 Tf 72 720 Td (Page {page_index}) Tj ET");
            let content_id = document.add_object(Stream::new(dictionary! {}, content.into_bytes()));
            let page_id = document.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                "Contents" => content_id,
                "Resources" => resources_id,
            });
            kids.push(page_id.into());
        }

        document.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Count" => kids.len() as i64,
                "Kids" => kids,
            }),
        );

        let catalog_id = document.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        document.trailer.set("Root", catalog_id);
        document.save(path).expect("save fixture pdf");
    }

    /// Every fixture gets its own base document so the test thread pool cannot
    /// race on a shared file.
    fn base_bytes(dest: &Path) -> Vec<u8> {
        let stem = dest
            .file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "fixture".to_string());
        let base = fixture(&format!("base-{stem}.pdf"));
        write_minimal_pdf(&base, FIXTURE_PAGES);
        fs::read(&base).expect("read base pdf")
    }

    /// Valid body plus a trailing empty xref section whose `startxref` points
    /// at it, leaving more than one `%%EOF` in the file.
    fn trailing_empty_xref(dest: &Path) -> PathBuf {
        let mut bytes = base_bytes(dest);
        let xref_offset = bytes.len();
        let tail =
            format!("\nxref\n0 0\ntrailer\n<< /Size 0 >>\nstartxref\n{xref_offset}\n%%EOF\n");
        bytes.extend_from_slice(tail.as_bytes());
        fs::write(dest, &bytes).expect("write fixture");
        dest.to_path_buf()
    }

    /// Valid body plus an empty incremental-update xref that carries `/Prev`.
    fn empty_update_with_prev(dest: &Path) -> PathBuf {
        let mut bytes = base_bytes(dest);
        let previous_xref = find_last(&bytes, b"xref\n").unwrap_or(9);
        let xref_offset = bytes.len();
        let tail = format!(
            "\nxref\n0 0\ntrailer\n<< /Size 0 /Prev {previous_xref} >>\nstartxref\n{xref_offset}\n%%EOF\n"
        );
        bytes.extend_from_slice(tail.as_bytes());
        fs::write(dest, &bytes).expect("write fixture");
        dest.to_path_buf()
    }

    /// Valid body followed by junk that is not a cross-reference table.
    fn junk_tail(dest: &Path) -> PathBuf {
        let mut bytes = base_bytes(dest);
        bytes.extend_from_slice(b"\n0000000000 65535 f \ntrailer\n<< /Size 1 >>\n%%EOF\n");
        fs::write(dest, &bytes).expect("write fixture");
        dest.to_path_buf()
    }

    fn find_last(haystack: &[u8], needle: &[u8]) -> Option<usize> {
        if needle.is_empty() || haystack.len() < needle.len() {
            return None;
        }
        (0..=haystack.len() - needle.len())
            .rev()
            .find(|&index| haystack[index..index + needle.len()] == *needle)
    }

    #[test]
    fn strict_load_fails_on_trailing_empty_xref() {
        let path = trailing_empty_xref(&fixture("trailing-empty-strict.pdf"));
        let error = Document::load(&path).expect_err("strict load must reject this shape");
        assert!(
            error.to_string().to_lowercase().contains("trailer"),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn lenient_load_recovers_trailing_empty_xref() {
        let path = trailing_empty_xref(&fixture("trailing-empty-lenient.pdf"));
        let outcome = load_pdf_lenient(&path).expect("lenient load recovers");
        assert!(outcome.recovered_at.is_some());
        assert_eq!(outcome.document.get_pages().len(), FIXTURE_PAGES as usize);
    }

    #[test]
    fn lenient_load_recovers_empty_update_with_prev() {
        let path = empty_update_with_prev(&fixture("empty-update.pdf"));
        let outcome = load_pdf_lenient(&path).expect("lenient load recovers");
        assert!(outcome.recovered_at.is_some());
        assert_eq!(outcome.document.get_pages().len(), FIXTURE_PAGES as usize);
    }

    #[test]
    fn lenient_load_recovers_junk_tail() {
        let path = junk_tail(&fixture("junk-tail.pdf"));
        let outcome = load_pdf_lenient(&path).expect("lenient load recovers");
        assert!(outcome.recovered_at.is_some());
        assert_eq!(outcome.document.get_pages().len(), FIXTURE_PAGES as usize);
    }

    #[test]
    fn lenient_load_keeps_strict_path_for_valid_pdf() {
        let path = fixture("strict-path.pdf");
        write_minimal_pdf(&path, 3);
        let outcome = load_pdf_lenient(&path).expect("strict load succeeds");
        assert!(outcome.recovered_at.is_none());
        assert_eq!(outcome.document.get_pages().len(), 3);
    }

    #[test]
    fn count_pdf_pages_reports_recovered_files_as_range_supported() {
        let path = trailing_empty_xref(&fixture("count-recovered.pdf"));
        let count = count_pdf_pages(&path, None).expect("count via lenient load");
        assert_eq!(count.pages, FIXTURE_PAGES);
        assert!(count.page_range_supported);
    }

    #[test]
    fn extract_pages_works_after_lenient_recovery() {
        let path = trailing_empty_xref(&fixture("extract-recovered.pdf"));
        let extracted = crate::documents::pdf_pages::extract_pages_to_temp_pdf(&path, "1,3")
            .expect("extract pages from a recovered document");
        let document = Document::load(&extracted).expect("load extracted");
        assert_eq!(document.get_pages().len(), 2);
        let _ = fs::remove_file(extracted);
    }

    /// 空用户密码、带权限限制（AES-256 + 对象流）的加密 PDF：PDFium 能正常打开渲染。
    fn encrypted_fixture(name: &str) -> PathBuf {
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("encrypted-empty-password.pdf");
        let dest = fixture(name);
        fs::copy(&source, &dest).expect("copy encrypted fixture");
        dest
    }

    #[test]
    fn lopdf_parses_encrypted_fixture_without_pages() {
        // 固化根因：lopdf 不解密对象流，容器解析返回 Ok 但一页也解析不出来。
        let path = encrypted_fixture("encrypted-lopdf-zero.pdf");
        let document = Document::load(&path).expect("lopdf accepts the encrypted container");
        assert!(document.get_pages().is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn count_pdf_pages_reads_permission_restricted_encrypted_pdf() {
        let path = encrypted_fixture("encrypted-count.pdf");
        let count = count_pdf_pages(&path, None).expect("count encrypted pdf via pdfium fallback");
        assert_eq!(count.pages, 5);
        assert!(count.page_range_supported);
    }

    #[cfg(windows)]
    #[test]
    fn preview_renders_permission_restricted_encrypted_pdf() {
        let path = encrypted_fixture("encrypted-preview.pdf");
        let (width, height, png) =
            crate::documents::pdfium::render_preview_page_png(&path, 1, 240, None)
                .expect("render preview of encrypted pdf");
        assert!(width > 0 && height > 0);
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    }

    /// 带打开密码的加密 PDF（用户密码 `123456`，AES-256 + 对象流，3 页）。
    fn user_password_fixture(name: &str) -> PathBuf {
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("user-password.pdf");
        let dest = fixture(name);
        fs::copy(&source, &dest).expect("copy password fixture");
        dest
    }

    #[cfg(windows)]
    #[test]
    fn count_pdf_pages_requires_password_for_protected_pdf() {
        let path = user_password_fixture("user-password-required.pdf");
        let error = count_pdf_pages(&path, None).expect_err("must not count without password");
        assert!(
            error.starts_with(PDF_PASSWORD_REQUIRED),
            "unexpected error: {error}"
        );
        assert!(is_password_error(&error));
    }

    #[cfg(windows)]
    #[test]
    fn count_pdf_pages_reports_invalid_password_for_wrong_password() {
        let path = user_password_fixture("user-password-invalid.pdf");
        let error =
            count_pdf_pages(&path, Some("wrong-password")).expect_err("wrong password must fail");
        assert!(
            error.starts_with(PDF_PASSWORD_INVALID),
            "unexpected error: {error}"
        );
        assert_eq!(
            password_error_display_text(&error),
            "PDF 打开密码不正确，请重新输入"
        );
    }

    #[cfg(windows)]
    #[test]
    fn count_pdf_pages_reads_protected_pdf_with_correct_password() {
        let path = user_password_fixture("user-password-ok.pdf");
        let count = count_pdf_pages(&path, Some("123456")).expect("count with password");
        assert_eq!(count.pages, 3);
        assert!(count.page_range_supported);
    }

    #[cfg(windows)]
    #[test]
    fn preview_renders_protected_pdf_only_with_password() {
        let path = user_password_fixture("user-password-preview.pdf");
        let error = crate::documents::pdfium::render_preview_page_png(&path, 1, 240, None)
            .expect_err("no password must fail");
        assert!(is_password_error(&error), "unexpected error: {error}");

        let (width, height, png) =
            crate::documents::pdfium::render_preview_page_png(&path, 1, 240, Some("123456"))
                .expect("render preview with password");
        assert!(width > 0 && height > 0);
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    }

    #[test]
    fn missing_file_reports_clear_error() {
        let error = match load_pdf_lenient(Path::new("C:\\definitely\\missing.pdf")) {
            Ok(_) => panic!("missing file must fail"),
            Err(error) => error,
        };
        assert!(error.contains("文件不存在"), "unexpected error: {error}");
    }
}
