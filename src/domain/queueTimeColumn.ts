import type { QueueSortField, QueueSortRule } from './queueSort';

/** 时间列展示的时间字段；名称排序时没有时间列。 */
export type QueueTimeField = 'modified' | 'created';

/**
 * 是否展示时间列：只在用户按时间排序时展开，
 * 其余排序下折成 0 宽度轨道，给文件名/路径让出空间。
 */
export function shouldShowQueueTimeColumn(rule: QueueSortRule | null): boolean {
  return resolveQueueTimeField(rule) !== null;
}

/** 时间列跟随排序字段走：按修改时间排序就看修改时间，避免两列数字互相干扰。 */
export function resolveQueueTimeField(rule: QueueSortRule | null): QueueTimeField | null {
  const field: QueueSortField | null = rule?.field ?? null;
  if (field === 'modified' || field === 'created') {
    return field;
  }
  return null;
}

export interface QueueTimestampParts {
  /** 年-月-日，如 2026-01-02 */
  date: string;
  /** 时:分，如 13:45 */
  clock: string;
  /** 完整时间，用于悬停提示，如 2026-01-02 13:45:07 */
  full: string;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * 把毫秒时间戳拆成展示用片段；未知/非法值返回 null（调用方渲染占位符）。
 * 用本地时区且手工补零，不依赖 Intl，保证不同系统语言下宽度稳定。
 */
export function formatQueueTimestamp(
  value: number | null | undefined,
): QueueTimestampParts | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;

  const moment = new Date(value);
  const time = moment.getTime();
  if (!Number.isFinite(time)) return null;

  const date = `${moment.getFullYear()}-${pad2(moment.getMonth() + 1)}-${pad2(moment.getDate())}`;
  const clock = `${pad2(moment.getHours())}:${pad2(moment.getMinutes())}`;
  return {
    date,
    clock,
    full: `${date} ${clock}:${pad2(moment.getSeconds())}`,
  };
}