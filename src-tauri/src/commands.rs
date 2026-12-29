use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter};
use tauri_plugin_dialog::DialogExt;

use std::sync::{Arc, Mutex, OnceLock};

use crate::contracts::{
    PrintBatchProgressEvent, PrintBatchRequest, PrintBatchResult, PrintQueueItemPayload,
    ProxyConfig, SystemPrinter, UpdateCheckResult,
};
use crate::ingress::{collect_path_argument, is_supported_file};
use crate::printers;
use crate::printing::batch::{drive_batch, BatchControl, BatchEvent, DEFAULT_ITEM_TIMEOUT};
use crate::printing::job_runner::print_single_item_with_printer;

const GITHUB_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/ws1993/PrintAssist/releases/latest";
const GITHUB_RELEASES_PAGE: &str = "https://github.com/ws1993/PrintAssist/releases/latest";

/// 「关于」页允许在系统浏览器打开的外部链接前缀。
///
/// 前端传入的 URL 必须逐个命中前缀，且前缀之后只能是结尾、`/`、`?` 或 `#`；
/// 不要放宽成任意 URL，否则 `open::that` 会变成可打开任意本地路径或协议的入口。
const ALLOWED_EXTERNAL_URL_PREFIXES: &[&str] = &[
    "https://github.com/ws1993/PrintAssist",
    "https://polyformproject.org/licenses/noncommercial/1.0.0/",
];

/// 本次会话内被用户明确授权访问的文件路径集合。
///
/// 所有进入队列的路径都必须先经 [`authorize_paths`] 登记：用户手动选择、
/// 文件夹展开、拖放展开、以及启动参数/文件关联打开。文档探测与预览只对
/// 集合内的路径开放，避免 WebView 内的任何脚本借探测接口枚举本地文件。
fn authorized_paths() -> &'static Mutex<HashSet<String>> {
    static PATHS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    PATHS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 把路径规范化成可稳定比较的键。
///
/// Windows 的 `canonicalize` 会加上 `\\?\` 前缀并展开符号链接/短名，
/// 因此登记与校验必须走同一套规范化，否则合法路径会被误拒。
/// 规范化失败（文件尚未落盘等）时退回"绝对化 + 小写"的弱规范化。
fn normalize_path_key(path: &str) -> String {
    let candidate = Path::new(path);
    if let Ok(canonical) = candidate.canonicalize() {
        let text = canonical.to_string_lossy().to_string();
        // 统一剥掉 verbatim 前缀，避免同一文件出现两种键。
        let stripped = text
            .strip_prefix(r"\\?\")
            .map(|rest| rest.to_string())
            .unwrap_or(text);
        return stripped.to_lowercase();
    }
    candidate
        .to_string_lossy()
        .replace('/', r"\")
        .to_lowercase()
}

/// 登记一批"用户已授权访问"的路径，返回登记后的路径列表。
pub fn authorize_paths(paths: &[String]) {
    let Ok(mut guard) = authorized_paths().lock() else {
        return;
    };
    for path in paths {
        guard.insert(normalize_path_key(path));
    }
}

/// 判断路径是否属于本次会话已授权集合。
fn is_path_authorized(path: &str) -> bool {
    let Ok(guard) = authorized_paths().lock() else {
        // 锁中毒时不静默放行，交由上层报错。
        return false;
    };
    guard.contains(&normalize_path_key(path))
}

/// Launch the downloaded NSIS installer so it survives app exit.
///
/// On Windows the installer must:
/// 1. start after PrintAssist.exe unlocks (wait for this process to exit),
/// 2. run outside the Tauri/WebView2 process tree so `app.exit` does not kill it.
fn launch_nsis_installer(installer_path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        if !installer_path.is_file() {
            return Err(format!("安装包不存在：{}", installer_path.display()));
        }

        let file_size = std::fs::metadata(installer_path)
            .map_err(|error| format!("读取安装包失败：{error}"))?
            .len();
        if file_size < 1024 {
            return Err("安装包文件过小，下载可能不完整".to_string());
        }

        // Normalize to a normal Win32 path (strip \\?\ prefix from canonicalize).
        let absolute_installer = installer_path
            .canonicalize()
            .unwrap_or_else(|_| installer_path.to_path_buf());
        let installer = absolute_installer
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .replace('\'', "''")
            .replace('"', "")
            .to_string();

        let helper_dir = std::env::temp_dir().join("PrintAssist_Update");
        std::fs::create_dir_all(&helper_dir)
            .map_err(|error| format!("创建更新目录失败：{error}"))?;

        // Helper waits until THIS process exits (file unlock), then starts NSIS.
        // Launched via ShellExecute so it is owned by the shell, not Tauri's job object.
        // Installer runs with UI (not /S) so failures are visible instead of "nothing happens".
        let app_process_id = std::process::id();
        let helper_script_path = helper_dir.join("launch_installer.ps1");
        let log_path = helper_dir
            .join("install.log")
            .to_string_lossy()
            .replace('\'', "''")
            .to_string();
        let script_content = format!(
            "$ErrorActionPreference = 'Continue'\r\n\
             $log = '{log_path}'\r\n\
             function Write-UpdateLog([string]$message) {{\r\n\
               $line = (Get-Date -Format o) + ' ' + $message\r\n\
               Add-Content -LiteralPath $log -Value $line -Encoding UTF8\r\n\
             }}\r\n\
             Write-UpdateLog 'helper started; waiting for pid {app_process_id}'\r\n\
             $deadline = (Get-Date).AddSeconds(90)\r\n\
             while ((Get-Date) -lt $deadline) {{\r\n\
               if (-not (Get-Process -Id {app_process_id} -ErrorAction SilentlyContinue)) {{ break }}\r\n\
               Start-Sleep -Milliseconds 250\r\n\
             }}\r\n\
             if (Get-Process -Id {app_process_id} -ErrorAction SilentlyContinue) {{\r\n\
               Write-UpdateLog 'timeout waiting for app exit; launching installer anyway'\r\n\
             }} else {{\r\n\
               Write-UpdateLog 'app exited'\r\n\
             }}\r\n\
             Start-Sleep -Milliseconds 800\r\n\
             $installer = '{installer}'\r\n\
             if (-not (Test-Path -LiteralPath $installer)) {{\r\n\
               Write-UpdateLog \"installer missing: $installer\"\r\n\
               exit 2\r\n\
             }}\r\n\
             Write-UpdateLog \"starting installer: $installer\"\r\n\
             try {{\r\n\
               $process = Start-Process -FilePath $installer -ArgumentList '/UPDATE' -PassThru\r\n\
               Write-UpdateLog (\"installer pid=\" + $process.Id)\r\n\
             }} catch {{\r\n\
               Write-UpdateLog (\"Start-Process failed: \" + $_.Exception.Message)\r\n\
               exit 3\r\n\
             }}\r\n"
        );
        std::fs::write(&helper_script_path, script_content)
            .map_err(|error| format!("写入安装启动脚本失败：{error}"))?;

        let script_path = helper_script_path
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .replace('"', "")
            .to_string();

        shell_execute_open(
            "powershell.exe",
            &format!(
                "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{script_path}\""
            ),
        )?;

        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = installer_path;
        Err("当前平台不支持应用内安装".to_string())
    }
}

/// Start a process through the Windows shell so it is not tied to Tauri's process tree.
#[cfg(windows)]
fn shell_execute_open(file: &str, parameters: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    fn to_wide(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let operation = to_wide("open");
    let file_wide = to_wide(file);
    let parameters_wide = to_wide(parameters);

    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(operation.as_ptr()),
            PCWSTR(file_wide.as_ptr()),
            PCWSTR(parameters_wide.as_ptr()),
            PCWSTR::null(),
            SW_HIDE,
        )
    };

    // ShellExecute returns > 32 on success.
    if result.0 as usize <= 32 {
        return Err(format!(
            "启动安装助手失败，ShellExecute 返回码 {}",
            result.0 as usize
        ));
    }

    Ok(())
}

#[tauri::command]
pub async fn list_system_printers() -> Result<Vec<SystemPrinter>, String> {
    let result = tauri::async_runtime::spawn_blocking(printers::list_system_printers_sync)
        .await
        .map_err(|error| format!("打印机列表读取失败：{error}"))?;
    if let Err(error) = &result {
        crate::logging::error("printer", &format!("读取系统打印机列表失败：{error}"));
    }
    result
}

#[tauri::command]
pub async fn pick_files(app: AppHandle) -> Result<Vec<String>, String> {
    let files = app
        .dialog()
        .file()
        .add_filter(
            "可打印文件",
            &[
                "pdf", // images
                "png", "jpg", "jpeg", "jpe", "jfif", "bmp", "dib", "tif", "tiff", "gif", "webp",
                "ico", "heic", "heif", "avif", "emf", "wmf", // text / office
                "txt", "log", "md", "doc", "docx", "xls", "xlsx", "et", "ppt", "pptx",
            ],
        )
        .blocking_pick_files();

    let picked: Vec<String> = files
        .unwrap_or_default()
        .into_iter()
        .filter_map(|file_path| file_path.into_path().ok())
        .map(|path| path.to_string_lossy().to_string())
        .collect();
    // 用户在系统对话框里明确选中的文件，即本会话的授权范围。
    authorize_paths(&picked);
    Ok(picked)
}

#[tauri::command]
pub async fn pick_folder_files(app: AppHandle) -> Result<Vec<String>, String> {
    let folder = app.dialog().file().blocking_pick_folder();
    let Some(folder_path) = folder.and_then(|path| path.into_path().ok()) else {
        return Ok(Vec::new());
    };

    tauri::async_runtime::spawn_blocking(move || {
        let mut paths = Vec::new();
        collect_path_argument(&folder_path.to_string_lossy(), &mut paths);
        authorize_paths(&paths);
        paths
    })
    .await
    .map_err(|error| format!("文件夹文件扫描失败：{error}"))
}

/// Expand dropped file/folder paths into supported printable file paths.
#[tauri::command]
pub async fn expand_file_paths(paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut expanded = Vec::new();
        for path in paths {
            collect_path_argument(&path, &mut expanded);
        }
        // 拖放/文件夹展开所得路径同样是"用户已选择"，在此登记授权。
        authorize_paths(&expanded);
        expanded
    })
    .await
    .map_err(|error| format!("展开文件路径失败：{error}"))
}

#[tauri::command]
pub async fn run_print_batch(
    app: AppHandle,
    request: PrintBatchRequest,
) -> Result<PrintBatchResult, String> {
    run_print_batch_core(app, request).await
}

/// 打印批次核心入口：Tauri 命令与内置 MCP 服务共用，保证两条入口的执行语义一致。
pub async fn run_print_batch_core(
    app: AppHandle,
    request: PrintBatchRequest,
) -> Result<PrintBatchResult, String> {
    let control = Arc::new(BatchControl::new());
    {
        let mut slot = active_batch_slot()
            .lock()
            .map_err(|_| "打印控制状态不可用".to_string())?;
        if slot.is_some() {
            return Err("已有打印批次在执行，请先停止当前批次".to_string());
        }
        *slot = Some(Arc::clone(&control));
    }
    // 无论正常返回还是线程 panic，都要释放批次占用。
    let _active_batch = ActiveBatchGuard;

    let item_count = request.items.len();
    let printer_name = request
        .items
        .first()
        .map(|item| item.settings.printer_name.clone())
        .unwrap_or_default();
    crate::logging::info(
        "print",
        &format!("打印批次开始：{item_count} 个文件，打印机：{printer_name}"),
    );

    let result = tauri::async_runtime::spawn_blocking(move || {
        // 同一批次内对相同目标打印机只查询一次驱动能力，避免在多文件连打时重复触发 Win32 RPC。
        let printer_cache: Arc<Mutex<HashMap<String, SystemPrinter>>> =
            Arc::new(Mutex::new(HashMap::new()));
        // Markdown 需要应用上下文来创建隐藏排版窗口，因此执行器持有一份句柄副本。
        let render_handle = app.clone();
        let batch_result = drive_batch(
            request.items,
            control,
            DEFAULT_ITEM_TIMEOUT,
            move |item| execute_print_item(&render_handle, item, &printer_cache),
            move |event| {
                let _ = app.emit("print-batch-progress", progress_event(event));
            },
        );
        // 单文件失败在 execute_print_item 内记录，这里记录批次汇总。
        crate::logging::info(
            "print",
            &format!(
                "打印批次结束：成功 {}，失败 {}，跳过 {}（共 {item_count} 个文件）",
                batch_result.succeeded, batch_result.failed, batch_result.skipped
            ),
        );
        batch_result
    })
    .await
    .map_err(|error| {
        let message = format!("打印批次任务失败：{error}");
        crate::logging::error("print", &message);
        message
    })?;
    Ok(result)
}

#[tauri::command]
pub fn pause_print_batch() -> Result<(), String> {
    let result = with_active_batch(BatchControl::pause);
    log_batch_control("暂停打印", &result);
    result
}

#[tauri::command]
pub fn resume_print_batch() -> Result<(), String> {
    let result = with_active_batch(BatchControl::resume);
    log_batch_control("继续打印", &result);
    result
}

#[tauri::command]
pub fn cancel_print_batch() -> Result<(), String> {
    let result = with_active_batch(BatchControl::cancel);
    log_batch_control("停止打印", &result);
    result
}

/// 批次控制（暂停/继续/停止）成功记 info，失败记 warn（例如当前没有批次）。
fn log_batch_control(action: &str, result: &Result<(), String>) {
    match result {
        Ok(()) => crate::logging::info("print", &format!("已请求{action}")),
        Err(error) => crate::logging::warn("print", &format!("{action}失败：{error}")),
    }
}

/// 当前批次的控制权，同一时间只允许一个批次。
fn active_batch_slot() -> &'static Mutex<Option<Arc<BatchControl>>> {
    static SLOT: OnceLock<Mutex<Option<Arc<BatchControl>>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

struct ActiveBatchGuard;

impl Drop for ActiveBatchGuard {
    fn drop(&mut self) {
        if let Ok(mut slot) = active_batch_slot().lock() {
            *slot = None;
        }
    }
}

/// 当前是否有打印批次占用（供 MCP 提前提示）。
pub fn is_batch_busy() -> bool {
    active_batch_slot()
        .lock()
        .map(|slot| slot.is_some())
        .unwrap_or(true)
}

fn with_active_batch(action: impl FnOnce(&BatchControl)) -> Result<(), String> {
    let slot = active_batch_slot()
        .lock()
        .map_err(|_| "打印控制状态不可用".to_string())?;
    match slot.as_ref() {
        Some(control) => {
            action(control);
            Ok(())
        }
        None => Err("当前没有正在执行的打印批次".to_string()),
    }
}

/// 把单份打印机适配成调度器需要的 `Result` 约定，并在同批次内复用已校验的打印机快照。
fn execute_print_item(
    app: &tauri::AppHandle,
    item: PrintQueueItemPayload,
    printer_cache: &Mutex<HashMap<String, SystemPrinter>>,
) -> Result<(), String> {
    let key = item.settings.printer_name.trim().to_ascii_lowercase();
    let cached = printer_cache
        .lock()
        .ok()
        .and_then(|guard| guard.get(&key).cloned());
    let printer = match cached {
        Some(existing) => Some(existing),
        None => match printers::find_system_printer_sync(&item.settings.printer_name) {
            Ok(Some(found)) => {
                if let Ok(mut guard) = printer_cache.lock() {
                    guard.insert(key, found.clone());
                }
                Some(found)
            }
            _ => None,
        },
    };
    let file_name = item.file_name.clone();
    let outcome = print_single_item_with_printer(app, item, printer.as_ref());
    match outcome.status.as_str() {
        "succeeded" => Ok(()),
        _ => {
            let message = outcome.message.unwrap_or_else(|| "打印失败".to_string());
            crate::logging::error("print", &format!("打印失败：{file_name}：{message}"));
            Err(message)
        }
    }
}

fn progress_event(event: BatchEvent) -> PrintBatchProgressEvent {
    let empty = PrintBatchProgressEvent {
        kind: String::new(),
        queue_item_id: None,
        status: None,
        message: None,
        completed: None,
        total: None,
        timeout_secs: None,
    };
    match event {
        BatchEvent::Started {
            queue_item_id,
            completed,
            total,
        } => PrintBatchProgressEvent {
            kind: "started".to_string(),
            queue_item_id: Some(queue_item_id),
            completed: Some(completed),
            total: Some(total),
            ..empty
        },
        BatchEvent::Finished {
            queue_item_id,
            status,
            message,
            completed,
            total,
        } => PrintBatchProgressEvent {
            kind: "finished".to_string(),
            queue_item_id: Some(queue_item_id),
            status: Some(status),
            message,
            completed: Some(completed),
            total: Some(total),
            ..empty
        },
        BatchEvent::TimedOut {
            queue_item_id,
            timeout_secs,
        } => PrintBatchProgressEvent {
            kind: "timed_out".to_string(),
            queue_item_id: Some(queue_item_id),
            timeout_secs: Some(timeout_secs),
            ..empty
        },
        BatchEvent::Paused => PrintBatchProgressEvent {
            kind: "paused".to_string(),
            ..empty
        },
        BatchEvent::Resumed => PrintBatchProgressEvent {
            kind: "resumed".to_string(),
            ..empty
        },
        BatchEvent::Cancelled => PrintBatchProgressEvent {
            kind: "cancelled".to_string(),
            ..empty
        },
    }
}

#[tauri::command]
pub async fn check_for_app_update(proxy: Option<ProxyConfig>) -> Result<UpdateCheckResult, String> {
    let mut client_builder = reqwest::Client::builder().user_agent("PrintAssist-Updater");

    if let Some(ref proxy_config) = proxy {
        if !proxy_config.use_system_proxy {
            if let Some(ref custom_url) = proxy_config.custom_proxy_url {
                let mut proxy = reqwest::Proxy::all(custom_url)
                    .map_err(|error| format!("创建自定义代理失败：{error}"))?;
                match (&proxy_config.username, &proxy_config.password) {
                    (Some(user), Some(pass)) => {
                        proxy = proxy.basic_auth(user.as_str(), pass.as_str());
                    }
                    _ => {}
                }
                client_builder = client_builder.proxy(proxy);
            } else {
                // 无代理模式：不使用任何代理
                client_builder = client_builder.no_proxy();
            }
        }
        // use_system_proxy = true 时，reqwest 默认使用系统代理，无需额外配置
    }

    let client = client_builder
        .build()
        .map_err(|error| format!("创建 HTTP 客户端失败：{error}"))?;

    let response = client
        .get(GITHUB_LATEST_RELEASE_URL)
        .send()
        .await
        .map_err(|error| format!("请求 GitHub Release 失败：{error}"))?;

    if response.status().as_u16() == 404 {
        return Ok(UpdateCheckResult {
            available: false,
            version: None,
            body: Some("尚未发布 GitHub Release".to_string()),
            download_url: None,
            download_size: None,
        });
    }

    if !response.status().is_success() {
        return Err(format!("GitHub Release 返回状态 {}", response.status()));
    }

    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|error| format!("解析 Release JSON 失败：{error}"))?;

    let remote_tag = payload
        .get("tag_name")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim_start_matches('v')
        .to_string();
    let body = payload
        .get("body")
        .and_then(|value| value.as_str())
        .map(|value| value.to_string());
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let available = !remote_tag.is_empty() && remote_tag != current_version;

    // Find the NSIS installer asset URL and size
    let mut download_url: Option<String> = None;
    let mut download_size: Option<u64> = None;
    if let Some(assets) = payload.get("assets").and_then(|v| v.as_array()) {
        for asset in assets {
            if let Some(name) = asset.get("name").and_then(|v| v.as_str()) {
                if name.ends_with("-setup.exe") || name.ends_with("_x64-setup.exe") {
                    download_url = asset
                        .get("browser_download_url")
                        .and_then(|v| v.as_str())
                        .map(|v| v.to_string());
                    download_size = asset.get("size").and_then(|v| v.as_u64());
                    break;
                }
            }
        }
    }

    Ok(UpdateCheckResult {
        available,
        version: if remote_tag.is_empty() {
            None
        } else {
            Some(remote_tag)
        },
        body,
        download_url,
        download_size,
    })
}

/// Download the update installer and execute it.
/// Emits progress events: "update-download-progress" with { percent, downloaded, total }
/// Emits completion: "update-download-complete" with { path }
/// Emits error: "update-download-error" with { message }
#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    download_url: String,
    proxy: Option<ProxyConfig>,
) -> Result<String, String> {
    use futures_util::StreamExt;
    use std::fs::File;
    use std::io::Write;

    let mut client_builder = reqwest::Client::builder().user_agent("PrintAssist-Updater");

    if let Some(ref proxy_config) = proxy {
        if !proxy_config.use_system_proxy {
            if let Some(ref custom_url) = proxy_config.custom_proxy_url {
                let mut proxy = reqwest::Proxy::all(custom_url)
                    .map_err(|error| format!("创建自定义代理失败：{error}"))?;
                match (&proxy_config.username, &proxy_config.password) {
                    (Some(user), Some(pass)) => {
                        proxy = proxy.basic_auth(user.as_str(), pass.as_str());
                    }
                    _ => {}
                }
                client_builder = client_builder.proxy(proxy);
            } else {
                client_builder = client_builder.no_proxy();
            }
        }
    }

    let client = client_builder
        .build()
        .map_err(|error| format!("创建 HTTP 客户端失败：{error}"))?;

    let response = client
        .get(&download_url)
        .send()
        .await
        .map_err(|error| format!("下载更新失败：{error}"))?;

    if !response.status().is_success() {
        return Err(format!("下载返回状态 {}", response.status()));
    }

    let total_size = response.content_length().unwrap_or(0);

    // Determine filename from URL
    let filename = download_url
        .rsplit('/')
        .next()
        .unwrap_or("update.exe")
        .to_string();

    // Save to temp directory
    let temp_dir = std::env::temp_dir().join("PrintAssist_Update");
    let _ = std::fs::create_dir_all(&temp_dir);
    let file_path = temp_dir.join(&filename);

    let mut file =
        File::create(&file_path).map_err(|error| format!("创建临时文件失败：{error}"))?;

    let mut downloaded: u64 = 0;
    let mut stream = response.bytes_stream();

    while let Some(chunk_result) = stream.next().await {
        let chunk = chunk_result.map_err(|error| format!("下载数据失败：{error}"))?;
        file.write_all(&chunk)
            .map_err(|error| format!("写入文件失败：{error}"))?;
        downloaded += chunk.len() as u64;

        let percent = if total_size > 0 {
            ((downloaded as f64 / total_size as f64) * 100.0) as u32
        } else {
            0
        };

        let _ = app.emit(
            "update-download-progress",
            serde_json::json!({
                "percent": percent,
                "downloaded": downloaded,
                "total": total_size,
            }),
        );
    }

    file.flush()
        .map_err(|error| format!("刷新文件失败：{error}"))?;
    drop(file);

    let _ = app.emit(
        "update-download-complete",
        serde_json::json!({
            "path": file_path.to_string_lossy().to_string(),
        }),
    );

    if total_size > 0 && downloaded < total_size {
        return Err(format!(
            "下载不完整：已下载 {downloaded} / {total_size} 字节"
        ));
    }

    // Must succeed before exiting; otherwise the app would close with no installer.
    launch_nsis_installer(&file_path)?;

    // Helper is waiting for this process to exit, then starts the installer UI.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    app.exit(0);

    Ok(file_path.to_string_lossy().to_string())
}

/// Open the GitHub releases page in the default browser as a fallback.
#[tauri::command]
pub async fn open_release_page() -> Result<(), String> {
    open::that(GITHUB_RELEASES_PAGE).map_err(|error| format!("打开下载页失败：{error}"))
}

/// 在系统默认浏览器打开「关于」页中的外部链接，仅放行白名单前缀。
#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_external_url(&url) {
        return Err("该链接不在允许打开的白名单内".to_string());
    }
    open::that(&url).map_err(|error| format!("打开链接失败：{error}"))
}

fn is_allowed_external_url(url: &str) -> bool {
    if url.is_empty() || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    ALLOWED_EXTERNAL_URL_PREFIXES.iter().any(|prefix| {
        url.strip_prefix(prefix).is_some_and(|rest| {
            rest.is_empty()
                || rest.starts_with('/')
                || rest.starts_with('?')
                || rest.starts_with('#')
        })
    })
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct DocumentProbeResult {
    pub page_count: Option<u32>,
    /// `Some(false)` means only WinRT could read the PDF: the page count is
    /// known but custom page ranges cannot be honoured, so the UI disables them.
    pub page_range_supported: Option<bool>,
}

/// 文档信息探测核心：Tauri 命令与内置 MCP 共用。
///
/// 调用方必须先完成路径授权：命令入口校验会话授权集合；MCP 入口只对调用方
/// 明确传入并已登记的路径调用本函数。
pub fn probe_document_info_core(
    path: &str,
    password: Option<&str>,
) -> Result<DocumentProbeResult, String> {
    let p = Path::new(path);
    if !p.exists() {
        return Ok(DocumentProbeResult {
            page_count: None,
            page_range_supported: None,
        });
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    // 1. PDF page count via the shared lenient loader.
    //    密码问题必须冒泡给前端（触发密码输入框），其它解析失败保持原有「待测」行为。
    if ext == "pdf" {
        match crate::documents::pdf_load::count_pdf_pages(p, password) {
            Ok(count) => {
                return Ok(DocumentProbeResult {
                    page_count: Some(count.pages),
                    page_range_supported: Some(count.page_range_supported),
                });
            }
            Err(error) if crate::documents::pdf_load::is_password_error(&error) => {
                return Err(error);
            }
            Err(_) => {}
        }
    }

    // 2. Images are single page
    let image_exts = [
        "png", "jpg", "jpeg", "jpe", "jfif", "bmp", "dib", "tif", "tiff", "gif", "webp", "ico",
        "heic", "heif", "avif", "emf", "wmf",
    ];
    if image_exts.contains(&ext.as_str()) {
        return Ok(DocumentProbeResult {
            page_count: Some(1),
            page_range_supported: None,
        });
    }

    // 3. Plain text files: stream byte chunks up to 16 MB so large .log files
    // never trigger multi-hundred-MB UTF-8 allocations on queue entry.
    // `.md` 故意不在此列：它的页数来自真实分页 PDF，由预览准备阶段给出。
    if matches!(ext.as_str(), "txt" | "log") {
        if let Ok(pages) = estimate_text_file_pages(p) {
            return Ok(DocumentProbeResult {
                page_count: Some(pages),
                page_range_supported: None,
            });
        }
    }

    Ok(DocumentProbeResult {
        page_count: None,
        page_range_supported: None,
    })
}

#[tauri::command]
pub async fn probe_document_info(
    path: String,
    password: Option<String>,
) -> Result<DocumentProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // 授权校验必须先于任何文件系统访问：一旦先 exists() 再判定，
        // 探测接口本身就成了文件存在性侧信道。
        if !is_path_authorized(&path) {
            return Err(
                "该文件不在本次会话的授权范围内，请先在应用内重新选择或拖入该文件".to_string(),
            );
        }
        probe_document_info_core(&path, password.as_deref())
    })
    .await
    .map_err(|error| format!("文档信息探测任务失败：{error}"))?
}

#[tauri::command]
pub fn validate_supported_path(path: String) -> bool {
    is_supported_file(PathBuf::from(path).as_path())
}

#[derive(serde::Serialize)]
pub struct FileTimeInfo {
    pub path: String,
    pub modified_at: Option<i64>,
    pub created_at: Option<i64>,
}

fn system_time_to_millis(value: std::io::Result<std::time::SystemTime>) -> Option<i64> {
    value
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

/// Counts lines with a fixed 64 KB buffer up to 16 MB; extrapolates proportionally
/// for huge log files so queue probing stays O(1) in RAM.
fn estimate_text_file_pages(path: &Path) -> std::io::Result<u32> {
    const SAMPLE_LIMIT_BYTES: u64 = 16 * 1024 * 1024;
    let file = std::fs::File::open(path)?;
    let total_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if total_len == 0 {
        return Ok(1);
    }

    let mut reader = file.take(SAMPLE_LIMIT_BYTES);
    let mut buffer = [0_u8; 64 * 1024];
    let mut sampled_bytes: u64 = 0;
    let mut newlines: u64 = 0;
    let mut last_byte: u8 = b'\n';

    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        sampled_bytes += count as u64;
        newlines += buffer[..count].iter().filter(|&&b| b == b'\n').count() as u64;
        last_byte = buffer[count - 1];
    }

    let mut sampled_lines = newlines;
    if sampled_bytes > 0 && last_byte != b'\n' {
        sampled_lines += 1;
    }

    let estimated_lines = if total_len > sampled_bytes && sampled_bytes > 0 {
        ((sampled_lines as f64) * (total_len as f64 / sampled_bytes as f64)).ceil() as u64
    } else {
        sampled_lines
    };

    let pages = ((estimated_lines + 59) / 60).clamp(1, u64::from(u32::MAX)) as u32;
    Ok(pages)
}

/// Read file modified/created timestamps (ms since epoch) for queue sorting.
#[tauri::command]
pub async fn probe_file_times(paths: Vec<String>) -> Result<Vec<FileTimeInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|path| {
                let metadata = std::fs::metadata(&path).ok();
                let (modified_at, created_at) = match metadata {
                    Some(metadata) => (
                        system_time_to_millis(metadata.modified()),
                        system_time_to_millis(metadata.created()),
                    ),
                    None => (None, None),
                };
                FileTimeInfo {
                    path,
                    modified_at,
                    created_at,
                }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map(|result| Ok(result))
    .map_err(|error| format!("文件时间读取任务失败：{error}"))?
}

/// 读取日志状态：保留时长档位、当前占用与日志目录。
#[tauri::command]
pub fn get_log_status() -> Result<crate::logging::LogStatus, String> {
    crate::logging::status()
}

/// 设置日志保留时长（14 / 30 / 90 / 180 天），立即按新保留时长清理过期日志。
#[tauri::command]
pub fn set_log_retention_days(days: u32) -> Result<crate::logging::LogStatus, String> {
    crate::logging::set_retention_days(days)
}

/// 前端批量上报关键操作节点日志。日志写入失败不影响业务。
#[tauri::command]
pub fn append_log_entries(entries: Vec<crate::logging::LogEntryInput>) -> Result<(), String> {
    crate::logging::append_entries(entries)
}

/// 弹出保存对话框，把日志文件与诊断信息打包为 zip 导出。用户取消时返回 `None`。
#[tauri::command]
pub async fn export_log_bundle(app: AppHandle) -> Result<Option<String>, String> {
    let default_name = format!(
        "PrintAssist-logs-{}.zip",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    let picked = app
        .dialog()
        .file()
        .add_filter("ZIP 压缩包", &["zip"])
        .set_file_name(&default_name)
        .blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let dest = file_path
        .into_path()
        .map_err(|error| format!("无法解析导出路径：{error}"))?;
    crate::logging::export_zip(&dest, env!("CARGO_PKG_VERSION"))?;
    crate::logging::info(
        "log",
        &format!(
            "已导出日志包：{}",
            dest.file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default()
        ),
    );
    Ok(Some(dest.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 授权登记的键必须能跨"不同写法指向同一文件"稳定匹配，
    /// 否则用户在对话框选中后探测会被误拒（功能回归）。
    #[test]
    fn authorized_path_is_accepted_regardless_of_notation() {
        let dir = std::env::temp_dir().join(format!("printassist-auth-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let file = dir.join("probe-target.pdf");
        std::fs::write(&file, b"%PDF-1.4").expect("write temp file");
        let text = file.to_string_lossy().to_string();

        authorize_paths(&[text.clone()]);

        assert!(is_path_authorized(&text), "登记后的原始写法必须通过");
        // 正斜杠写法在 Windows 上指向同一文件，规范化后应等价。
        let slash_form = text.replace('\\', "/");
        assert!(
            is_path_authorized(&slash_form),
            "同一文件的斜杠写法不应被拒绝"
        );
        // 大小写不同同样指向同一文件。
        assert!(
            is_path_authorized(&text.to_uppercase()),
            "同一文件的大小写变体不应被拒绝"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 未登记路径必须被拒绝：这是 Issue #11-1 的核心约束。
    #[test]
    fn unregistered_path_is_rejected() {
        let unauthorized = std::env::temp_dir()
            .join(format!("printassist-never-{}", std::process::id()))
            .join("hosts");
        assert!(!is_path_authorized(&unauthorized.to_string_lossy()));
    }

    /// 规范化键须剥离 Windows verbatim 前缀，避免同一文件产生两个键。
    #[test]
    fn normalize_strips_verbatim_prefix() {
        let raw = r"\\?\C:\Windows\System32\drivers\etc\hosts";
        let expected = normalize_path_key(r"C:\Windows\System32\drivers\etc\hosts");
        // hosts 一定存在，两条路径都走 canonicalize 分支。
        assert_eq!(normalize_path_key(raw), expected);
        assert!(!expected.starts_with(r"\\?\"));
    }

    #[test]
    fn estimates_text_pages_by_streaming_lines() {
        let dir = std::env::temp_dir().join(format!("printassist-txt-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let empty_file = dir.join("empty.txt");
        std::fs::write(&empty_file, b"").expect("write empty");
        assert_eq!(estimate_text_file_pages(&empty_file).unwrap(), 1);

        let multi_page = dir.join("lines.log");
        let body = (0..121).map(|i| format!("line {i}\n")).collect::<String>();
        std::fs::write(&multi_page, body.as_bytes()).expect("write lines");
        assert_eq!(estimate_text_file_pages(&multi_page).unwrap(), 3);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 只放行「关于」页固定的几个外部链接前缀，防止变成任意 URL 打开入口。
    #[test]
    fn external_url_allowlist_accepts_about_links_only() {
        assert!(is_allowed_external_url(
            "https://github.com/ws1993/PrintAssist"
        ));
        assert!(is_allowed_external_url(
            "https://github.com/ws1993/PrintAssist/issues"
        ));
        assert!(is_allowed_external_url(
            "https://github.com/ws1993/PrintAssist/issues/new/choose"
        ));
        assert!(is_allowed_external_url(
            "https://github.com/ws1993/PrintAssist/blob/main/THIRD-PARTY-NOTICES.md"
        ));
        assert!(is_allowed_external_url(
            "https://polyformproject.org/licenses/noncommercial/1.0.0/"
        ));
        // 友链已从「关于」页移除，对应前缀不再放行
        assert!(!is_allowed_external_url("https://linux.do/"));

        // 相似前缀但与仓库无关
        assert!(!is_allowed_external_url(
            "https://github.com/ws1993/PrintAssistEvil/x"
        ));
        // 其它站点与本地协议
        assert!(!is_allowed_external_url("https://example.com/"));
        assert!(!is_allowed_external_url(
            "file:///C:/Windows/System32/calc.exe"
        ));
        assert!(!is_allowed_external_url("javascript:alert(1)"));
        // 夹带空白字符的 URL 一律拒绝
        assert!(!is_allowed_external_url(
            "https://github.com/ws1993/PrintAssist /evil"
        ));
        assert!(!is_allowed_external_url(""));
    }
}
