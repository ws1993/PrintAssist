//! Layered PDF loading shared by page probing, preview and page-range extraction.
//!
//! Strict [`lopdf::Document::load`] rejects real-world files whose trailing
//! incremental-update section is empty, or whose tail carries stray bytes:
//! lopdf reports `Invalid file trailer` even though Windows.Data.Pdf (and Edge)
//! open the very same file. Two recovery layers handle that:
//!
//! 1. Re-read the bytes and retry from each `%%EOF` marker, newest first. This
//!    yields a usable [`Document`], so page-range extraction keeps working.
//! 2. If lopdf still cannot parse, ask WinRT `PdfDocument::PageCount`. That
//!    only produces a page count, so callers must treat page-range extraction
//!    as unsupported for those files instead of failing at print time.

use std::path::Path;

use lopdf::Document;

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
            return Ok(PdfLoadOutcome {
                document,
                recovered_at: None,
            })
        }
        Err(error) => error,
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

/// Page count for probing and preview. Falls back to WinRT when lopdf cannot
/// parse the file at all.
pub fn count_pdf_pages(path: &Path) -> Result<PdfPageCount, String> {
    match load_pdf_lenient(path) {
        Ok(outcome) => {
            let pages = u32::try_from(outcome.document.get_pages().len())
                .map_err(|_| "PDF 页数超出支持范围".to_string())?;
            if pages == 0 {
                return Err("PDF 不含任何页面".to_string());
            }
            Ok(PdfPageCount {
                pages,
                page_range_supported: true,
            })
        }
        Err(lenient_error) => page_count_fallback(path, lenient_error),
    }
}

/// Last resort for files lopdf cannot parse at all. WinRT only gives a page
/// count, never a document, so page-range extraction must stay disabled.
#[cfg(windows)]
fn page_count_fallback(path: &Path, lenient_error: String) -> Result<PdfPageCount, String> {
    if super::pdfium::is_available() {
        match super::pdfium::count_pages(path) {
            Ok(pages) if pages > 0 => {
                return Ok(PdfPageCount {
                    pages,
                    page_range_supported: false,
                });
            }
            Ok(_) => return Err("PDF 不含任何页面".to_string()),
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
fn page_count_fallback(_path: &Path, lenient_error: String) -> Result<PdfPageCount, String> {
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
        let count = count_pdf_pages(&path).expect("count via lenient load");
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
    #[test]
    fn missing_file_reports_clear_error() {
        let error = match load_pdf_lenient(Path::new("C:\\definitely\\missing.pdf")) {
            Ok(_) => panic!("missing file must fail"),
            Err(error) => error,
        };
        assert!(error.contains("文件不存在"), "unexpected error: {error}");
    }
}
