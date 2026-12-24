/**
 * 本地日志设置的纯数据与纯函数：保留时长档位、容量上限与展示格式。
 * 真正的写入、清理与导出在 Rust 侧（`src-tauri/src/logging`），这里只做前端展示与校验。
 */

/** 设置里提供的保留时长档位（天），与 Rust 侧 `RETENTION_OPTIONS_DAYS` 一致。 */
export const LOG_RETENTION_OPTIONS = [14, 30, 90, 180] as const;
export type LogRetentionDays = (typeof LOG_RETENTION_OPTIONS)[number];

/** 默认保留 30 天。 */
export const DEFAULT_LOG_RETENTION_DAYS: LogRetentionDays = 30;

/** 日志目录总占用上限：50 MB，超出后自动删除最旧的文件。 */
export const LOG_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/** 单个日志文件上限：4 MB，达到后新开分片。 */
export const LOG_MAX_FILE_BYTES = 4 * 1024 * 1024;

export function isLogRetentionDays(value: unknown): value is LogRetentionDays {
  return (
    typeof value === 'number' &&
    (LOG_RETENTION_OPTIONS as readonly number[]).includes(value)
  );
}

/** 把任意输入归一为合法档位；非法值回退默认 30 天。 */
export function normalizeLogRetentionDays(value: unknown): LogRetentionDays {
  return isLogRetentionDays(value) ? value : DEFAULT_LOG_RETENTION_DAYS;
}

/** 设置项文案：`14 天`、`30 天`…… */
export function describeLogRetention(days: number): string {
  return `${days} 天`;
}

/** 文件大小展示：`0 B` / `512 KB` / `1.2 MB`。 */
export function formatLogBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}
