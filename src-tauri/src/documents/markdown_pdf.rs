//! Markdown 分页 PDF 导出。
//!
//! 排版结果来自 [`super::markdown::render_document_html`]，这里只负责把它变成
//! 可分页的 PDF：用一个隐藏窗口承载同一份 HTML，再由 WebView2 的 `PrintToPdf`
//! 输出。隐藏窗口只在导出期间存在，用完立即销毁。
//!
//! 为什么必须是同一个 PDF：页面预览按页渲染这个 PDF，打印也打印这个 PDF，
//! 因此预览到的分页就是打印出来的分页。

use std::path::PathBuf;

// `Path` 只出现在下面被 cfg 关掉的桩函数签名里：真实应用构建（windows 且非
// test）走 `windows_export` 实现，用不到它，因此按 cfg 条件导入，避免未使用告警。
#[cfg(any(test, not(windows)))]
use std::path::Path;

/// 转换器版本。排版模板或导出策略变了就要改这里，让旧缓存整体失效。
pub const CONVERTER_VERSION: &str = "markdown-pdf-v1";
/// 纯文本分页导出的转换器版本；与 Markdown 各自独立失效。
pub const TEXT_CONVERTER_VERSION: &str = "text-pdf-v1";

/// 导出结果：PDF 路径 + 真实页数。
pub struct MarkdownPdf {
    pub pdf_path: PathBuf,
    pub page_count: u32,
}

// 这个模块直接链接 WebView2 的 `WebView2Loader`，只有真实运行的应用进程才具备
// 匹配的运行时；测试进程不该被迫加载它，因此测试构建改用下面的桩实现。
#[cfg(all(windows, not(test)))]
pub use windows_export::{prepare_markdown_pdf, prepare_plain_text_pdf};

#[cfg(all(windows, test))]
pub fn prepare_markdown_pdf(
    _app: &tauri::AppHandle,
    _source_path: &Path,
    _cache_root: &Path,
) -> Result<MarkdownPdf, String> {
    Err("Markdown 分页导出需要真实应用运行时，单元测试环境不提供".to_string())
}

#[cfg(all(windows, test))]
pub fn prepare_plain_text_pdf(
    _app: &tauri::AppHandle,
    _source_path: &Path,
    _cache_root: &Path,
) -> Result<MarkdownPdf, String> {
    Err("文本分页导出需要真实应用运行时，单元测试环境不提供".to_string())
}

#[cfg(not(windows))]
pub fn prepare_markdown_pdf(
    _app: &tauri::AppHandle,
    _source_path: &Path,
    _cache_root: &Path,
) -> Result<MarkdownPdf, String> {
    Err("当前平台不支持 Markdown 分页导出".to_string())
}

#[cfg(not(windows))]
pub fn prepare_plain_text_pdf(
    _app: &tauri::AppHandle,
    _source_path: &Path,
    _cache_root: &Path,
) -> Result<MarkdownPdf, String> {
    Err("当前平台不支持文本分页导出".to_string())
}

#[cfg(all(windows, not(test)))]
mod windows_export {
    use std::path::{Path, PathBuf};
    use std::sync::mpsc;
    use std::time::Duration;

    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_2, ICoreWebView2_7,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{Interface, HSTRING, PCWSTR};

    use super::{MarkdownPdf, CONVERTER_VERSION, TEXT_CONVERTER_VERSION};
    use crate::documents::markdown::{render_document_html, render_plain_text_html};

    /// 页面加载与打印导出的等待上限：给慢机器留余量，但绝不无限等。
    const LOAD_TIMEOUT: Duration = Duration::from_secs(30);
    const PRINT_TIMEOUT: Duration = Duration::from_secs(60);

    /// 不同文档来源的排版与缓存参数；颜色设置最终由同一条 PDF 打印链路施加。
    #[derive(Clone, Copy)]
    struct SourceSpec {
        label: &'static str,
        default_title: &'static str,
        cache_prefix: &'static str,
        temp_prefix: &'static str,
        converter_version: &'static str,
        render_html: fn(&str, &str) -> String,
    }

    const MARKDOWN_SPEC: SourceSpec = SourceSpec {
        label: "Markdown",
        default_title: "Markdown 文档",
        cache_prefix: "md",
        temp_prefix: "printassist-md",
        converter_version: CONVERTER_VERSION,
        render_html: render_document_html,
    };

    const PLAIN_TEXT_SPEC: SourceSpec = SourceSpec {
        label: "文本",
        default_title: "文本文件",
        cache_prefix: "txt",
        temp_prefix: "printassist-txt",
        converter_version: TEXT_CONVERTER_VERSION,
        render_html: render_plain_text_html,
    };

    /// 把一份 Markdown 排成分页 PDF，命中缓存则直接复用。
    pub fn prepare_markdown_pdf(
        app: &tauri::AppHandle,
        source_path: &Path,
        cache_root: &Path,
    ) -> Result<MarkdownPdf, String> {
        prepare_source_pdf(app, source_path, cache_root, MARKDOWN_SPEC)
    }

    /// 把一份纯文本排成分页 PDF，命中缓存则直接复用。
    pub fn prepare_plain_text_pdf(
        app: &tauri::AppHandle,
        source_path: &Path,
        cache_root: &Path,
    ) -> Result<MarkdownPdf, String> {
        prepare_source_pdf(app, source_path, cache_root, PLAIN_TEXT_SPEC)
    }

    fn prepare_source_pdf(
        app: &tauri::AppHandle,
        source_path: &Path,
        cache_root: &Path,
        spec: SourceSpec,
    ) -> Result<MarkdownPdf, String> {
        if !source_path.is_file() {
            return Err(format!("文件不存在：{}", source_path.display()));
        }

        let cache_path = source_cache_path(source_path, cache_root, spec)?;
        if cache_path.is_file() {
            if let Ok(page_count) = crate::documents::pdf_load::count_pdf_pages(&cache_path, None) {
                if page_count.pages > 0 {
                    return Ok(MarkdownPdf {
                        pdf_path: cache_path,
                        page_count: page_count.pages,
                    });
                }
            }
            // 缓存坏了就当没有，下面重新生成。
            let _ = std::fs::remove_file(&cache_path);
        }

        let source = std::fs::read_to_string(source_path)
            .map_err(|error| format!("无法读取{}源文件：{error}", spec.label))?;
        let title = source_path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or(spec.default_title);
        let html = (spec.render_html)(&source, title);

        let html_path = temporary_html_path(source_path, spec.temp_prefix);
        std::fs::write(&html_path, html.as_bytes())
            .map_err(|error| format!("无法写入{}临时页面：{error}", spec.label))?;

        let export_result = export_html_to_pdf(app, &html_path, &cache_path, spec.label);
        let _ = std::fs::remove_file(&html_path);
        export_result?;

        let page_count = crate::documents::pdf_load::count_pdf_pages(&cache_path, None)
            .map_err(|error| format!("{}分页 PDF 无效：{error}", spec.label))?
            .pages;
        if page_count == 0 {
            let _ = std::fs::remove_file(&cache_path);
            return Err(format!("{}分页结果不包含任何页面", spec.label));
        }

        Ok(MarkdownPdf {
            pdf_path: cache_path,
            page_count,
        })
    }

    /// 缓存文件名：来源类型 + 源文件指纹 + 转换器版本，版本升级后自动作废旧产物。
    fn source_cache_path(
        source_path: &Path,
        cache_root: &Path,
        spec: SourceSpec,
    ) -> Result<PathBuf, String> {
        let canonical = source_path
            .canonicalize()
            .map_err(|error| format!("无法解析{}源文件路径：{error}", spec.label))?;
        let metadata = std::fs::metadata(&canonical)
            .map_err(|error| format!("无法读取{}源文件信息：{error}", spec.label))?;
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| (duration.as_secs(), duration.subsec_nanos()))
            .unwrap_or((0, 0));

        let path_text = canonical.to_string_lossy().to_lowercase();
        let size_bytes = metadata.len().to_le_bytes();
        let secs_bytes = modified.0.to_le_bytes();
        let nanos_bytes = modified.1.to_le_bytes();
        let digest = digest_128(&[
            path_text.as_bytes(),
            &size_bytes,
            &secs_bytes,
            &nanos_bytes,
            spec.converter_version.as_bytes(),
        ]);
        Ok(cache_root.join(format!("{}{digest:016x}.pdf", spec.cache_prefix)))
    }

    /// 与 `preview.rs` 同源的轻量双 64 位摘要，只用于稳定文件命名。
    fn digest_128(chunks: &[&[u8]]) -> u64 {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for chunk in chunks {
            for &byte in *chunk {
                hash ^= u64::from(byte);
                hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
            }
            hash ^= 0xff;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        hash
    }

    fn temporary_html_path(source_path: &Path, prefix: &str) -> PathBuf {
        static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let stem: String = source_path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("document")
            .chars()
            .filter(|character| character.is_ascii_alphanumeric())
            .take(24)
            .collect();
        let suffix = if stem.is_empty() {
            String::new()
        } else {
            format!("-{stem}")
        };
        std::env::temp_dir().join(format!(
            "{prefix}-{}-{sequence}{suffix}.html",
            std::process::id()
        ))
    }

    /// 在隐藏窗口里加载 HTML，然后让 WebView2 把它打成 PDF。
    fn export_html_to_pdf(
        app: &tauri::AppHandle,
        html_path: &Path,
        output_pdf: &Path,
        source_label: &str,
    ) -> Result<(), String> {
        let url = tauri::Url::from_file_path(html_path)
            .map_err(|_| format!("无法为{source_label}临时页面构造本地地址"))?;

        let window_label = format!(
            "md-render-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        );

        let (loaded_tx, loaded_rx) = mpsc::channel::<()>();
        let window = WebviewWindowBuilder::new(app, &window_label, WebviewUrl::External(url))
            .title(format!("{source_label}分页"))
            .visible(false)
            .skip_taskbar(true)
            .focused(false)
            .on_page_load(move |_window, payload| {
                if payload.event() == tauri::webview::PageLoadEvent::Finished {
                    let _ = loaded_tx.send(());
                }
            })
            .build()
            .map_err(|error| format!("无法创建{source_label}排版窗口：{error}"))?;

        let load_outcome = loaded_rx.recv_timeout(LOAD_TIMEOUT);
        if load_outcome.is_err() {
            close_window(&window);
            return Err(format!(
                "{source_label}排版页加载超时（{} 秒）",
                LOAD_TIMEOUT.as_secs()
            ));
        }

        let output_text = output_pdf.to_string_lossy().to_string();
        let (print_tx, print_rx) = mpsc::channel::<Result<(), String>>();
        let print_tx_ready = print_tx.clone();
        window
            .with_webview(move |webview| {
                let controller = webview.controller();
                let core = match unsafe { controller.CoreWebView2() } {
                    Ok(core) => core,
                    Err(error) => {
                        let _ =
                            print_tx_ready.send(Err(format!("无法取得 WebView2 内核：{error}")));
                        return;
                    }
                };
                let core2: ICoreWebView2_2 = match core.cast() {
                    Ok(core2) => core2,
                    Err(error) => {
                        let _ = print_tx_ready
                            .send(Err(format!("需要的 WebView2 接口不可用：{error}")));
                        return;
                    }
                };
                let environment = match unsafe { core2.Environment() } {
                    Ok(environment) => environment,
                    Err(error) => {
                        let _ =
                            print_tx_ready.send(Err(format!("无法取得 WebView2 环境：{error}")));
                        return;
                    }
                };
                let print_capable: ICoreWebView2_7 = match core.cast() {
                    Ok(print_capable) => print_capable,
                    Err(error) => {
                        let _ = print_tx_ready
                            .send(Err(format!("当前 WebView2 运行时不支持导出 PDF：{error}")));
                        return;
                    }
                };
                let settings_capable: ICoreWebView2Environment6 = match environment.cast() {
                    Ok(settings_capable) => settings_capable,
                    Err(error) => {
                        let _ = print_tx_ready
                            .send(Err(format!("当前 WebView2 运行时不支持打印设置：{error}")));
                        return;
                    }
                };
                let settings = match unsafe { settings_capable.CreatePrintSettings() } {
                    Ok(settings) => settings,
                    Err(error) => {
                        let _ = print_tx_ready
                            .send(Err(format!("无法创建 WebView2 打印设置：{error}")));
                        return;
                    }
                };

                let handler = PrintToPdfCompletedHandler::create(Box::new(
                    move |result: windows::core::Result<()>, succeeded: bool| {
                        let outcome = if result.is_err() {
                            Err("WebView2 导出 PDF 调用失败".to_string())
                        } else if !succeeded {
                            Err("WebView2 未能完成 PDF 导出".to_string())
                        } else {
                            Ok(())
                        };
                        let _ = print_tx.send(outcome);
                        Ok(())
                    },
                ));

                let wide_output = HSTRING::from(output_text.as_str());
                if let Err(error) = unsafe {
                    print_capable.PrintToPdf(PCWSTR(wide_output.as_ptr()), &settings, &handler)
                } {
                    let _ =
                        print_tx_ready.send(Err(format!("启动 WebView2 PDF 导出失败：{error}")));
                }
            })
            .map_err(|error| {
                close_window(&window);
                format!("无法在{source_label}排版窗口上执行导出：{error}")
            })?;

        let print_outcome = print_rx.recv_timeout(PRINT_TIMEOUT);
        close_window(&window);

        match print_outcome {
            Ok(result) => result?,
            Err(_) => {
                return Err(format!(
                    "{source_label} PDF 导出超时（{} 秒）",
                    PRINT_TIMEOUT.as_secs()
                ))
            }
        }

        let size = std::fs::metadata(output_pdf)
            .map_err(|error| format!("{source_label}导出的 PDF 不存在：{error}"))?
            .len();
        if size < 1024 {
            let _ = std::fs::remove_file(output_pdf);
            return Err(format!("{source_label}导出的 PDF 内容不完整"));
        }
        Ok(())
    }

    fn close_window(window: &tauri::WebviewWindow) {
        let _ = window.destroy();
    }
}
