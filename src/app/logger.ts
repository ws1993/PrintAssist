/**
 * 前端日志采集：把关键操作节点与错误批量上报给 Rust 侧落盘（`append_log_entries`）。
 *
 * 约定：
 * - 只记录关键节点与错误，不做逐条 debug 流水；
 * - 攒批（约 400ms）上报，失败时静默丢弃——日志绝不能影响打印业务；
 * - 浏览器预览（非 Tauri 运行时）下自动为空操作。
 */
import { appendLogEntries, type LogEntryPayload } from '../api/nativeBridge';

export type FrontendLogLevel = LogEntryPayload['level'];

const FLUSH_DELAY_MS = 400;
/** 单批上限，超出后丢弃最旧的条目，防止离线堆积。 */
const MAX_PENDING_ENTRIES = 100;
/** 单条 detail 的最大长度（后端还会再次截断）。 */
const MAX_DETAIL_LENGTH = 2000;

let pending: LogEntryPayload[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let globalHandlersInstalled = false;

/** 把任意异常转成可读的一行描述（含名称与堆栈）。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const stack = error.stack ? `\n${error.stack}` : '';
    return `${error.name}: ${error.message}${stack}`.slice(0, MAX_DETAIL_LENGTH);
  }
  if (typeof error === 'string') {
    return error.slice(0, MAX_DETAIL_LENGTH);
  }
  try {
    return JSON.stringify(error)?.slice(0, MAX_DETAIL_LENGTH) ?? String(error);
  } catch {
    return String(error).slice(0, MAX_DETAIL_LENGTH);
  }
}

function enqueue(entry: LogEntryPayload): void {
  if (pending.length >= MAX_PENDING_ENTRIES) {
    pending.shift();
  }
  pending.push(entry);
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushLogs();
    }, FLUSH_DELAY_MS);
  }
}

/** 立即把缓冲的日志上报给后端；失败静默忽略（日志不能影响业务）。 */
export async function flushLogs(): Promise<void> {
  if (pending.length === 0) return;
  const batch = pending;
  pending = [];
  try {
    await appendLogEntries(batch);
  } catch {
    // 日志写入失败不影响打印流程。
  }
}

export function logInfo(category: string, message: string, detail?: string): void {
  enqueue({
    level: 'info',
    category,
    message,
    detail: detail ? detail.slice(0, MAX_DETAIL_LENGTH) : undefined,
  });
}

export function logWarn(category: string, message: string, error?: unknown): void {
  enqueue({
    level: 'warn',
    category,
    message,
    detail: error === undefined ? undefined : describeError(error),
  });
}

export function logError(category: string, message: string, error?: unknown): void {
  enqueue({
    level: 'error',
    category,
    message,
    detail: error === undefined ? undefined : describeError(error),
  });
}

/** 测试用：清空缓冲与定时器。 */
export function resetLoggerForTests(): void {
  pending = [];
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  globalHandlersInstalled = false;
}

/** 安装全局兜底：未捕获的脚本错误与未处理的 Promise 拒绝都记入日志。 */
export function installGlobalErrorLogging(): void {
  if (globalHandlersInstalled || typeof window === 'undefined') return;
  globalHandlersInstalled = true;

  window.addEventListener('error', (event) => {
    const location = event.filename
      ? `${event.filename}:${event.lineno}:${event.colno}`
      : '';
    const stack = event.error instanceof Error ? event.error.stack ?? '' : '';
    const detail = [event.message, location, stack].filter(Boolean).join('\n');
    enqueue({
      level: 'error',
      category: 'frontend',
      message: '未捕获的脚本错误',
      detail: detail.slice(0, MAX_DETAIL_LENGTH) || undefined,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    enqueue({
      level: 'error',
      category: 'frontend',
      message: '未处理的 Promise 异常',
      detail: describeError(event.reason),
    });
  });

  // 页面隐藏/关闭前尽量把缓冲的日志冲出去。
  window.addEventListener('pagehide', () => {
    void flushLogs();
  });
}
