//! 本地运行日志（面向问题定位，体积受控）。
//!
//! - 按天滚动：`printassist-YYYY-MM-DD.log`，单日超过单文件上限时续写到 `.1`、`.2` 分片；
//! - 保留时长可配（14 / 30 / 90 / 180 天，默认 30 天），过期文件在启动与写入时清理；
//! - 总量硬顶 50 MB：即使保留时长很长，也按时间从最旧的文件开始删除；
//! - 只记录关键操作节点与错误，不记录文档内容；文件名会以纯文本出现，便于定位问题。

pub mod zip;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use chrono::{DateTime, Duration as ChronoDuration, Local, NaiveDate};
use serde::{Deserialize, Serialize};
use tauri::Manager;

/// 设置里可选的保留时长（天）。30 天为默认值。
pub const RETENTION_OPTIONS_DAYS: [u32; 4] = [14, 30, 90, 180];
pub const DEFAULT_RETENTION_DAYS: u32 = 30;
/// 日志目录总占用上限。超过后从最旧的文件开始删除，保证不会无限增长。
pub const MAX_TOTAL_BYTES: u64 = 50 * 1024 * 1024;
/// 单个日志文件上限，达到后新开分片，避免单文件过大不便查看。
pub const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;

const LOG_FILE_PREFIX: &str = "printassist-";
const LOG_FILE_SUFFIX: &str = ".log";
const SETTINGS_FILE_NAME: &str = "settings.json";
/// 写入多少字节后顺带检查一次清理，避免每写一行都扫描目录。
const CLEANUP_WRITE_INTERVAL_BYTES: u64 = 512 * 1024;

const MAX_CATEGORY_LEN: usize = 32;
const MAX_MESSAGE_LEN: usize = 400;
const MAX_DETAIL_LEN: usize = 4000;
const MAX_ENTRIES_PER_BATCH: usize = 200;

/// 返回给前端的日志状态（保留时长档位、占用与目录）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogStatus {
    pub retention_days: u32,
    pub retention_options: Vec<u32>,
    pub total_bytes: u64,
    pub max_total_bytes: u64,
    pub max_file_bytes: u64,
    pub file_count: u32,
    pub directory: String,
}

/// 前端上报的一条日志。缺字段容忍为空，由写入侧补齐与校验。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LogEntryInput {
    pub level: Option<String>,
    pub category: Option<String>,
    pub message: Option<String>,
    pub detail: Option<String>,
}

struct LoggerState {
    retention_days: u32,
    current_date: Option<NaiveDate>,
    current_part: u32,
    current_file_len: u64,
    bytes_since_cleanup: u64,
}

struct Logger {
    dir: PathBuf,
    max_file_bytes: u64,
    max_total_bytes: u64,
    state: Mutex<LoggerState>,
}

#[derive(Debug, Clone)]
struct LogFile {
    path: PathBuf,
    date: NaiveDate,
    part: u32,
    size: u64,
}

fn log_file_name(date: NaiveDate, part: u32) -> String {
    if part == 0 {
        format!(
            "{}{}{}",
            LOG_FILE_PREFIX,
            date.format("%Y-%m-%d"),
            LOG_FILE_SUFFIX
        )
    } else {
        format!(
            "{}{}.{}{}",
            LOG_FILE_PREFIX,
            date.format("%Y-%m-%d"),
            part,
            LOG_FILE_SUFFIX
        )
    }
}

/// 解析 `printassist-YYYY-MM-DD.log` / `printassist-YYYY-MM-DD.<part>.log`。
/// 其它文件返回 `None`，清理时一律不碰。
fn parse_log_file_name(name: &str) -> Option<(NaiveDate, u32)> {
    let core = name
        .strip_prefix(LOG_FILE_PREFIX)?
        .strip_suffix(LOG_FILE_SUFFIX)?;
    let mut split = core.splitn(2, '.');
    let date_part = split.next()?;
    let date = NaiveDate::parse_from_str(date_part, "%Y-%m-%d").ok()?;
    let part = match split.next() {
        None => 0,
        Some(rest) => rest.parse::<u32>().ok()?,
    };
    Some((date, part))
}

fn list_log_files(dir: &Path) -> Vec<LogFile> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        let Some((date, part)) = parse_log_file_name(name) else {
            continue;
        };
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        files.push(LogFile {
            path: entry.path(),
            date,
            part,
            size: metadata.len(),
        });
    }
    files.sort_by_key(|file| (file.date, file.part));
    files
}

/// 计算需要删除的日志文件：先清过期，再从最旧的文件开始删到总量不超上限。
/// `files` 必须按 (date, part) 升序排列（[`list_log_files`] 已保证）。
/// 最新的一个分片始终保留，避免把正在写入的内容删掉。
fn plan_cleanup(
    files: &[LogFile],
    today: NaiveDate,
    retention_days: u32,
    max_total_bytes: u64,
) -> Vec<PathBuf> {
    let cutoff = today - ChronoDuration::days(retention_days as i64);
    let mut deletions: Vec<PathBuf> = Vec::new();
    let mut kept: Vec<&LogFile> = Vec::new();
    for file in files {
        if file.date < cutoff {
            deletions.push(file.path.clone());
        } else {
            kept.push(file);
        }
    }
    let mut total: u64 = kept.iter().map(|file| file.size).sum();
    let trimmable = kept.len().saturating_sub(1);
    for file in kept.iter().take(trimmable) {
        if total <= max_total_bytes {
            break;
        }
        deletions.push(file.path.clone());
        total = total.saturating_sub(file.size);
    }
    deletions
}

fn read_retention_days(dir: &Path) -> Option<u32> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct StoredSettings {
        #[serde(default)]
        retention_days: Option<u32>,
    }
    let raw = fs::read_to_string(dir.join(SETTINGS_FILE_NAME)).ok()?;
    let parsed: StoredSettings = serde_json::from_str(&raw).ok()?;
    parsed
        .retention_days
        .filter(|days| RETENTION_OPTIONS_DAYS.contains(days))
}

fn write_retention_days(dir: &Path, days: u32) -> Result<(), String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct StoredSettings {
        retention_days: u32,
    }
    let body = serde_json::to_string_pretty(&StoredSettings {
        retention_days: days,
    })
    .map_err(|error| format!("序列化日志设置失败：{error}"))?;
    fs::create_dir_all(dir).map_err(|error| format!("创建日志目录失败：{error}"))?;
    fs::write(dir.join(SETTINGS_FILE_NAME), body)
        .map_err(|error| format!("保存日志设置失败：{error}"))
}

/// 单条日志压成一行：换行转义为字面量 `\n`，过长截断，避免单条大对象撑爆文件。
fn sanitize(value: &str, max_len: usize) -> String {
    let mut result = String::new();
    let mut count = 0_usize;
    for ch in value.chars() {
        if count >= max_len {
            result.push('…');
            break;
        }
        match ch {
            '\r' => {}
            '\n' => result.push_str("\\n"),
            '\t' => result.push(' '),
            other => result.push(other),
        }
        count += 1;
    }
    result
}

fn normalize_level(level: Option<&str>) -> &'static str {
    match level {
        Some("error") => "error",
        Some("warn") => "warn",
        _ => "info",
    }
}

fn format_line(
    now: &DateTime<Local>,
    level: &str,
    category: &str,
    message: &str,
    detail: Option<&str>,
) -> String {
    let level_tag = match level {
        "error" => "ERROR",
        "warn" => "WARN",
        _ => "INFO",
    };
    let category = if category.trim().is_empty() {
        "app".to_string()
    } else {
        sanitize(category.trim(), MAX_CATEGORY_LEN)
    };
    let mut line = format!(
        "{} [{}] [{}] {}",
        now.format("%Y-%m-%d %H:%M:%S%.3f"),
        level_tag,
        category,
        sanitize(message, MAX_MESSAGE_LEN)
    );
    if let Some(detail) = detail {
        let detail = sanitize(detail, MAX_DETAIL_LEN);
        if !detail.is_empty() {
            line.push_str(" | ");
            line.push_str(&detail);
        }
    }
    line.push_str("\r\n");
    line
}

/// 当天已有的最大分片及其大小，重启后从它继续写，避免覆盖旧内容。
fn latest_part_for_date(dir: &Path, date: NaiveDate) -> (u32, u64) {
    let mut part = 0_u32;
    let mut len = 0_u64;
    for file in list_log_files(dir) {
        if file.date == date && file.part >= part {
            part = file.part;
            len = file.size;
        }
    }
    (part, len)
}

impl Logger {
    fn open(dir: &Path, max_file_bytes: u64, max_total_bytes: u64) -> std::io::Result<Self> {
        fs::create_dir_all(dir)?;
        let retention_days = read_retention_days(dir).unwrap_or(DEFAULT_RETENTION_DAYS);
        let logger = Self {
            dir: dir.to_path_buf(),
            max_file_bytes,
            max_total_bytes,
            state: Mutex::new(LoggerState {
                retention_days,
                current_date: None,
                current_part: 0,
                current_file_len: 0,
                bytes_since_cleanup: 0,
            }),
        };
        logger.cleanup(Local::now().date_naive());
        Ok(logger)
    }

    fn lock_state(&self) -> MutexGuard<'_, LoggerState> {
        match self.state.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    fn cleanup(&self, today: NaiveDate) {
        let mut state = self.lock_state();
        self.cleanup_locked(&mut state, today);
    }

    fn cleanup_locked(&self, state: &mut LoggerState, today: NaiveDate) {
        let files = list_log_files(&self.dir);
        let deletions = plan_cleanup(&files, today, state.retention_days, self.max_total_bytes);
        if deletions.is_empty() {
            state.bytes_since_cleanup = 0;
            return;
        }
        let current_path = state
            .current_date
            .map(|date| self.dir.join(log_file_name(date, state.current_part)));
        for path in &deletions {
            let _ = fs::remove_file(path);
            if current_path.as_deref() == Some(path.as_path()) {
                // 极端情况下当前分片也被回收：下次写入重新扫描当天分片。
                state.current_date = None;
                state.current_part = 0;
                state.current_file_len = 0;
            }
        }
        state.bytes_since_cleanup = 0;
    }

    fn write_entry(&self, level: &str, category: &str, message: &str, detail: Option<&str>) {
        let now = Local::now();
        let date = now.date_naive();
        let line = format_line(&now, level, category, message, detail);
        let line_len = line.len() as u64;

        let mut state = self.lock_state();

        // 跨天或首次写入：接续当天已有分片。
        if state.current_date != Some(date) {
            let (part, len) = latest_part_for_date(&self.dir, date);
            state.current_date = Some(date);
            state.current_part = part;
            state.current_file_len = len;
        }

        // 当前分片写不下：新开分片，单文件不会无限增长（单行本身超过上限时单独占一个分片）。
        if state.current_file_len > 0 && state.current_file_len + line_len > self.max_file_bytes {
            state.current_part += 1;
            state.current_file_len = 0;
        }

        let path = self.dir.join(log_file_name(date, state.current_part));
        let mut wrote = false;
        for attempt in 0..2 {
            if attempt == 1 {
                // 目录可能被外部清理过，重建后再试一次。
                let _ = fs::create_dir_all(&self.dir);
            }
            let result = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
                .and_then(|mut file| file.write_all(line.as_bytes()));
            if result.is_ok() {
                wrote = true;
                break;
            }
        }

        if wrote {
            state.current_file_len += line_len;
            state.bytes_since_cleanup += line_len;
            if state.bytes_since_cleanup >= CLEANUP_WRITE_INTERVAL_BYTES {
                self.cleanup_locked(&mut state, date);
            }
        }
        // 写失败则放弃这条日志：日志不能影响业务。
    }

    fn status(&self) -> LogStatus {
        let files = list_log_files(&self.dir);
        let total_bytes = files.iter().map(|file| file.size).sum();
        LogStatus {
            retention_days: self.lock_state().retention_days,
            retention_options: RETENTION_OPTIONS_DAYS.to_vec(),
            total_bytes,
            max_total_bytes: self.max_total_bytes,
            max_file_bytes: self.max_file_bytes,
            file_count: files.len() as u32,
            directory: self.dir.to_string_lossy().to_string(),
        }
    }

    fn set_retention_days(&self, days: u32) -> Result<(), String> {
        write_retention_days(&self.dir, days)?;
        let mut state = self.lock_state();
        state.retention_days = days;
        self.cleanup_locked(&mut state, Local::now().date_naive());
        Ok(())
    }

    fn export_zip(&self, dest: &Path, app_version: &str) -> Result<u64, String> {
        let files = list_log_files(&self.dir);
        let mut entries: Vec<(String, Vec<u8>)> = Vec::with_capacity(files.len() + 1);
        for file in &files {
            let Some(name) = file.path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if let Ok(data) = fs::read(&file.path) {
                entries.push((name.to_string(), data));
            }
        }

        let retention_days = self.lock_state().retention_days;
        let mut diagnostics = String::new();
        diagnostics.push_str("PrintAssist 日志包\r\n");
        diagnostics.push_str(&format!(
            "导出时间：{}\r\n",
            Local::now().format("%Y-%m-%d %H:%M:%S")
        ));
        diagnostics.push_str(&format!("应用版本：v{app_version}\r\n"));
        diagnostics.push_str(&format!(
            "系统：{} / {}\r\n",
            std::env::consts::OS,
            std::env::consts::ARCH
        ));
        diagnostics.push_str(&format!("日志保留时长设置：{retention_days} 天\r\n"));
        diagnostics.push_str(&format!(
            "日志总量上限：{} MB（超出后自动删除最旧的记录）\r\n",
            self.max_total_bytes / (1024 * 1024)
        ));
        diagnostics.push_str(&format!("包含日志文件：{} 个\r\n", entries.len()));
        diagnostics.push_str(
            "说明：日志只记录关键操作节点与错误信息，不包含文档内容；文件名会以纯文本出现。\r\n",
        );
        entries.push(("diagnostics.txt".to_string(), diagnostics.into_bytes()));

        let archive =
            zip::build_zip(&entries).map_err(|error| format!("生成日志包失败：{error}"))?;
        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|error| format!("创建导出目录失败：{error}"))?;
            }
        }
        fs::write(dest, &archive).map_err(|error| format!("写入日志包失败：{error}"))?;
        Ok(archive.len() as u64)
    }
}

static GLOBAL_LOGGER: OnceLock<Logger> = OnceLock::new();

fn logger() -> Option<&'static Logger> {
    GLOBAL_LOGGER.get()
}

/// 应用可执行文件所在目录下的 `logs`：日志跟随安装路径（装在哪，日志就在哪）。
fn exe_logs_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()?
        .parent()
        .map(|dir| dir.join("logs"))
}

/// 判断目录是否可创建并写入：安装到 Program Files 时普通用户没有写权限，需要回退。
fn directory_is_writable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(".write-test-{}", std::process::id()));
    let writable = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&probe)
        .and_then(|mut file| file.write_all(b"ok"))
        .is_ok();
    let _ = fs::remove_file(&probe);
    writable
}

/// 旧版本日志目录 → 新目录：搬走日志文件与设置；目标已有同名文件时跳过，
/// 其它无关文件一律不碰。
fn migrate_legacy_logs(from: &Path, to: &Path) {
    if from == to || !from.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(from) else {
        return;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        let is_ours = name == SETTINGS_FILE_NAME || parse_log_file_name(name).is_some();
        if !is_ours {
            continue;
        }
        let target = to.join(&file_name);
        if target.exists() {
            continue;
        }
        if fs::rename(entry.path(), &target).is_err() && fs::copy(entry.path(), &target).is_ok() {
            let _ = fs::remove_file(entry.path());
        }
    }
    // 旧目录搬空后顺手移除；仍有其它文件时保留。
    let _ = fs::remove_dir(from);
}

/// 日志目录解析：优先跟随安装目录（可执行文件旁的 `logs`），安装目录不可写时
/// 回退到用户数据目录（`%LOCALAPPDATA%\<identifier>\logs`）。
fn resolve_log_dir(app: &tauri::AppHandle) -> PathBuf {
    let fallback_dir = app
        .path()
        .app_log_dir()
        .or_else(|_| app.path().app_local_data_dir().map(|dir| dir.join("logs")))
        .unwrap_or_else(|_| std::env::temp_dir().join("PrintAssistLogs"));
    if let Some(exe_logs) = exe_logs_dir() {
        if directory_is_writable(&exe_logs) {
            migrate_legacy_logs(&fallback_dir, &exe_logs);
            return exe_logs;
        }
    }
    fallback_dir
}

/// 在应用启动时初始化日志目录（安装目录旁的 `logs`，不可写时回退到用户数据目录）。
pub fn init(app: &tauri::AppHandle) -> Option<PathBuf> {
    let dir = resolve_log_dir(app);
    let logger = Logger::open(&dir, MAX_FILE_BYTES, MAX_TOTAL_BYTES).ok()?;
    let _ = GLOBAL_LOGGER.set(logger);
    info(
        "app",
        &format!(
            "应用启动 v{}（日志目录：{}）",
            env!("CARGO_PKG_VERSION"),
            dir.display()
        ),
    );
    Some(dir)
}

pub fn info(category: &str, message: &str) {
    log_with_detail("info", category, message, None);
}

pub fn warn(category: &str, message: &str) {
    log_with_detail("warn", category, message, None);
}

pub fn error(category: &str, message: &str) {
    log_with_detail("error", category, message, None);
}

pub fn log_with_detail(level: &str, category: &str, message: &str, detail: Option<&str>) {
    if let Some(logger) = logger() {
        logger.write_entry(level, category, message, detail);
    }
}

/// 前端批量上报的日志。日志未初始化或字段不合法时静默丢弃，不影响业务。
pub fn append_entries(entries: Vec<LogEntryInput>) -> Result<(), String> {
    let Some(logger) = logger() else {
        return Ok(());
    };
    for entry in entries.into_iter().take(MAX_ENTRIES_PER_BATCH) {
        let message = entry.message.unwrap_or_default();
        if message.trim().is_empty() {
            continue;
        }
        let level = normalize_level(entry.level.as_deref());
        let category = entry.category.unwrap_or_default();
        logger.write_entry(
            level,
            category.trim(),
            message.trim(),
            entry.detail.as_deref(),
        );
    }
    Ok(())
}

pub fn status() -> Result<LogStatus, String> {
    let logger = logger().ok_or_else(|| "日志尚未初始化".to_string())?;
    Ok(logger.status())
}

pub fn set_retention_days(days: u32) -> Result<LogStatus, String> {
    if !RETENTION_OPTIONS_DAYS.contains(&days) {
        return Err(format!("不支持的日志保留时长：{days} 天"));
    }
    let logger = logger().ok_or_else(|| "日志尚未初始化".to_string())?;
    logger.set_retention_days(days)?;
    info("log", &format!("日志保留时长已设为 {days} 天"));
    Ok(logger.status())
}

pub fn export_zip(dest: &Path, app_version: &str) -> Result<u64, String> {
    let logger = logger().ok_or_else(|| "日志尚未初始化".to_string())?;
    logger.export_zip(dest, app_version)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "printassist-log-{tag}-{}-{}",
            std::process::id(),
            Local::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn date(value: &str) -> NaiveDate {
        NaiveDate::parse_from_str(value, "%Y-%m-%d").expect("parse date")
    }

    fn seed(dir: &Path, day: &str, part: u32, size: usize) -> PathBuf {
        let path = dir.join(log_file_name(date(day), part));
        fs::write(&path, vec![b'x'; size]).expect("seed log file");
        path
    }

    #[test]
    fn parses_only_own_log_file_names() {
        assert_eq!(
            parse_log_file_name("printassist-2026-06-01.log"),
            Some((date("2026-06-01"), 0))
        );
        assert_eq!(
            parse_log_file_name("printassist-2026-06-01.3.log"),
            Some((date("2026-06-01"), 3))
        );
        assert_eq!(parse_log_file_name("printassist-2026-06-01.txt"), None);
        assert_eq!(parse_log_file_name("settings.json"), None);
        assert_eq!(parse_log_file_name("other-2026-06-01.log"), None);
        assert_eq!(parse_log_file_name("printassist-2026-06-01.x.log"), None);
    }

    #[test]
    fn cleanup_removes_files_older_than_retention_and_keeps_boundary() {
        let dir = temp_dir("retention");
        let expired = seed(&dir, "2026-05-01", 0, 10);
        let boundary = seed(&dir, "2026-05-02", 0, 10);
        let today_file = seed(&dir, "2026-06-01", 0, 10);
        // 非日志文件绝不能被误删
        let unrelated = dir.join("settings.json");
        fs::write(&unrelated, b"{}").expect("write settings");

        let files = list_log_files(&dir);
        let deletions = plan_cleanup(&files, date("2026-06-01"), 30, MAX_TOTAL_BYTES);
        assert_eq!(deletions, vec![expired.clone()]);
        assert!(boundary.exists(), "刚好满 30 天的文件应保留");
        assert!(today_file.exists());
        assert!(unrelated.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_trims_oldest_files_when_total_exceeds_limit() {
        let dir = temp_dir("oversize");
        let day1 = seed(&dir, "2026-05-30", 0, 40);
        let day2 = seed(&dir, "2026-05-31", 0, 40);
        let day2_part1 = seed(&dir, "2026-05-31", 1, 40);
        let today = seed(&dir, "2026-06-01", 0, 40);

        let files = list_log_files(&dir);
        let deletions = plan_cleanup(&files, date("2026-06-01"), 180, 100);
        assert_eq!(deletions, vec![day1.clone(), day2.clone()]);
        assert!(day2_part1.exists());
        assert!(today.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_never_deletes_newest_file_even_if_it_alone_exceeds_limit() {
        let dir = temp_dir("single");
        let today = seed(&dir, "2026-06-01", 0, 200);
        let files = list_log_files(&dir);
        let deletions = plan_cleanup(&files, date("2026-06-01"), 30, 100);
        // 仅剩一个最新文件时即使超过上限也保留（单文件本身受 4MB 分片约束）。
        assert!(deletions.is_empty());
        assert!(today.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_rotates_into_new_part_after_file_limit() {
        let dir = temp_dir("rotate");
        let logger = Logger::open(&dir, 64, 1024 * 1024).expect("open logger");
        let long_message = "x".repeat(50);
        for _ in 0..4 {
            logger.write_entry("info", "test", &long_message, None);
        }
        let files = list_log_files(&dir);
        // 每条日志本身超过 64 字节上限，因此每条各自占一个分片
        assert!(
            files.len() == 4,
            "超过单文件上限应新开分片，实际 {} 个",
            files.len()
        );
        let today = Local::now().date_naive().format("%Y-%m-%d").to_string();
        assert!(files
            .iter()
            .all(|file| file.date == date(&today) && file.size > 64 && file.size < 200));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_uses_single_line_format_and_cleans_expired_on_open() {
        let dir = temp_dir("total");
        seed(&dir, "2020-01-01", 0, 64);
        let logger = Logger::open(&dir, 1024 * 1024, MAX_TOTAL_BYTES).expect("open logger");
        assert!(
            !dir.join(log_file_name(date("2020-01-01"), 0)).exists(),
            "启动时应清掉过期日志"
        );
        logger.write_entry("error", "test", "第一行", Some("细节\n第二行"));
        let files = list_log_files(&dir);
        assert_eq!(files.len(), 1);
        let content = fs::read_to_string(&files[0].path).expect("read log");
        assert!(content.contains("[ERROR] [test] 第一行 | 细节\\n第二行"));
        assert!(content.ends_with("\r\n"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn retention_setting_is_validated_and_persisted() {
        let dir = temp_dir("setting");
        let logger = Logger::open(&dir, MAX_FILE_BYTES, MAX_TOTAL_BYTES).expect("open logger");
        assert_eq!(logger.status().retention_days, 30, "默认保留 30 天");
        assert_eq!(
            logger.status().retention_options,
            vec![14, 30, 90, 180],
            "档位与产品约定一致"
        );

        logger.set_retention_days(14).expect("set retention");
        assert_eq!(read_retention_days(&dir), Some(14));

        // 重新打开时读取持久化的设置
        let reopened = Logger::open(&dir, MAX_FILE_BYTES, MAX_TOTAL_BYTES).expect("reopen");
        assert_eq!(reopened.status().retention_days, 14);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_zip_contains_logs_and_diagnostics() {
        let dir = temp_dir("export");
        let logger = Logger::open(&dir, MAX_FILE_BYTES, MAX_TOTAL_BYTES).expect("open logger");
        logger.write_entry("info", "test", "导出测试", None);
        let dest = dir.join("bundle.zip");
        let size = logger.export_zip(&dest, "9.9.9").expect("export");
        assert!(size > 0);
        let bytes = fs::read(&dest).expect("read zip");
        // 末尾是 EOCD 签名，说明归档闭合
        let tail = &bytes[bytes.len() - 22..];
        assert_eq!(&tail[..4], &[0x50, 0x4b, 0x05, 0x06]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn directory_writability_detects_unusable_paths() {
        let dir = temp_dir("writable");
        assert!(directory_is_writable(&dir.join("logs")));
        // 普通文件占位导致子目录无法创建 → 视为不可写（对应 Program Files 回退场景）
        let blocker = dir.join("blocker");
        fs::write(&blocker, b"x").expect("write blocker");
        assert!(!directory_is_writable(&blocker.join("logs")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_logs_are_migrated_without_touching_other_files() {
        let root = temp_dir("migrate");
        let old = root.join("old");
        let new = root.join("new");
        fs::create_dir_all(&old).expect("create old dir");
        fs::create_dir_all(&new).expect("create new dir");
        fs::write(old.join("printassist-2026-06-01.log"), b"old log").expect("seed old log");
        fs::write(old.join("settings.json"), br#"{"retentionDays":90}"#).expect("seed settings");
        fs::write(old.join("unrelated.txt"), b"keep").expect("seed unrelated");
        fs::write(new.join("printassist-2026-06-01.log"), b"newer log").expect("seed new log");

        migrate_legacy_logs(&old, &new);

        // 设置迁移成功，且旧位置的设置已移走
        assert_eq!(
            fs::read_to_string(new.join("settings.json")).expect("read migrated settings"),
            "{\"retentionDays\":90}"
        );
        assert!(!old.join("settings.json").exists());
        // 目标已有同名日志时不覆盖
        assert_eq!(
            fs::read(new.join("printassist-2026-06-01.log")).expect("read new log"),
            b"newer log"
        );
        // 无关文件保留，旧目录也保留
        assert!(old.join("unrelated.txt").exists());
        assert!(old.is_dir());
        let _ = fs::remove_dir_all(&root);
    }
}
