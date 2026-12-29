/**
 * 内置 MCP 服务的纯逻辑规则：端口校验、状态派生与运行时长格式化。
 *
 * 与 Rust 侧 `src-tauri/src/mcp.rs` 保持同一口径（1024–65535，默认 38471），
 * 下沉到 domain 层便于单测与能力诚实校验。
 */
import type { McpStatus } from '../api/nativeBridge';

export const MCP_DEFAULT_PORT = 38471;
export const MCP_MIN_PORT = 1024;
export const MCP_MAX_PORT = 65535;

export type McpViewState =
  | 'loading'
  | 'unavailable'
  | 'running'
  | 'stopped'
  | 'busy'
  | 'error';

export interface McpPortValidation {
  valid: boolean;
  port: number | null;
  error: string | null;
}

/** 校验用户输入的 MCP 端口号（仅允许 1024–65535 的纯整数）。 */
export function validateMcpPortInput(raw: string): McpPortValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, port: null, error: '请输入端口号' };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, port: null, error: '端口只能包含数字' };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < MCP_MIN_PORT || value > MCP_MAX_PORT) {
    return {
      valid: false,
      port: null,
      error: `端口需在 ${MCP_MIN_PORT}–${MCP_MAX_PORT} 之间`,
    };
  }
  return { valid: true, port: value, error: null };
}

/** 将后端状态与前端操作态收敛为界面展示状态。 */
export function resolveMcpViewState(
  status: McpStatus | null | undefined,
  busy: boolean,
): McpViewState {
  if (busy) return 'busy';
  if (status === undefined) return 'loading';
  if (status === null) return 'unavailable';
  if (status.running) return 'running';
  if (status.lastError) return 'error';
  return 'stopped';
}

/** 将启动时间戳（毫秒）格式化为紧凑中文运行时长。 */
export function formatMcpUptime(startedAt: number | null | undefined, nowMs = Date.now()): string | null {
  if (!startedAt || startedAt <= 0) return null;
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  if (elapsedSec < 60) return '刚刚启动';
  const totalMinutes = Math.floor(elapsedSec / 60);
  if (totalMinutes < 60) return `已运行 ${totalMinutes} 分钟`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remainMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remainMinutes > 0
      ? `已运行 ${totalHours} 小时 ${remainMinutes} 分钟`
      : `已运行 ${totalHours} 小时`;
  }
  const days = Math.floor(totalHours / 24);
  const remainHours = totalHours % 24;
  return remainHours > 0 ? `已运行 ${days} 天 ${remainHours} 小时` : `已运行 ${days} 天`;
}

/** 计算日志容量占用百分比（0–100），用于进度条展示。 */
export function formatUsagePercent(totalBytes: number, maxBytes: number): number {
  if (!Number.isFinite(totalBytes) || !Number.isFinite(maxBytes) || maxBytes <= 0 || totalBytes <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(2, Math.round((totalBytes / maxBytes) * 100)));
}
