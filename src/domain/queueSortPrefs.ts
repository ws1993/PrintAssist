import type { QueueSortDirection, QueueSortField, QueueSortRule } from './queueSort';

/** localStorage 键：队列排序偏好的持久化位置。 */
export const QUEUE_SORT_STORAGE_KEY = 'print-assist:queue-sort';

const SORT_FIELDS: QueueSortField[] = ['name', 'added', 'modified', 'created'];
const SORT_DIRECTIONS: QueueSortDirection[] = ['asc', 'desc'];

/**
 * 解析已保存的排序偏好；缺失、损坏或字段非法时返回 null，交由默认规则兜底。
 * 逐字段校验，避免旧版本或手改 localStorage 造出非法排序规则。
 */
export function parseStoredQueueSortRule(raw: string | null | undefined): QueueSortRule | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { field?: unknown; direction?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const { field, direction } = parsed;
    if (typeof field !== 'string' || typeof direction !== 'string') return null;
    if (!SORT_FIELDS.includes(field as QueueSortField)) return null;
    if (!SORT_DIRECTIONS.includes(direction as QueueSortDirection)) return null;
    return { field: field as QueueSortField, direction: direction as QueueSortDirection };
  } catch {
    return null;
  }
}

/** 序列化排序偏好；null 表示没有可保存的规则。 */
export function serializeQueueSortRule(rule: QueueSortRule | null): string | null {
  if (!rule) return null;
  return JSON.stringify({ field: rule.field, direction: rule.direction });
}
