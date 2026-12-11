import { describe, expect, it } from 'vitest';

import {
  formatQueueTimestamp,
  resolveQueueTimeField,
  shouldShowQueueTimeColumn,
} from './queueTimeColumn';
import type { QueueSortRule } from './queueSort';

const rule = (field: QueueSortRule['field'], direction: QueueSortRule['direction'] = 'asc'): QueueSortRule => ({
  field,
  direction,
});

describe('时间列可见性', () => {
  it('按修改时间或创建时间排序时才需要时间列', () => {
    expect(shouldShowQueueTimeColumn(rule('modified'))).toBe(true);
    expect(shouldShowQueueTimeColumn(rule('created', 'desc'))).toBe(true);
  });

  it('按文件名排序或从未排过序时隐藏时间列', () => {
    expect(shouldShowQueueTimeColumn(rule('name'))).toBe(false);
    expect(shouldShowQueueTimeColumn(null)).toBe(false);
  });

  it('时间列展示的字段与排序字段一致，名称排序时为空', () => {
    expect(resolveQueueTimeField(rule('modified'))).toBe('modified');
    expect(resolveQueueTimeField(rule('created'))).toBe('created');
    expect(resolveQueueTimeField(rule('name'))).toBeNull();
    expect(resolveQueueTimeField(null)).toBeNull();
  });
});

describe('时间戳展示格式', () => {
  it('拆成日期、时分与完整时间三段', () => {
    const stamp = new Date(2026, 0, 2, 13, 45, 7).getTime();
    expect(formatQueueTimestamp(stamp)).toEqual({
      date: '2026-01-02',
      clock: '13:45',
      full: '2026-01-02 13:45:07',
    });
  });

  it('月/日/时/分/秒均补零，宽度恒定', () => {
    const stamp = new Date(2026, 8, 9, 5, 4, 3).getTime();
    expect(formatQueueTimestamp(stamp)).toEqual({
      date: '2026-09-09',
      clock: '05:04',
      full: '2026-09-09 05:04:03',
    });
  });

  it('未知或非法时间戳返回 null，由调用方渲染占位符', () => {
    expect(formatQueueTimestamp(null)).toBeNull();
    expect(formatQueueTimestamp(undefined)).toBeNull();
    expect(formatQueueTimestamp(Number.NaN)).toBeNull();
    expect(formatQueueTimestamp(Number.POSITIVE_INFINITY)).toBeNull();
  });
});