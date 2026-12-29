//! 内置 MCP（Model Context Protocol）服务。
//!
//! 传输：本机回环 `127.0.0.1:<port>` 上的 Streamable HTTP（HTTP POST JSON-RPC 2.0），
//! 不依赖任何第三方 crate（标准库 TcpListener + serde_json）。
//!
//! 工具：
//! - `probe`：存活探查（MCP 是否存在、应用版本、端口、批次占用、待确认预览数）
//! - `capabilities`：能力清单（与 `capabilities.rs` / `docs/capabilities.json` 同源）
//! - `prepare_print`：解析需求落点 → 对照能力清单生成打印预览（顺序对照、页数、设置校验、不确定项），
//!   绝不打印
//! - `execute_print`：用户二次确认后校验 planId + confirmationToken + userConfirmed，
//!   无阻断项才真正下发打印
//!
//! 两个必须遵守的约束：
//! 1. 预览基于能力清单与真实探测，不编造不支持的能力（未知就写未知）；
//! 2. 打印顺序与资源管理器显示顺序可能不同，预览始终给出顺序对照表和可选排序字段说明。

use std::cmp::Ordering;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::capabilities;
use crate::commands::{self, DocumentProbeResult};
use crate::contracts::{
    CapabilitySupport, PrintBatchRequest, PrintQueueItemPayload, PrinterOperationalState,
    ResolvedPrintSettingsPayload, SystemPrinter,
};
use crate::documents::detect_document_kind;
use crate::documents::page_range::parse_page_range_expression;
use crate::ingress::{collect_path_argument, is_supported_file, natural_compare};
use crate::printers;

const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 2 * 1024 * 1024;
const SORT_FIELDS: [&str; 4] = ["name", "added", "modified", "created"];
pub const MCP_MIN_PORT: u16 = 1024;
pub const MCP_MAX_PORT: u16 = 65535;
const MCP_CONFIG_FILE_NAME: &str = "mcp-settings.json";

/// MCP 持久化配置（保存在用户本地数据目录）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpConfig {
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default = "default_port")]
    pub port: u16,
}

fn default_enabled() -> bool {
    true
}

fn default_port() -> u16 {
    capabilities::MCP_DEFAULT_PORT
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            enabled: default_enabled(),
            port: default_port(),
        }
    }
}

/// 校验监听端口是否在合法的非特权范围（1024–65535）。
pub fn validate_port(port: u16) -> Result<u16, String> {
    if port < MCP_MIN_PORT {
        return Err(format!(
            "端口需在 {MCP_MIN_PORT}–{MCP_MAX_PORT} 之间，不能使用系统保留端口 {port}"
        ));
    }
    Ok(port)
}

/// MCP 服务运行状态（供「关于」弹窗与诊断展示）。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub running: bool,
    pub enabled: bool,
    pub port: u16,
    pub default_port: u16,
    pub port_overridden_by_env: bool,
    pub endpoint: String,
    pub health_endpoint: String,
    pub started_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

struct ServerRuntime {
    shutdown: Arc<AtomicBool>,
    port: u16,
    join_handle: Option<JoinHandle<()>>,
    started_instant: Instant,
}

fn status_slot() -> &'static Mutex<McpStatus> {
    static STATUS: OnceLock<Mutex<McpStatus>> = OnceLock::new();
    STATUS.get_or_init(|| {
        Mutex::new(McpStatus {
            running: false,
            enabled: true,
            port: capabilities::MCP_DEFAULT_PORT,
            default_port: capabilities::MCP_DEFAULT_PORT,
            port_overridden_by_env: false,
            endpoint: endpoint_for(capabilities::MCP_DEFAULT_PORT),
            health_endpoint: health_endpoint_for(capabilities::MCP_DEFAULT_PORT),
            started_at: None,
            last_error: None,
        })
    })
}

fn runtime_slot() -> &'static Mutex<Option<ServerRuntime>> {
    static RUNTIME: OnceLock<Mutex<Option<ServerRuntime>>> = OnceLock::new();
    RUNTIME.get_or_init(|| Mutex::new(None))
}

fn lifecycle_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static CONFIG_PATH: OnceLock<PathBuf> = OnceLock::new();

fn endpoint_for(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

fn health_endpoint_for(port: u16) -> String {
    format!("http://127.0.0.1:{port}/health")
}

fn uptime_seconds() -> u64 {
    runtime_slot()
        .lock()
        .ok()
        .and_then(|guard| {
            guard
                .as_ref()
                .map(|rt| rt.started_instant.elapsed().as_secs())
        })
        .unwrap_or(0)
}

/// 读取环境变量覆盖端口（仅在合法范围内生效）。
fn env_port_override() -> Option<u16> {
    std::env::var("PRINTASSIST_MCP_PORT")
        .ok()
        .and_then(|value| value.trim().parse::<u16>().ok())
        .and_then(|port| validate_port(port).ok())
}

fn resolve_config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("PrintAssist"))
        .join(MCP_CONFIG_FILE_NAME)
}

fn load_config(path: &Path) -> McpConfig {
    let Ok(content) = fs::read_to_string(path) else {
        return McpConfig::default();
    };
    let Ok(mut config) = serde_json::from_str::<McpConfig>(&content) else {
        return McpConfig::default();
    };
    if validate_port(config.port).is_err() {
        config.port = capabilities::MCP_DEFAULT_PORT;
    }
    config
}

fn save_config(path: &Path, config: &McpConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("创建 MCP 配置目录失败：{error}"))?;
        }
    }
    let payload = serde_json::to_string_pretty(config)
        .map_err(|error| format!("序列化 MCP 配置失败：{error}"))?;
    fs::write(path, payload).map_err(|error| format!("保存 MCP 配置失败：{error}"))
}

fn current_config() -> McpConfig {
    CONFIG_PATH
        .get()
        .map(|path| load_config(path))
        .unwrap_or_default()
}

fn persist_config(config: &McpConfig) -> Result<(), String> {
    if let Some(path) = CONFIG_PATH.get() {
        save_config(path, config)?;
    }
    Ok(())
}

fn friendly_bind_error(port: u16, error: &std::io::Error) -> String {
    match error.kind() {
        ErrorKind::AddrInUse => format!("端口 {port} 已被其他程序占用，请更换端口后重试"),
        ErrorKind::PermissionDenied => {
            format!("端口 {port} 无权限监听（可能被系统保留），请更换其他端口")
        }
        _ => format!("端口 {port} 启动失败：{error}"),
    }
}

fn sync_tray_tooltip(status: &McpStatus) {
    #[cfg(desktop)]
    if let Some(app) = APP_HANDLE.get() {
        if let Some(tray) = app.tray_by_id("printassist-tray") {
            let text = if status.running {
                format!(
                    "PrintAssist 打印助手（MCP 服务运行中 · 127.0.0.1:{}）",
                    status.port
                )
            } else if status.last_error.is_some() {
                format!(
                    "PrintAssist 打印助手（MCP 服务启动失败 · 端口 {}）",
                    status.port
                )
            } else {
                "PrintAssist 打印助手（后台常驻 · MCP 服务已停止）".to_string()
            };
            let _ = tray.set_tooltip(Some(text));
        }
    }
}

/// 读取 MCP 服务状态。
pub fn status() -> McpStatus {
    status_slot()
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or(McpStatus {
            running: false,
            enabled: false,
            port: capabilities::MCP_DEFAULT_PORT,
            default_port: capabilities::MCP_DEFAULT_PORT,
            port_overridden_by_env: false,
            endpoint: endpoint_for(capabilities::MCP_DEFAULT_PORT),
            health_endpoint: health_endpoint_for(capabilities::MCP_DEFAULT_PORT),
            started_at: None,
            last_error: Some("MCP 状态不可用".to_string()),
        })
}

/// Tauri 命令：读取 MCP 服务状态。
#[tauri::command]
pub fn get_mcp_status() -> McpStatus {
    status()
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn stop_server_locked() {
    let runtime = runtime_slot()
        .lock()
        .ok()
        .and_then(|mut guard| guard.take());
    let Some(mut rt) = runtime else {
        return;
    };
    rt.shutdown.store(true, AtomicOrdering::SeqCst);
    // 向回环地址发起一次短连接，立即唤醒阻塞中的 accept() 以释放端口。
    let addr = SocketAddr::from(([127, 0, 0, 1], rt.port));
    let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(200));
    if let Some(handle) = rt.join_handle.take() {
        let _ = handle.join();
    }
}

fn start_server_locked(app: &AppHandle, port: u16, env_override: bool) -> McpStatus {
    stop_server_locked();

    let listener = match TcpListener::bind(("127.0.0.1", port)) {
        Ok(listener) => listener,
        Err(error) => {
            let message = friendly_bind_error(port, &error);
            crate::logging::warn(
                "mcp",
                &format!("内置 MCP 服务启动失败（127.0.0.1:{port}）：{error}"),
            );
            let snapshot = {
                let mut guard = status_slot().lock().expect("status mutex poisoned");
                guard.running = false;
                guard.enabled = true;
                guard.port = port;
                guard.port_overridden_by_env = env_override;
                guard.endpoint = endpoint_for(port);
                guard.health_endpoint = health_endpoint_for(port);
                guard.started_at = None;
                guard.last_error = Some(message);
                guard.clone()
            };
            sync_tray_tooltip(&snapshot);
            return snapshot;
        }
    };

    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown_for_thread = Arc::clone(&shutdown);
    let app_for_thread = app.clone();

    let join_handle = std::thread::Builder::new()
        .name("printassist-mcp".to_string())
        .spawn(move || loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    if shutdown_for_thread.load(AtomicOrdering::SeqCst) {
                        break;
                    }
                    let app_handle = app_for_thread.clone();
                    let _ = std::thread::Builder::new()
                        .name("printassist-mcp-conn".to_string())
                        .spawn(move || {
                            let _ = handle_connection(stream, app_handle);
                        });
                }
                Err(error) => {
                    if shutdown_for_thread.load(AtomicOrdering::SeqCst) {
                        break;
                    }
                    crate::logging::warn("mcp", &format!("MCP 接入连接失败：{error}"));
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        })
        .ok();

    if let Ok(mut rt_guard) = runtime_slot().lock() {
        *rt_guard = Some(ServerRuntime {
            shutdown,
            port,
            join_handle,
            started_instant: Instant::now(),
        });
    }

    let snapshot = {
        let mut guard = status_slot().lock().expect("status mutex poisoned");
        guard.running = true;
        guard.enabled = true;
        guard.port = port;
        guard.port_overridden_by_env = env_override;
        guard.endpoint = endpoint_for(port);
        guard.health_endpoint = health_endpoint_for(port);
        guard.started_at = Some(now_millis());
        guard.last_error = None;
        guard.clone()
    };

    crate::logging::info(
        "mcp",
        &format!(
            "内置 MCP 服务已启动：{}（仅监听 127.0.0.1）",
            snapshot.endpoint
        ),
    );
    sync_tray_tooltip(&snapshot);
    snapshot
}

/// 启动内置 MCP 服务（应用启动时调用一次，遵循上次持久化开关与端口配置）。
pub fn start(app: AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
    let config_path = resolve_config_path(&app);
    let _ = CONFIG_PATH.set(config_path.clone());

    let _guard = lifecycle_lock().lock().expect("lifecycle mutex poisoned");
    let config = load_config(&config_path);
    let env_override = env_port_override();
    let effective_port = env_override.unwrap_or(config.port);

    if config.enabled {
        start_server_locked(&app, effective_port, env_override.is_some());
    } else {
        let snapshot = {
            let mut guard = status_slot().lock().expect("status mutex poisoned");
            guard.running = false;
            guard.enabled = false;
            guard.port = effective_port;
            guard.port_overridden_by_env = env_override.is_some();
            guard.endpoint = endpoint_for(effective_port);
            guard.health_endpoint = health_endpoint_for(effective_port);
            guard.started_at = None;
            guard.last_error = None;
            guard.clone()
        };
        crate::logging::info(
            "mcp",
            &format!(
                "内置 MCP 服务按上次配置保持停止状态（端口 {}）",
                effective_port
            ),
        );
        sync_tray_tooltip(&snapshot);
    }
}

/// Tauri 命令：启动内置 MCP 服务并持久化开启状态。
#[tauri::command]
pub fn start_mcp_server() -> Result<McpStatus, String> {
    let app = APP_HANDLE
        .get()
        .cloned()
        .ok_or_else(|| "MCP 服务尚未初始化".to_string())?;
    let _guard = lifecycle_lock().lock().expect("lifecycle mutex poisoned");
    let mut config = current_config();
    config.enabled = true;
    persist_config(&config)?;

    let env_override = env_port_override();
    let effective_port = env_override.unwrap_or(config.port);
    Ok(start_server_locked(
        &app,
        effective_port,
        env_override.is_some(),
    ))
}

/// Tauri 命令：停止内置 MCP 服务并持久化关闭状态。
#[tauri::command]
pub fn stop_mcp_server() -> Result<McpStatus, String> {
    let _guard = lifecycle_lock().lock().expect("lifecycle mutex poisoned");
    stop_server_locked();

    let mut config = current_config();
    config.enabled = false;
    persist_config(&config)?;

    let env_override = env_port_override();
    let effective_port = env_override.unwrap_or(config.port);
    let snapshot = {
        let mut guard = status_slot().lock().expect("status mutex poisoned");
        guard.running = false;
        guard.enabled = false;
        guard.port = effective_port;
        guard.port_overridden_by_env = env_override.is_some();
        guard.endpoint = endpoint_for(effective_port);
        guard.health_endpoint = health_endpoint_for(effective_port);
        guard.started_at = None;
        guard.last_error = None;
        guard.clone()
    };
    crate::logging::info("mcp", "内置 MCP 服务已手动停止");
    sync_tray_tooltip(&snapshot);
    Ok(snapshot)
}

/// Tauri 命令：修改 MCP 监听端口并持久化；若服务当前已启用则立即重启到新端口。
#[tauri::command]
pub fn set_mcp_port(port: u16) -> Result<McpStatus, String> {
    validate_port(port)?;
    if env_port_override().is_some() {
        return Err(
            "当前端口由环境变量 PRINTASSIST_MCP_PORT 接管，取消该环境变量后才能在此修改"
                .to_string(),
        );
    }

    let _guard = lifecycle_lock().lock().expect("lifecycle mutex poisoned");
    let mut config = current_config();
    config.port = port;
    persist_config(&config)?;

    let should_restart = status_slot()
        .lock()
        .map(|guard| guard.running || guard.enabled)
        .unwrap_or(false);

    if should_restart {
        let app = APP_HANDLE
            .get()
            .cloned()
            .ok_or_else(|| "MCP 服务尚未初始化".to_string())?;
        return Ok(start_server_locked(&app, port, false));
    }

    let snapshot = {
        let mut guard = status_slot().lock().expect("status mutex poisoned");
        guard.port = port;
        guard.port_overridden_by_env = false;
        guard.endpoint = endpoint_for(port);
        guard.health_endpoint = health_endpoint_for(port);
        guard.last_error = None;
        guard.clone()
    };
    crate::logging::info(
        "mcp",
        &format!("内置 MCP 监听端口已更新为 {port}（当前未启动）"),
    );
    sync_tray_tooltip(&snapshot);
    Ok(snapshot)
}

// ---------------------------------------------------------------------------
// HTTP / JSON-RPC 传输
// ---------------------------------------------------------------------------

struct HttpRequest {
    method: String,
    path: String,
    body: Vec<u8>,
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequest, String> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0_u8; 4096];
    let header_end = loop {
        let read = stream
            .read(&mut chunk)
            .map_err(|error| format!("读取请求失败：{error}"))?;
        if read == 0 {
            return Err("连接在请求头结束前关闭".to_string());
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = find_header_end(&buffer) {
            break position;
        }
        if buffer.len() > MAX_HTTP_HEADER_BYTES {
            return Err("请求头过大".to_string());
        }
    };

    let header_text = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_uppercase();
    let raw_target = parts.next().unwrap_or_default();
    let path = raw_target.split('?').next().unwrap_or_default().to_string();

    let mut content_length: usize = 0;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }
    if content_length > MAX_HTTP_BODY_BYTES {
        return Err("请求体过大".to_string());
    }

    let body_start = header_end + 4;
    let mut body = buffer[body_start..].to_vec();
    while body.len() < content_length {
        let read = stream
            .read(&mut chunk)
            .map_err(|error| format!("读取请求体失败：{error}"))?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..read]);
    }
    body.truncate(body.len().min(content_length));

    Ok(HttpRequest { method, path, body })
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    body: Option<&str>,
) -> std::io::Result<()> {
    let payload = body.unwrap_or("");
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(header.as_bytes())?;
    if !payload.is_empty() {
        stream.write_all(payload.as_bytes())?;
    }
    stream.flush()
}

fn handle_connection(mut stream: TcpStream, app: AppHandle) -> Result<(), String> {
    let request = match read_http_request(&mut stream) {
        Ok(request) => request,
        Err(error) => {
            let body = json!({"error": error}).to_string();
            let _ = write_response(&mut stream, 400, "Bad Request", Some(&body));
            return Ok(());
        }
    };

    let route = (request.method.as_str(), request.path.as_str());
    match route {
        ("GET", "/health") => {
            let current = status();
            let body = json!({
                "ok": true,
                "service": "printassist-mcp",
                "appVersion": env!("CARGO_PKG_VERSION"),
                "pid": std::process::id(),
                "uptimeSeconds": uptime_seconds(),
                "endpoint": current.endpoint
            })
            .to_string();
            let _ = write_response(&mut stream, 200, "OK", Some(&body));
        }
        ("POST", "/mcp") | ("POST", "/") => {
            let text = String::from_utf8_lossy(&request.body).to_string();
            let parsed: Value = match serde_json::from_str(&text) {
                Ok(value) => value,
                Err(error) => {
                    let body = json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": {"code": -32700, "message": format!("JSON 解析失败：{error}")}
                    })
                    .to_string();
                    let _ = write_response(&mut stream, 200, "OK", Some(&body));
                    return Ok(());
                }
            };
            if let Some(batch) = parsed.as_array() {
                let mut responses: Vec<Value> = Vec::new();
                for message in batch {
                    if let Some(response) = handle_rpc(&app, message) {
                        responses.push(response);
                    }
                }
                if responses.is_empty() {
                    let _ = write_response(&mut stream, 202, "Accepted", None);
                } else {
                    let body = Value::Array(responses).to_string();
                    let _ = write_response(&mut stream, 200, "OK", Some(&body));
                }
            } else if parsed.is_object() {
                match handle_rpc(&app, &parsed) {
                    Some(response) => {
                        let body = response.to_string();
                        let _ = write_response(&mut stream, 200, "OK", Some(&body));
                    }
                    None => {
                        let _ = write_response(&mut stream, 202, "Accepted", None);
                    }
                }
            } else {
                let body = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": {"code": -32600, "message": "无效的 JSON-RPC 请求"}
                })
                .to_string();
                let _ = write_response(&mut stream, 200, "OK", Some(&body));
            }
        }
        ("OPTIONS", _) => {
            let _ = write_response(&mut stream, 204, "No Content", None);
        }
        ("GET", "/mcp") => {
            // 不提供 SSE 推送流；按 Streamable HTTP 规范返回 405。
            let body = json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": {"code": -32600, "message": "本服务仅支持 POST JSON-RPC，不提供 GET SSE 流"}
            })
            .to_string();
            let _ = write_response(&mut stream, 405, "Method Not Allowed", Some(&body));
        }
        _ => {
            let body =
                json!({"error": "未找到该路径；MCP 端点为 POST /mcp，健康检查为 GET /health"})
                    .to_string();
            let _ = write_response(&mut stream, 404, "Not Found", Some(&body));
        }
    }
    Ok(())
}

fn handle_rpc(app: &AppHandle, message: &Value) -> Option<Value> {
    handle_rpc_with(message, |name, arguments| call_tool(app, name, arguments))
}

/// JSON-RPC 分发核心（与 AppHandle 解耦，便于单测）。
fn handle_rpc_with<F>(message: &Value, mut call: F) -> Option<Value>
where
    F: FnMut(&str, &Value) -> Result<Value, (i64, String)>,
{
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);

    if method.starts_with("notifications/") {
        return None;
    }
    if id.is_none() && method.is_empty() {
        return None;
    }

    let negotiated_version = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .filter(|version| matches!(*version, "2024-11-05" | "2025-03-26" | "2025-06-18"))
        .unwrap_or(capabilities::MCP_PROTOCOL_VERSION)
        .to_string();
    let outcome: Result<Value, (i64, String)> = match method {
        "initialize" => Ok(json!({
            "protocolVersion": negotiated_version,
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": {
                "name": "printassist",
                "title": "PrintAssist 打印助手",
                "version": env!("CARGO_PKG_VERSION")
            },
            "instructions": "调用顺序：probe 探查存活 → capabilities 读取能力清单 → prepare_print 生成打印预览 → 把 preview 完整展示给用户并取得明确确认 → execute_print 携带 planId + confirmationToken + userConfirmed=true 执行打印。能力清单未写明或不支持的能力不得编造。"
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": capabilities::mcp_tool_definitions() })),
        "tools/call" => {
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            call(name, &arguments)
        }
        other => Err((-32601, format!("未知方法：{other}"))),
    };

    if id.is_none() {
        return None;
    }
    let id = id.unwrap_or(Value::Null);
    Some(match outcome {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message }
        }),
    })
}

// ---------------------------------------------------------------------------
// 工具结果封装
// ---------------------------------------------------------------------------

fn tool_success(text: String, structured: Value) -> Result<Value, (i64, String)> {
    Ok(json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": structured,
        "isError": false
    }))
}

fn tool_failure(message: String) -> Result<Value, (i64, String)> {
    Ok(json!({
        "content": [{ "type": "text", "text": message }],
        "structuredContent": { "error": message },
        "isError": true
    }))
}

fn call_tool(app: &AppHandle, name: &str, arguments: &Value) -> Result<Value, (i64, String)> {
    match name {
        "probe" => tool_probe(),
        "capabilities" => tool_capabilities(),
        "prepare_print" => tool_prepare_print(arguments),
        "execute_print" => tool_execute_print(app, arguments),
        other => Err((-32602, format!("未知工具：{other}"))),
    }
}

fn prune_expired_plans(plans: &mut HashMap<String, PrintPlan>, now_ms: i64) {
    plans.retain(|_, plan| plan.expires_at_ms > now_ms);
}

fn plans_slot() -> &'static Mutex<HashMap<String, PrintPlan>> {
    static PLANS: OnceLock<Mutex<HashMap<String, PrintPlan>>> = OnceLock::new();
    PLANS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn tool_probe() -> Result<Value, (i64, String)> {
    let current = status();
    let now = now_millis();
    let active_plans = plans_slot()
        .lock()
        .map(|mut plans| {
            prune_expired_plans(&mut plans, now);
            plans.len()
        })
        .unwrap_or(0);
    let structured = json!({
        "alive": true,
        "service": "printassist-mcp",
        "appVersion": env!("CARGO_PKG_VERSION"),
        "pid": std::process::id(),
        "startedAt": current.started_at,
        "uptimeSeconds": uptime_seconds(),
        "port": current.port,
        "endpoint": current.endpoint,
        "printingBusy": commands::is_batch_busy(),
        "activePlanCount": active_plans,
        "capabilitySchemaVersion": 1,
        "protocolVersion": capabilities::MCP_PROTOCOL_VERSION
    });
    tool_success(structured.to_string(), structured)
}

fn tool_capabilities() -> Result<Value, (i64, String)> {
    let mut manifest = capabilities::manifest();
    let current = status();
    manifest["mcp"]["endpoint"] = Value::String(current.endpoint.clone());
    manifest["mcp"]["healthEndpoint"] = Value::String(current.health_endpoint.clone());
    let text = serde_json::to_string_pretty(&manifest)
        .map_err(|error| (-32603, format!("能力清单序列化失败：{error}")))?;
    tool_success(text, manifest)
}

// ---------------------------------------------------------------------------
// prepare_print：解析落点、排序、探测、校验、生成预览
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SettingsInput {
    color_mode: Option<String>,
    sides_mode: Option<String>,
    flip_mode: Option<String>,
    copies: Option<u32>,
    page_range_mode: Option<String>,
    page_range_expression: Option<String>,
    paper_source: Option<u16>,
    page_scale_mode: Option<String>,
    excel_scale_mode: Option<String>,
    excel_orientation: Option<String>,
    ppt_layout: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SortInput {
    field: Option<String>,
    direction: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsPlan {
    color_mode: String,
    sides_mode: String,
    flip_mode: String,
    copies: u32,
    page_range_mode: String,
    page_range_expression: String,
    paper_source: Option<u16>,
    page_scale_mode: String,
    excel_scale_mode: String,
    excel_orientation: String,
    ppt_layout: String,
}

impl SettingsPlan {
    fn to_payload(&self, printer_name: &str) -> ResolvedPrintSettingsPayload {
        ResolvedPrintSettingsPayload {
            printer_name: printer_name.to_string(),
            color_mode: self.color_mode.clone(),
            sides_mode: self.sides_mode.clone(),
            flip_mode: self.flip_mode.clone(),
            copies: self.copies,
            page_range_mode: self.page_range_mode.clone(),
            page_range_expression: self.page_range_expression.clone(),
            paper_source: self.paper_source,
            page_scale_mode: self.page_scale_mode.clone(),
            excel_scale_mode: self.excel_scale_mode.clone(),
            excel_orientation: self.excel_orientation.clone(),
            ppt_layout: self.ppt_layout.clone(),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanItem {
    index: usize,
    queue_item_id: String,
    path: String,
    file_name: String,
    kind: String,
    kind_label: String,
    previewable: bool,
    page_count: Option<u32>,
    page_range_supported: Option<bool>,
    sort_basis: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanIssue {
    severity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    message: String,
}

impl PlanIssue {
    fn new(severity: &str, path: Option<&str>, message: impl Into<String>) -> Self {
        Self {
            severity: severity.to_string(),
            path: path.map(str::to_string),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
struct PrintPlan {
    id: String,
    token: String,
    created_at_ms: i64,
    expires_at_ms: i64,
    user_request: Option<String>,
    printer_name: String,
    settings: SettingsPlan,
    items: Vec<PlanItem>,
    issues: Vec<PlanIssue>,
    preview: String,
}

#[derive(Debug, Clone)]
struct Candidate {
    path: String,
    file_name: String,
    added_index: usize,
    modified_at: Option<i64>,
    created_at: Option<i64>,
}

fn manifest_option_values(options: &Value, key: &str) -> Vec<String> {
    options
        .get(key)
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn validate_manifest_option(options: &Value, key: &str, value: &str) -> Result<String, String> {
    let allowed = manifest_option_values(options, key);
    if allowed.iter().any(|candidate| candidate == value) {
        Ok(value.to_string())
    } else {
        Err(format!(
            "settings.{key} 不支持取值「{value}」，可选值：{}",
            allowed.join(" / ")
        ))
    }
}

fn default_option(defaults: &Value, key: &str) -> String {
    defaults
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn resolve_settings(input: Option<&SettingsInput>) -> Result<SettingsPlan, String> {
    let manifest = capabilities::manifest();
    let options = &manifest["printSettings"]["options"];
    let defaults = &manifest["printSettings"]["defaults"];

    let mut settings = SettingsPlan {
        color_mode: default_option(defaults, "colorMode"),
        sides_mode: default_option(defaults, "sidesMode"),
        flip_mode: default_option(defaults, "flipMode"),
        copies: defaults["copies"].as_u64().unwrap_or(1) as u32,
        page_range_mode: default_option(defaults, "pageRangeMode"),
        page_range_expression: default_option(defaults, "pageRangeExpression"),
        paper_source: None,
        page_scale_mode: default_option(defaults, "pageScaleMode"),
        excel_scale_mode: default_option(defaults, "excelScaleMode"),
        excel_orientation: default_option(defaults, "excelOrientation"),
        ppt_layout: default_option(defaults, "pptLayout"),
    };

    let Some(input) = input else {
        return Ok(settings);
    };

    if let Some(value) = input.color_mode.as_deref() {
        settings.color_mode = validate_manifest_option(options, "colorMode", value)?;
    }
    if let Some(value) = input.sides_mode.as_deref() {
        settings.sides_mode = validate_manifest_option(options, "sidesMode", value)?;
    }
    if let Some(value) = input.flip_mode.as_deref() {
        settings.flip_mode = validate_manifest_option(options, "flipMode", value)?;
    }
    if let Some(copies) = input.copies {
        let min = options["copies"]["min"].as_u64().unwrap_or(1) as u32;
        let max = options["copies"]["max"].as_u64().unwrap_or(999) as u32;
        if copies < min || copies > max {
            return Err(format!(
                "settings.copies 超出范围：允许 {min}–{max}，收到 {copies}"
            ));
        }
        settings.copies = copies;
    }
    if let Some(value) = input.page_range_mode.as_deref() {
        settings.page_range_mode = validate_manifest_option(options, "pageRangeMode", value)?;
    }
    if let Some(value) = &input.page_range_expression {
        settings.page_range_expression = value.trim().to_string();
    }
    settings.paper_source = input.paper_source;
    if let Some(value) = input.page_scale_mode.as_deref() {
        settings.page_scale_mode = validate_manifest_option(options, "pageScaleMode", value)?;
    }
    if let Some(value) = input.excel_scale_mode.as_deref() {
        settings.excel_scale_mode = validate_manifest_option(options, "excelScaleMode", value)?;
    }
    if let Some(value) = input.excel_orientation.as_deref() {
        settings.excel_orientation = validate_manifest_option(options, "excelOrientation", value)?;
    }
    if let Some(value) = input.ppt_layout.as_deref() {
        settings.ppt_layout = validate_manifest_option(options, "pptLayout", value)?;
    }
    Ok(settings)
}

fn push_issue(
    issues: &mut Vec<PlanIssue>,
    severity: &str,
    path: Option<&str>,
    message: impl Into<String>,
) {
    issues.push(PlanIssue::new(severity, path, message));
}

fn normalize_key(path: &str) -> String {
    let candidate = Path::new(path);
    if let Ok(canonical) = candidate.canonicalize() {
        let text = canonical.to_string_lossy().to_string();
        let stripped = text
            .strip_prefix(r"\\?\")
            .map(str::to_string)
            .unwrap_or(text);
        return stripped.to_lowercase();
    }
    candidate
        .to_string_lossy()
        .replace('/', r"\")
        .to_lowercase()
}

fn system_time_to_millis(value: std::io::Result<SystemTime>) -> Option<i64> {
    value
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
}

fn file_times(path: &Path) -> (Option<i64>, Option<i64>) {
    match std::fs::metadata(path) {
        Ok(metadata) => (
            system_time_to_millis(metadata.modified()),
            system_time_to_millis(metadata.created()),
        ),
        Err(_) => (None, None),
    }
}

fn format_millis(ms: i64) -> String {
    use chrono::{Local, TimeZone};
    match Local.timestamp_millis_opt(ms) {
        chrono::LocalResult::Single(datetime) => datetime.format("%Y-%m-%d %H:%M:%S").to_string(),
        _ => ms.to_string(),
    }
}

fn compare_order_values(left: Ordering) -> i64 {
    match left {
        Ordering::Less => -1,
        Ordering::Equal => 0,
        Ordering::Greater => 1,
    }
}

/// 与前端 `src/domain/queueSort.ts` 保持一致的排序规则。
fn compare_candidates(
    field: &str,
    direction: &str,
    left: &Candidate,
    right: &Candidate,
) -> Ordering {
    let sign: i64 = if direction == "desc" { -1 } else { 1 };
    match field {
        "added" => {
            if left.added_index != right.added_index {
                let order = left.added_index.cmp(&right.added_index);
                return if sign > 0 { order } else { order.reverse() };
            }
            natural_compare(&left.file_name, &right.file_name)
        }
        "modified" | "created" => {
            let (left_time, right_time) = if field == "modified" {
                (left.modified_at, right.modified_at)
            } else {
                (left.created_at, right.created_at)
            };
            match (left_time, right_time) {
                (None, None) => natural_compare(&left.file_name, &right.file_name),
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(left_value), Some(right_value)) => {
                    if left_value == right_value {
                        return natural_compare(&left.file_name, &right.file_name);
                    }
                    let order = if left_value < right_value {
                        Ordering::Less
                    } else {
                        Ordering::Greater
                    };
                    if sign > 0 {
                        order
                    } else {
                        order.reverse()
                    }
                }
            }
        }
        _ => {
            let order = natural_compare(&left.file_name, &right.file_name);
            let scaled = compare_order_values(order) * sign;
            if scaled < 0 {
                Ordering::Less
            } else if scaled > 0 {
                Ordering::Greater
            } else {
                // 同名文件按完整路径定序，保证结果可复现（与前端一致，不随方向反转）。
                natural_compare(&left.path, &right.path)
            }
        }
    }
}

fn sort_candidates(candidates: &mut [Candidate], field: &str, direction: &str) {
    candidates.sort_by(|left, right| compare_candidates(field, direction, left, right));
}

fn sort_basis_for(candidate: &Candidate, field: &str, direction: &str) -> String {
    let direction_label = if direction == "desc" {
        "降序"
    } else {
        "升序"
    };
    match field {
        "added" => format!("传入顺序第 {} 位", candidate.added_index + 1),
        "modified" => match candidate.modified_at {
            Some(ms) => format!("修改时间 {direction_label}：{}", format_millis(ms)),
            None => "修改时间未知（排在最后）".to_string(),
        },
        "created" => match candidate.created_at {
            Some(ms) => format!("创建时间 {direction_label}：{}", format_millis(ms)),
            None => "创建时间未知（排在最后）".to_string(),
        },
        _ => format!("文件名自然排序（{direction_label}）"),
    }
}

fn sort_description(field: &str, direction: &str, explicit: bool) -> String {
    if explicit {
        return "显式顺序（order 参数指定，忽略排序规则）".to_string();
    }
    let label = match field {
        "added" => "传入顺序",
        "modified" => "修改时间",
        "created" => "创建时间",
        _ => "文件名自然排序（与 Windows 资源管理器一致）",
    };
    let direction_label = if direction == "desc" {
        "降序"
    } else {
        "升序"
    };
    format!("{label} · {direction_label}")
}

fn kind_key(detect: &crate::documents::DocumentKind) -> &'static str {
    use crate::documents::DocumentKind::*;
    match detect {
        Pdf => "pdf",
        Image => "image",
        Text => "text",
        Markdown => "markdown",
        Word => "word",
        Excel => "excel",
        PowerPoint => "powerpoint",
        Unknown => "unknown",
    }
}

fn is_previewable_kind(detect: &crate::documents::DocumentKind) -> bool {
    use crate::documents::DocumentKind::*;
    matches!(detect, Pdf | Word | Excel | PowerPoint | Markdown)
}

#[derive(Debug)]
struct PreparedPlan {
    plan: PrintPlan,
    response: Value,
}

fn parse_string_list(value: &Value, key: &str) -> Result<Vec<String>, String> {
    let array = value
        .as_array()
        .ok_or_else(|| format!("{key} 必须是字符串数组"))?;
    let mut result = Vec::with_capacity(array.len());
    for entry in array {
        let text = entry
            .as_str()
            .ok_or_else(|| format!("{key} 的每一项都必须是字符串"))?
            .trim();
        if text.is_empty() {
            return Err(format!("{key} 不能包含空字符串"));
        }
        result.push(text.to_string());
    }
    Ok(result)
}

fn resolve_candidates(input_paths: &[String], issues: &mut Vec<PlanIssue>) -> Vec<Candidate> {
    let mut candidates: Vec<Candidate> = Vec::new();
    let mut seen: HashMap<String, ()> = HashMap::new();
    let mut added_index: usize = 0;

    for raw_path in input_paths {
        let trimmed = raw_path.trim().trim_matches('"');
        if trimmed.is_empty() {
            continue;
        }
        let path = Path::new(trimmed);
        if path.is_file() {
            if !is_supported_file(path) {
                push_issue(
                    issues,
                    "warning",
                    Some(trimmed),
                    format!("已跳过不支持打印的文件类型：{}", path.display()),
                );
                continue;
            }
            push_candidate(&mut candidates, &mut seen, path, &mut added_index);
            continue;
        }
        if path.is_dir() {
            let mut collected: Vec<String> = Vec::new();
            collect_path_argument(trimmed, &mut collected);
            if collected.is_empty() {
                push_issue(
                    issues,
                    "info",
                    Some(trimmed),
                    "文件夹内没有能力清单支持打印的文件",
                );
                continue;
            }
            for entry in collected {
                let entry_path = std::path::PathBuf::from(&entry);
                push_candidate(&mut candidates, &mut seen, &entry_path, &mut added_index);
            }
            continue;
        }
        push_issue(
            issues,
            "warning",
            Some(trimmed),
            "路径不存在或无法访问，已跳过",
        );
    }
    candidates
}

fn push_candidate(
    candidates: &mut Vec<Candidate>,
    seen: &mut HashMap<String, ()>,
    path: &Path,
    added_index: &mut usize,
) {
    let key = normalize_key(&path.to_string_lossy());
    if seen.contains_key(&key) {
        return;
    }
    seen.insert(key, ());
    let resolved = path
        .canonicalize()
        .map(|value| {
            let text = value.to_string_lossy().to_string();
            text.strip_prefix(r"\\?\")
                .map(str::to_string)
                .unwrap_or(text)
        })
        .unwrap_or_else(|_| path.to_string_lossy().to_string());
    let (modified_at, created_at) = file_times(Path::new(&resolved));
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| resolved.clone());
    candidates.push(Candidate {
        path: resolved,
        file_name,
        added_index: *added_index,
        modified_at,
        created_at,
    });
    *added_index += 1;
}

fn apply_explicit_order(
    candidates: &[Candidate],
    order: &[String],
) -> Result<Vec<Candidate>, String> {
    let mut ordered: Vec<Candidate> = Vec::with_capacity(candidates.len());
    let mut used: Vec<bool> = vec![false; candidates.len()];

    for entry in order {
        let trimmed = entry.trim().trim_matches('"');
        if trimmed.is_empty() {
            return Err("order 不能包含空字符串".to_string());
        }
        let entry_key = normalize_key(trimmed);
        let entry_lower = trimmed.to_lowercase();

        let mut matched_index: Option<usize> = None;
        for (index, candidate) in candidates.iter().enumerate() {
            if used[index] {
                continue;
            }
            if normalize_key(&candidate.path) == entry_key
                || candidate.path.eq_ignore_ascii_case(trimmed)
            {
                matched_index = Some(index);
                break;
            }
        }
        if matched_index.is_none() {
            let name_matches: Vec<usize> = candidates
                .iter()
                .enumerate()
                .filter(|(index, candidate)| {
                    !used[*index] && candidate.file_name.to_lowercase() == entry_lower
                })
                .map(|(index, _)| index)
                .collect();
            match name_matches.len() {
                0 => {
                    return Err(format!(
                        "order 中的条目无法匹配任何可打印文件：{trimmed}（请使用完整路径或文件名）"
                    ));
                }
                1 => matched_index = Some(name_matches[0]),
                _ => {
                    return Err(format!(
                        "order 中的文件名「{trimmed}」匹配到多个文件，请改用完整路径"
                    ));
                }
            }
        }
        let index = matched_index.expect("matched index should exist");
        used[index] = true;
        ordered.push(candidates[index].clone());
    }

    let missing: Vec<String> = candidates
        .iter()
        .enumerate()
        .filter(|(index, _)| !used[*index])
        .map(|(_, candidate)| candidate.file_name.clone())
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "order 未覆盖全部可打印文件，缺少：{}（order 必须恰好覆盖全部 {} 个文件一次）",
            missing.join("、"),
            candidates.len()
        ));
    }
    if ordered.len() != candidates.len() {
        return Err(format!(
            "order 条目数量（{}）与可打印文件数量（{}）不一致",
            ordered.len(),
            candidates.len()
        ));
    }
    Ok(ordered)
}

fn printer_summary(printer: &SystemPrinter) -> Value {
    json!({
        "name": printer.name,
        "portName": printer.port_name,
        "isDefault": printer.is_default,
        "state": printer.state,
        "color": printer.color,
        "duplex": printer.duplex,
        "paperSources": printer.paper_sources,
        "error": printer.error
    })
}

fn capability_label(support: &CapabilitySupport) -> &'static str {
    match support {
        CapabilitySupport::Supported => "支持",
        CapabilitySupport::Unsupported => "不支持",
        CapabilitySupport::Unknown => "未知",
    }
}

fn state_label(state: &PrinterOperationalState) -> &'static str {
    match state {
        PrinterOperationalState::Ready => "就绪",
        PrinterOperationalState::Offline => "离线",
        PrinterOperationalState::Error => "错误",
        PrinterOperationalState::Unknown => "未知",
    }
}

fn validate_printer_and_settings(
    printer: &SystemPrinter,
    settings: &SettingsPlan,
    mut issues: &mut Vec<PlanIssue>,
) {
    match printer.state {
        PrinterOperationalState::Offline => push_issue(
            &mut issues,
            "blocking",
            None,
            format!("打印机「{}」当前离线，无法打印", printer.name),
        ),
        PrinterOperationalState::Error => push_issue(
            &mut issues,
            "blocking",
            None,
            format!("打印机「{}」处于错误状态，无法打印", printer.name),
        ),
        PrinterOperationalState::Unknown => push_issue(
            &mut issues,
            "warning",
            None,
            format!("打印机「{}」状态未知，执行时可能失败", printer.name),
        ),
        PrinterOperationalState::Ready => {}
    }

    if let Some(error) = &printer.error {
        push_issue(
            &mut issues,
            "warning",
            None,
            format!("打印机驱动上报错误信息：{error}"),
        );
    }

    if settings.color_mode == "color" {
        match printer.color.support {
            CapabilitySupport::Unsupported => push_issue(
                &mut issues,
                "blocking",
                None,
                "当前打印机不支持彩色，已阻止静默降级；请把 settings.colorMode 改为 monochrome",
            ),
            CapabilitySupport::Unknown => push_issue(
                &mut issues,
                "warning",
                None,
                "打印机未报告彩色能力（未知），执行时以驱动行为为准",
            ),
            CapabilitySupport::Supported => {}
        }
    }

    if settings.sides_mode == "duplex" {
        match printer.duplex.support {
            CapabilitySupport::Unsupported => push_issue(
                &mut issues,
                "blocking",
                None,
                "当前打印机不支持双面，已阻止静默降级；请把 settings.sidesMode 改为 simplex",
            ),
            CapabilitySupport::Unknown => push_issue(
                &mut issues,
                "warning",
                None,
                "打印机未报告双面能力（未知），执行时以驱动行为为准",
            ),
            CapabilitySupport::Supported => {}
        }
    }

    if let Some(code) = settings.paper_source {
        let exists = printer
            .paper_sources
            .iter()
            .any(|source| source.code == code);
        if !exists {
            let available = if printer.paper_sources.is_empty() {
                "该打印机驱动未上报任何纸盒".to_string()
            } else {
                printer
                    .paper_sources
                    .iter()
                    .map(|source| format!("{}={}", source.code, source.name))
                    .collect::<Vec<_>>()
                    .join("、")
            };
            push_issue(
                &mut issues,
                "blocking",
                None,
                format!("当前打印机没有编号 {code} 的纸盒（可选：{available}）"),
            );
        }
    }

    if settings.page_range_mode == "all" && !settings.page_range_expression.is_empty() {
        push_issue(
            &mut issues,
            "info",
            None,
            "pageRangeMode=all，pageRangeExpression 被忽略",
        );
    }
}

fn validate_per_item(
    ordered: &[Candidate],
    settings: &SettingsPlan,
    probed: &[(String, String, bool, Result<DocumentProbeResult, String>)],
    mut issues: &mut Vec<PlanIssue>,
) {
    let custom_range = settings.page_range_mode == "custom";
    if custom_range {
        if settings.page_range_expression.is_empty() {
            push_issue(
                &mut issues,
                "blocking",
                None,
                "pageRangeMode=custom 但 pageRangeExpression 为空，请提供类似 1,3,5-8 的页码表达式",
            );
        } else if let Err(error) =
            parse_page_range_expression(&settings.page_range_expression, None)
        {
            push_issue(
                &mut issues,
                "blocking",
                None,
                format!("页码范围表达式无效：{error}"),
            );
        }
    }

    let excel_custom =
        settings.excel_scale_mode != "original" || settings.excel_orientation != "original";
    let has_excel = probed.iter().any(|(kind, _, _, _)| kind == "excel");
    if excel_custom && !has_excel {
        push_issue(
            &mut issues,
            "warning",
            None,
            "已指定 excelScaleMode/excelOrientation，但本次没有 Excel 文件，这些选项不会生效",
        );
    }

    let has_powerpoint = probed.iter().any(|(kind, _, _, _)| kind == "powerpoint");
    if settings.ppt_layout == "twoPerPage" {
        if !has_powerpoint {
            push_issue(
                &mut issues,
                "warning",
                None,
                "已指定 pptLayout=twoPerPage，但本次没有 PowerPoint 文件，该选项不会生效",
            );
        } else {
            push_issue(
                &mut issues,
                "info",
                None,
                "PowerPoint 讲义版面（twoPerPage，每页 2 张）固定使用「适合页面」缩放，pageScaleMode 对该文件不生效",
            );
        }
    }

    for ((path, kind, _, probe), candidate) in probed.iter().zip(ordered.iter()) {
        let file_label = candidate.file_name.as_str();
        match probe {
            Err(error) => {
                if crate::documents::pdf_load::is_password_error(error) {
                    push_issue(
                        &mut issues,
                        "blocking",
                        Some(path),
                        format!(
                            "「{file_label}」是加密 PDF，需要打开密码；MCP 当前不支持传递密码，请在应用界面打印或先解除密码"
                        ),
                    );
                } else {
                    push_issue(
                        &mut issues,
                        "warning",
                        Some(path),
                        format!("「{file_label}」文档信息探测失败：{error}（页数标记为未知）"),
                    );
                }
            }
            Ok(result) => {
                if custom_range {
                    if kind == "image" {
                        push_issue(
                            &mut issues,
                            "blocking",
                            Some(path),
                            format!("「{file_label}」是图片，图片不支持自定义页码范围，请使用 pageRangeMode=all"),
                        );
                    } else if result.page_range_supported == Some(false) {
                        push_issue(
                            &mut issues,
                            "blocking",
                            Some(path),
                            format!(
                                "「{file_label}」仅能读取页数，无法按自定义页码打印，请使用 pageRangeMode=all"
                            ),
                        );
                    } else if !settings.page_range_expression.trim().is_empty() {
                        if let Err(error) = parse_page_range_expression(
                            &settings.page_range_expression,
                            result.page_count,
                        ) {
                            push_issue(
                                &mut issues,
                                "blocking",
                                Some(path),
                                format!("「{file_label}」页码范围无效：{error}"),
                            );
                        }
                    }
                } else if result.page_range_supported == Some(false) {
                    push_issue(
                        &mut issues,
                        "info",
                        Some(path),
                        format!("「{file_label}」仅能读取页数，不能按自定义页码打印（当前使用全部页，不受影响）"),
                    );
                }
            }
        }
    }
}

fn escape_markdown_cell(value: &str) -> String {
    value.replace('|', "\\|").replace('\n', " ")
}

fn build_preview_markdown(
    plan_id: &str,
    token: &str,
    expires_at_ms: i64,
    user_request: Option<&str>,
    printer: &SystemPrinter,
    printer_is_explicit: bool,
    settings: &SettingsPlan,
    ordered: &[Candidate],
    items: &[PlanItem],
    issues: &[PlanIssue],
) -> String {
    let manifest = capabilities::manifest();
    let sort_fields = manifest["sortOptions"]["fields"]
        .as_array()
        .cloned()
        .unwrap_or_default();

    let mut preview = String::new();
    let _ = writeln!(preview, "# PrintAssist 打印预览（等待用户确认）");
    let _ = writeln!(preview);
    let _ = writeln!(
        preview,
        "> 本预览仅生成清单，尚未执行打印。必须由用户核对并明确确认后，才能调用 execute_print。"
    );
    let _ = writeln!(preview);
    let _ = writeln!(
        preview,
        "**用户需求回显（由调用方解析，请核对是否与您的表述一致）**：{}",
        user_request.unwrap_or("（调用方未提供 userRequest）")
    );
    let _ = writeln!(preview);

    let _ = writeln!(preview, "## 打印机");
    let _ = writeln!(preview, "- 名称：{}", printer.name);
    let _ = writeln!(
        preview,
        "- 来源：{}",
        if printer_is_explicit {
            "调用方指定"
        } else {
            "系统默认打印机"
        }
    );
    let _ = writeln!(preview, "- 状态：{}", state_label(&printer.state));
    let _ = writeln!(
        preview,
        "- 彩色能力：{} · 双面能力：{}",
        capability_label(&printer.color.support),
        capability_label(&printer.duplex.support)
    );
    if printer.paper_sources.is_empty() {
        let _ = writeln!(preview, "- 进纸盒：驱动未上报");
    } else {
        let sources = printer
            .paper_sources
            .iter()
            .map(|source| format!("{}={}", source.code, source.name))
            .collect::<Vec<_>>()
            .join("、");
        let _ = writeln!(preview, "- 进纸盒（编号=名称）：{sources}");
    }
    let _ = writeln!(preview);

    let _ = writeln!(preview, "## 打印设置");
    let _ = writeln!(
        preview,
        "- 色彩模式：{}",
        if settings.color_mode == "color" {
            "彩色"
        } else {
            "黑白（monochrome）"
        }
    );
    let sides_text = if settings.sides_mode == "duplex" {
        format!(
            "双面（{}）",
            if settings.flip_mode == "shortEdge" {
                "短边翻转"
            } else {
                "长边翻转"
            }
        )
    } else {
        "单面".to_string()
    };
    let _ = writeln!(preview, "- 单双面：{sides_text}");
    let _ = writeln!(preview, "- 份数：{}", settings.copies);
    let _ = writeln!(
        preview,
        "- 页码范围：{}",
        if settings.page_range_mode == "custom" {
            format!("自定义（{}）", settings.page_range_expression)
        } else {
            "全部页".to_string()
        }
    );
    let _ = writeln!(
        preview,
        "- 纸张来源：{}",
        settings
            .paper_source
            .map(|code| format!("纸盒编号 {code}"))
            .unwrap_or_else(|| "跟随打印机默认".to_string())
    );
    let _ = writeln!(
        preview,
        "- 页面缩放：{}",
        match settings.page_scale_mode.as_str() {
            "actual" => "实际大小",
            "shrink" => "仅缩小超幅页",
            _ => "适合页面",
        }
    );
    let _ = writeln!(
        preview,
        "- Excel：缩放 {} / 方向 {}",
        settings.excel_scale_mode, settings.excel_orientation
    );
    let _ = writeln!(preview, "- PowerPoint 版面：{}", settings.ppt_layout);
    let _ = writeln!(preview);

    let _ = writeln!(
        preview,
        "## 打印顺序对照（共 {} 项，按序号 1 → {} 依次打印）",
        items.len(),
        items.len()
    );
    let _ = writeln!(preview);
    let _ = writeln!(
        preview,
        "> 注意：Windows 资源管理器显示顺序可能与实际打印顺序不同，请以下表序号为准。"
    );
    let _ = writeln!(preview);
    let _ = writeln!(preview, "| 序号 | 文件名 | 类型 | 页数 | 排序依据 | 路径 |");
    let _ = writeln!(preview, "| ---: | --- | --- | ---: | --- | --- |");
    for item in items {
        let pages = item
            .page_count
            .map(|count| count.to_string())
            .unwrap_or_else(|| "未知".to_string());
        let _ = writeln!(
            preview,
            "| {} | {} | {} | {} | {} | {} |",
            item.index + 1,
            escape_markdown_cell(&item.file_name),
            item.kind_label,
            pages,
            escape_markdown_cell(&item.sort_basis),
            escape_markdown_cell(&item.path)
        );
    }
    let _ = writeln!(preview);

    let _ = writeln!(preview, "## 排序方式说明");
    let _ = writeln!(preview);
    let current_field = manifest["sortOptions"]["default"]["field"]
        .as_str()
        .unwrap_or("name");
    let _ = writeln!(
        preview,
        "本次顺序依据：{}。可用排序字段（sort.field）与效果：",
        items
            .first()
            .map(|item| item.sort_basis.clone())
            .unwrap_or_else(|| sort_description(current_field, "asc", false))
    );
    for field in &sort_fields {
        let _ = writeln!(
            preview,
            "- `{}`（{}）：{}",
            field["field"].as_str().unwrap_or_default(),
            field["label"].as_str().unwrap_or_default(),
            field["description"].as_str().unwrap_or_default()
        );
    }
    let _ = writeln!(
        preview,
        "- 方向 `sort.direction`：`asc`（升序）/ `desc`（降序）；修改/创建时间未知的项无论方向都排在最后，同名或同时间按文件名升序兜底。"
    );
    let _ = writeln!(
        preview,
        "- 如需指定任意顺序：调用 prepare_print 时传入 `order` 数组（文件名或完整路径，必须恰好覆盖全部 {} 个文件一次），将覆盖 sort。",
        items.len()
    );
    let _ = writeln!(preview);

    let _ = writeln!(preview, "## 不支持 / 不确定项");
    let _ = writeln!(preview);
    if issues.is_empty() {
        let _ = writeln!(preview, "无");
    } else {
        for issue in issues {
            let location = issue
                .path
                .as_ref()
                .map(|path| format!(" `{path}`"))
                .unwrap_or_default();
            let _ = writeln!(
                preview,
                "- [{}]{} {}",
                issue.severity, location, issue.message
            );
        }
    }
    let _ = writeln!(preview);

    let blocking = issues
        .iter()
        .filter(|issue| issue.severity == "blocking")
        .count();
    let _ = writeln!(preview, "## 确认与执行");
    let _ = writeln!(preview);
    let _ = writeln!(preview, "- planId：`{plan_id}`");
    let _ = writeln!(preview, "- confirmationToken：`{token}`");
    let _ = writeln!(
        preview,
        "- 有效期至：{}（{} 分钟内有效）",
        format_millis(expires_at_ms),
        capabilities::PLAN_TTL_SECONDS / 60
    );
    let _ = writeln!(
        preview,
        "- 阻断项数量：{blocking}{}",
        if blocking > 0 {
            "（存在阻断项时 execute_print 会拒绝执行，请先调整文件/设置或重新调用 prepare_print）"
        } else {
            ""
        }
    );
    let _ = writeln!(
        preview,
        "- 下一步：把以上预览完整展示给用户并请用户确认。用户确认无误后调用 `execute_print`（planId、confirmationToken、userConfirmed=true）。若用户要调整文件、顺序或设置，重新调用 `prepare_print` 并重新确认。"
    );
    let _ = writeln!(preview);
    // 让未使用的变量不产生警告（排序依据已在表格中呈现）。
    let _ = ordered;
    preview
}

fn next_plan_id(now_ms: i64) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let counter = COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
    format!("plan-{now_ms}-{counter}")
}

fn confirmation_token(plan_id: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in plan_id.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let mixed = hash ^ (hash >> 24);
    format!("{:06X}", mixed & 0x00FF_FFFF)
}

fn prepare_plan(arguments: &Value) -> Result<PreparedPlan, String> {
    let map = arguments
        .as_object()
        .ok_or_else(|| "参数必须是 JSON 对象".to_string())?;
    let allowed_keys = [
        "userRequest",
        "paths",
        "printerName",
        "sort",
        "order",
        "settings",
    ];
    if let Some(unknown) = map.keys().find(|key| !allowed_keys.contains(&key.as_str())) {
        return Err(format!(
            "未知参数「{unknown}」；可用参数：{}",
            allowed_keys.join("、")
        ));
    }

    let user_request = match map.get("userRequest") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(_) => return Err("userRequest 必须是字符串".to_string()),
    };

    let input_paths = parse_string_list(
        map.get("paths")
            .ok_or_else(|| "缺少必填参数 paths（文件或文件夹路径数组）".to_string())?,
        "paths",
    )?;
    if input_paths.is_empty() {
        return Err("paths 不能为空，请至少提供一个文件或文件夹路径".to_string());
    }

    let printer_name_input = match map.get("printerName") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if text.trim().is_empty() => None,
        Some(Value::String(text)) => Some(text.trim().to_string()),
        Some(_) => return Err("printerName 必须是字符串".to_string()),
    };

    let sort_input: Option<SortInput> = match map.get("sort") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            serde_json::from_value(value.clone())
                .map_err(|error| format!("sort 参数无效：{error}"))?,
        ),
    };

    let order_input: Option<Vec<String>> = match map.get("order") {
        None | Some(Value::Null) => None,
        Some(value) => Some(parse_string_list(value, "order")?),
    };

    let settings_input: Option<SettingsInput> = match map.get("settings") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            serde_json::from_value(value.clone())
                .map_err(|error| format!("settings 参数无效：{error}"))?,
        ),
    };

    let settings = resolve_settings(settings_input.as_ref())?;

    let manifest = capabilities::manifest();
    let sort_defaults = &manifest["sortOptions"]["default"];
    let sort_field = match sort_input.as_ref().and_then(|input| input.field.as_deref()) {
        Some(value) => value.to_string(),
        None => sort_defaults["field"]
            .as_str()
            .unwrap_or("name")
            .to_string(),
    };
    if !SORT_FIELDS.contains(&sort_field.as_str()) {
        return Err(format!(
            "sort.field 不支持取值「{sort_field}」，可选值：{}",
            SORT_FIELDS.join(" / ")
        ));
    }
    let sort_direction = match sort_input
        .as_ref()
        .and_then(|input| input.direction.as_deref())
    {
        Some(value) => match value {
            "asc" | "desc" => value.to_string(),
            other => {
                return Err(format!(
                    "sort.direction 不支持取值「{other}」，可选值：asc / desc"
                ));
            }
        },
        None => sort_defaults["direction"]
            .as_str()
            .unwrap_or("asc")
            .to_string(),
    };

    let mut issues: Vec<PlanIssue> = Vec::new();
    let mut candidates = resolve_candidates(&input_paths, &mut issues);
    if candidates.is_empty() {
        return Err(
            "没有找到可打印的支持格式文件：请检查 paths 是否存在且扩展名在能力清单支持范围内（可先调用 capabilities 查看）"
                .to_string(),
        );
    }

    let explicit_order = order_input.is_some();
    let ordered: Vec<Candidate> = if let Some(order) = order_input.as_ref() {
        apply_explicit_order(&candidates, order)?
    } else {
        sort_candidates(&mut candidates, &sort_field, &sort_direction);
        candidates
    };

    let all_paths: Vec<String> = ordered
        .iter()
        .map(|candidate| candidate.path.clone())
        .collect();
    commands::authorize_paths(&all_paths);

    let now = now_millis();
    let plan_id = next_plan_id(now);
    let token = confirmation_token(&plan_id);
    let expires_at_ms = now + (capabilities::PLAN_TTL_SECONDS as i64) * 1000;

    // 打印机解析。
    let system_printers = printers::list_system_printers_sync()
        .map_err(|error| format!("读取系统打印机列表失败：{error}"))?;
    let printer_is_explicit = printer_name_input.is_some();
    let printer = if let Some(name) = printer_name_input.as_ref() {
        system_printers
            .iter()
            .find(|printer| printer.name.eq_ignore_ascii_case(name))
            .cloned()
            .ok_or_else(|| {
                let available = system_printers
                    .iter()
                    .map(|printer| printer.name.clone())
                    .collect::<Vec<_>>()
                    .join("、");
                format!("找不到打印机「{name}」；系统可用打印机：{available}")
            })?
    } else {
        system_printers
            .iter()
            .find(|printer| printer.is_default)
            .cloned()
            .ok_or_else(|| {
                let available = system_printers
                    .iter()
                    .map(|printer| printer.name.clone())
                    .collect::<Vec<_>>()
                    .join("、");
                format!(
                    "系统没有设置默认打印机，请在 printerName 中指定目标打印机；系统可用打印机：{available}"
                )
            })?
    };

    validate_printer_and_settings(&printer, &settings, &mut issues);

    // 探测每个文件，生成预览条目。
    let mut probed: Vec<(String, String, bool, Result<DocumentProbeResult, String>)> = Vec::new();
    for candidate in &ordered {
        let detect = detect_document_kind(Path::new(&candidate.path));
        let probe = commands::probe_document_info_core(&candidate.path, None);
        probed.push((
            candidate.path.clone(),
            kind_key(&detect).to_string(),
            is_previewable_kind(&detect),
            probe,
        ));
    }
    validate_per_item(&ordered, &settings, &probed, &mut issues);

    let mut items: Vec<PlanItem> = Vec::with_capacity(ordered.len());
    for (index, ((path, kind, previewable, probe), candidate)) in
        probed.iter().zip(ordered.iter()).enumerate()
    {
        let (page_count, page_range_supported) = match probe {
            Ok(result) => (result.page_count, result.page_range_supported),
            Err(_) => (None, None),
        };
        let sort_basis = if explicit_order {
            format!("显式指定第 {} 位", index + 1)
        } else {
            sort_basis_for(candidate, &sort_field, &sort_direction)
        };
        items.push(PlanItem {
            index,
            queue_item_id: format!("mcp-{plan_id}-{index}"),
            path: path.clone(),
            file_name: candidate.file_name.clone(),
            kind: kind.clone(),
            kind_label: capabilities::kind_label(kind).to_string(),
            previewable: *previewable,
            page_count,
            page_range_supported,
            sort_basis,
        });
    }

    if commands::is_batch_busy() {
        push_issue(
            &mut issues,
            "warning",
            None,
            "当前已有打印批次在执行，execute_print 可能被拒绝，请等待当前批次结束后再确认执行",
        );
    }

    let preview = build_preview_markdown(
        &plan_id,
        &token,
        expires_at_ms,
        user_request.as_deref(),
        &printer,
        printer_is_explicit,
        &settings,
        &ordered,
        &items,
        &issues,
    );

    let blocking_count = issues
        .iter()
        .filter(|issue| issue.severity == "blocking")
        .count();
    let sort_meta = if explicit_order {
        json!({
            "mode": "explicit",
            "description": sort_description(&sort_field, &sort_direction, true)
        })
    } else {
        json!({
            "mode": "rule",
            "field": sort_field,
            "direction": sort_direction,
            "description": sort_description(&sort_field, &sort_direction, false)
        })
    };

    let response = json!({
        "planId": plan_id,
        "confirmationToken": token,
        "createdAt": now,
        "expiresAt": expires_at_ms,
        "expiresInSeconds": capabilities::PLAN_TTL_SECONDS,
        "confirmationRequired": true,
        "readyToExecute": blocking_count == 0,
        "blockingIssueCount": blocking_count,
        "preview": preview,
        "printer": printer_summary(&printer),
        "settings": settings,
        "sort": sort_meta,
        "items": items,
        "issues": issues,
        "availableSortFields": manifest["sortOptions"]["fields"],
        "capabilities": {
            "schemaVersion": manifest["schemaVersion"],
            "appVersion": manifest["app"]["version"]
        }
    });

    let plan = PrintPlan {
        id: plan_id,
        token,
        created_at_ms: now,
        expires_at_ms,
        user_request,
        printer_name: printer.name.clone(),
        settings,
        items,
        issues,
        preview,
    };

    Ok(PreparedPlan { plan, response })
}

fn tool_prepare_print(arguments: &Value) -> Result<Value, (i64, String)> {
    match prepare_plan(arguments) {
        Ok(prepared) => {
            let blocking_count = prepared
                .plan
                .issues
                .iter()
                .filter(|issue| issue.severity == "blocking")
                .count();
            let items_count = prepared.plan.items.len();
            let plan_id = prepared.plan.id.clone();
            let expires_at_ms = prepared.plan.expires_at_ms;
            if let Ok(mut plans) = plans_slot().lock() {
                prune_expired_plans(&mut plans, now_millis());
                plans.insert(plan_id.clone(), prepared.plan);
            } else {
                return tool_failure("内部计划存储不可用，无法生成预览".to_string());
            }
            crate::logging::info(
                "mcp",
                &format!(
                    "MCP 生成打印预览：{plan_id}，{items_count} 个文件，阻断项 {blocking_count} 个"
                ),
            );
            let text = prepared.response["preview"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            let _ = expires_at_ms;
            tool_success(text, prepared.response)
        }
        Err(message) => tool_failure(message),
    }
}

fn parse_execute_args(arguments: &Value) -> Result<(String, String, bool), String> {
    let map = arguments
        .as_object()
        .ok_or_else(|| "参数必须是 JSON 对象".to_string())?;
    let allowed = ["planId", "confirmationToken", "userConfirmed"];
    if let Some(unknown) = map.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(format!(
            "未知参数「{unknown}」；可用参数：{}",
            allowed.join("、")
        ));
    }
    let plan_id = map
        .get("planId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "缺少 planId（必须传入 prepare_print 返回的 planId）".to_string())?
        .to_string();
    let token = map
        .get("confirmationToken")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "缺少 confirmationToken（必须传入 prepare_print 返回的确认码）".to_string())?
        .to_string();
    let user_confirmed = map
        .get("userConfirmed")
        .and_then(Value::as_bool)
        .ok_or_else(|| "缺少 userConfirmed，且必须是布尔值".to_string())?;
    Ok((plan_id, token, user_confirmed))
}

fn execute_print_with(app: &AppHandle, arguments: &Value) -> Result<(String, Value), String> {
    let (plan_id, token, user_confirmed) = parse_execute_args(arguments)?;
    if !user_confirmed {
        return Err(
            "必须经用户二次确认后才能执行打印：请先把 prepare_print 返回的 preview 完整展示给用户并取得明确同意，再以 userConfirmed=true 调用 execute_print"
                .to_string(),
        );
    }

    let plan = {
        let mut plans = plans_slot()
            .lock()
            .map_err(|_| "内部计划存储不可用".to_string())?;
        let now = now_millis();
        prune_expired_plans(&mut plans, now);
        let Some(plan) = plans.get(&plan_id).cloned() else {
            return Err(
                "planId 不存在、已执行或已过期（预览 10 分钟有效）：请重新调用 prepare_print 生成新的预览"
                    .to_string(),
            );
        };
        if plan.expires_at_ms <= now {
            plans.remove(&plan_id);
            return Err("打印预览已过期：请重新调用 prepare_print 生成新的预览".to_string());
        }
        if plan.token != token {
            return Err(format!(
                "confirmationToken 与 planId「{plan_id}」不匹配：请使用该预览返回的 confirmationToken"
            ));
        }
        let blocking: Vec<&PlanIssue> = plan
            .issues
            .iter()
            .filter(|issue| issue.severity == "blocking")
            .collect();
        if !blocking.is_empty() {
            let details = blocking
                .iter()
                .map(|issue| format!("- {}", issue.message))
                .collect::<Vec<_>>()
                .join("\n");
            return Err(format!(
                "预览存在 {} 个阻断项，无法执行打印；请调整后重新调用 prepare_print：\n{details}",
                blocking.len()
            ));
        }
        if commands::is_batch_busy() {
            return Err(
                "已有打印批次在执行，请等待当前批次结束后再调用 execute_print（本预览计划仍保留）"
                    .to_string(),
            );
        }
        plans.remove(&plan_id);
        plan
    };

    let payload_items: Vec<PrintQueueItemPayload> = plan
        .items
        .iter()
        .map(|item| PrintQueueItemPayload {
            queue_item_id: item.queue_item_id.clone(),
            path: item.path.clone(),
            file_name: item.file_name.clone(),
            settings: plan.settings.to_payload(&plan.printer_name),
            allow_association_fallback: false,
            password: None,
        })
        .collect();

    crate::logging::info(
        "mcp",
        &format!(
            "MCP 执行打印：{}，{} 个文件，打印机：{}",
            plan.id,
            payload_items.len(),
            plan.printer_name
        ),
    );

    let outcome = tauri::async_runtime::block_on(commands::run_print_batch_core(
        app.clone(),
        PrintBatchRequest {
            items: payload_items,
        },
    ));

    match outcome {
        Ok(result) => {
            let mut text = format!(
                "打印批次完成（planId={}）：成功 {}，失败 {}，跳过 {}（共 {} 个文件）",
                plan.id,
                result.succeeded,
                result.failed,
                result.skipped,
                plan.items.len()
            );
            for item in &result.results {
                let status_label = match item.status.as_str() {
                    "succeeded" => "成功",
                    "skipped" => "跳过",
                    _ => "失败",
                };
                let _ = writeln!(
                    text,
                    "- [{}] {} {}{}",
                    status_label,
                    item.file_name,
                    item.path,
                    item.message
                        .as_ref()
                        .map(|message| format!("：{message}"))
                        .unwrap_or_default()
                );
            }
            let structured = json!({
                "planId": plan.id,
                "printerName": plan.printer_name,
                "executed": true,
                "result": result
            });
            Ok((text, structured))
        }
        Err(error) => {
            // 顶层执行失败（如批次任务异常）：把计划放回，便于用户重试同一份预览。
            if let Ok(mut plans) = plans_slot().lock() {
                if plan.expires_at_ms > now_millis() {
                    plans.insert(plan.id.clone(), plan);
                }
            }
            Err(format!("打印批次执行失败：{error}"))
        }
    }
}

fn tool_execute_print(app: &AppHandle, arguments: &Value) -> Result<Value, (i64, String)> {
    match execute_print_with(app, arguments) {
        Ok((text, structured)) => tool_success(text, structured),
        Err(message) => tool_failure(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(name: &str, path: &str, added_index: usize) -> Candidate {
        Candidate {
            path: path.to_string(),
            file_name: name.to_string(),
            added_index,
            modified_at: Some(added_index as i64 * 1000),
            created_at: None,
        }
    }

    #[test]
    fn sorts_by_name_with_natural_order_and_path_tiebreak() {
        let mut items = vec![
            candidate("10.pdf", r"C:\docs\10.pdf", 0),
            candidate("9.pdf", r"C:\docs\9.pdf", 1),
            candidate("001.pdf", r"C:\docs\001.pdf", 2),
        ];
        sort_candidates(&mut items, "name", "asc");
        let names: Vec<&str> = items.iter().map(|item| item.file_name.as_str()).collect();
        assert_eq!(names, vec!["001.pdf", "9.pdf", "10.pdf"]);
    }

    #[test]
    fn sorts_by_time_with_unknown_values_last_in_both_directions() {
        let mut items = vec![
            Candidate {
                path: "a".to_string(),
                file_name: "a.pdf".to_string(),
                added_index: 0,
                modified_at: None,
                created_at: None,
            },
            Candidate {
                path: "b".to_string(),
                file_name: "b.pdf".to_string(),
                added_index: 1,
                modified_at: Some(2000),
                created_at: None,
            },
            Candidate {
                path: "c".to_string(),
                file_name: "c.pdf".to_string(),
                added_index: 2,
                modified_at: Some(1000),
                created_at: None,
            },
        ];
        sort_candidates(&mut items, "modified", "asc");
        let asc: Vec<&str> = items.iter().map(|item| item.file_name.as_str()).collect();
        assert_eq!(asc, vec!["c.pdf", "b.pdf", "a.pdf"]);

        sort_candidates(&mut items, "modified", "desc");
        let desc: Vec<&str> = items.iter().map(|item| item.file_name.as_str()).collect();
        assert_eq!(desc, vec!["b.pdf", "c.pdf", "a.pdf"]);
    }

    #[test]
    fn explicit_order_requires_full_permutation() {
        let items = vec![
            candidate("a.pdf", r"C:\docs\a.pdf", 0),
            candidate("b.pdf", r"C:\docs\b.pdf", 1),
        ];
        let ordered =
            apply_explicit_order(&items, &["b.pdf".to_string(), r"C:\docs\a.pdf".to_string()])
                .expect("完整顺序应通过");
        assert_eq!(ordered[0].file_name, "b.pdf");
        assert_eq!(ordered[1].file_name, "a.pdf");

        let missing = apply_explicit_order(&items, &["b.pdf".to_string()]).unwrap_err();
        assert!(missing.contains("未覆盖全部可打印文件"));

        let unknown = apply_explicit_order(&items, &["z.pdf".to_string()]).unwrap_err();
        assert!(unknown.contains("无法匹配"));
    }

    #[test]
    fn rpc_lists_tools_and_handles_notifications() {
        let init = handle_rpc_with(
            &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
            |_, _| Err((-32601, "unused".to_string())),
        )
        .expect("initialize 应有响应");
        assert_eq!(
            init["result"]["protocolVersion"],
            Value::String(capabilities::MCP_PROTOCOL_VERSION.to_string())
        );

        let notification = handle_rpc_with(
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            |_, _| Err((-32601, "unused".to_string())),
        );
        assert!(notification.is_none());

        let list = handle_rpc_with(
            &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            |_, _| Err((-32601, "unused".to_string())),
        )
        .expect("tools/list 应有响应");
        let names: Vec<&str> = list["result"]["tools"]
            .as_array()
            .expect("tools array")
            .iter()
            .map(|tool| tool["name"].as_str().expect("tool name"))
            .collect();
        assert!(names.contains(&"probe"));
        assert!(names.contains(&"prepare_print"));
        assert!(names.contains(&"execute_print"));

        let unknown = handle_rpc_with(
            &json!({"jsonrpc":"2.0","id":3,"method":"no/such"}),
            |_, _| Err((-32601, "unused".to_string())),
        )
        .expect("未知方法应返回错误");
        assert_eq!(unknown["error"]["code"], -32601);
    }

    #[test]
    fn execute_requires_explicit_user_confirmation_and_valid_args() {
        let not_confirmed = parse_execute_args(&json!({
            "planId": "plan-1",
            "confirmationToken": "ABC123",
            "userConfirmed": false
        }))
        .expect("参数解析应通过");
        assert!(!not_confirmed.2);

        let missing_token = parse_execute_args(&json!({
            "planId": "plan-1",
            "userConfirmed": true
        }))
        .unwrap_err();
        assert!(missing_token.contains("confirmationToken"));

        let unknown_arg = parse_execute_args(&json!({
            "planId": "plan-1",
            "confirmationToken": "ABC123",
            "userConfirmed": true,
            "skip": true
        }))
        .unwrap_err();
        assert!(unknown_arg.contains("未知参数"));
    }

    #[test]
    fn rejects_unknown_prepare_arguments_instead_of_ignoring_them() {
        let error = prepare_plan(&json!({
            "paths": ["C:\\not-used.pdf"],
            "unknownSetting": true
        }))
        .expect_err("未知参数应报错");
        assert!(error.contains("未知参数"));
    }

    #[test]
    fn confirmation_token_is_stable_and_changes_with_plan_id() {
        let first = confirmation_token("plan-1");
        assert_eq!(first.len(), 6);
        assert_eq!(first, confirmation_token("plan-1"));
        assert_ne!(first, confirmation_token("plan-2"));
    }

    #[test]
    fn resolves_settings_from_manifest_defaults_and_validates_enums() {
        let defaults = resolve_settings(None).expect("默认设置应可解析");
        assert_eq!(defaults.color_mode, "monochrome");
        assert_eq!(defaults.sides_mode, "simplex");
        assert_eq!(defaults.copies, 1);

        let invalid = resolve_settings(Some(&SettingsInput {
            color_mode: Some("rainbow".to_string()),
            sides_mode: None,
            flip_mode: Some("longEdge".to_string()),
            copies: None,
            page_range_mode: None,
            page_range_expression: None,
            paper_source: None,
            page_scale_mode: None,
            excel_scale_mode: None,
            excel_orientation: None,
            ppt_layout: None,
        }))
        .unwrap_err();
        assert!(invalid.contains("colorMode"));
    }

    #[test]
    fn validates_port_range_and_persists_mcp_config() {
        assert!(validate_port(0).is_err());
        assert!(validate_port(80).is_err());
        assert!(validate_port(1023).is_err());
        assert_eq!(validate_port(1024).unwrap(), 1024);
        assert_eq!(validate_port(38471).unwrap(), 38471);
        assert_eq!(validate_port(65535).unwrap(), 65535);

        let dir = std::env::temp_dir().join(format!(
            "printassist-mcp-cfg-test-{}-{}",
            std::process::id(),
            now_millis()
        ));
        let path = dir.join(MCP_CONFIG_FILE_NAME);
        assert_eq!(load_config(&path), McpConfig::default());

        let custom = McpConfig {
            enabled: false,
            port: 41234,
        };
        save_config(&path, &custom).expect("配置应可保存");
        assert_eq!(load_config(&path), custom);

        fs::write(&path, r#"{"enabled":true,"port":80}"#).expect("写入测试文件");
        assert_eq!(
            load_config(&path),
            McpConfig {
                enabled: true,
                port: capabilities::MCP_DEFAULT_PORT
            }
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn friendly_bind_error_explains_port_conflict_in_chinese() {
        let in_use = std::io::Error::new(ErrorKind::AddrInUse, "address in use");
        let msg = friendly_bind_error(38471, &in_use);
        assert!(msg.contains("38471"));
        assert!(msg.contains("占用"));

        let denied = std::io::Error::new(ErrorKind::PermissionDenied, "permission denied");
        let msg2 = friendly_bind_error(38471, &denied);
        assert!(msg2.contains("权限"));
    }
}
