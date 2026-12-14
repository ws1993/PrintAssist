import { describe, expect, it } from 'vitest';
import { parseStoredQueueSortRule, serializeQueueSortRule } from './queueSortPrefs';

describe('队列排序偏好持久化', () => {
  it('序列化后可原样解析回来', () => {
    const rule = { field: 'added', direction: 'desc' } as const;
    expect(parseStoredQueueSortRule(serializeQueueSortRule(rule))).toEqual(rule);
  });

  it('缺失或空值返回 null，交给默认规则兜底', () => {
    expect(parseStoredQueueSortRule(null)).toBeNull();
    expect(parseStoredQueueSortRule(undefined)).toBeNull();
    expect(parseStoredQueueSortRule('')).toBeNull();
  });

  it('损坏内容或非法字段返回 null', () => {
    expect(parseStoredQueueSortRule('{oops')).toBeNull();
    expect(parseStoredQueueSortRule('null')).toBeNull();
    expect(
      parseStoredQueueSortRule(JSON.stringify({ field: 'size', direction: 'asc' })),
    ).toBeNull();
    expect(
      parseStoredQueueSortRule(JSON.stringify({ field: 'name', direction: 'sideways' })),
    ).toBeNull();
    expect(parseStoredQueueSortRule(JSON.stringify({ field: 3, direction: 'asc' }))).toBeNull();
  });

  it('规则为空时不写入存储', () => {
    expect(serializeQueueSortRule(null)).toBeNull();
  });
});
