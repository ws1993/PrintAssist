import { describe, expect, it } from 'vitest';
import { compareFileNames, sortQueueItems, type QueueSortRule } from './queueSort';
import type { QueueItem } from './queueTypes';

function makeItem(
  fileName: string,
  overrides: Partial<QueueItem> = {},
): QueueItem {
  return {
    id: `${fileName}::1`,
    path: `C:\\docs\\${fileName}`,
    fileName,
    kind: 'pdf',
    pageCount: 1,
    status: 'ready',
    override: {},
    addedAt: 0,
    modifiedAt: null,
    createdAt: null,
    ...overrides,
  };
}

function names(items: QueueItem[]): string[] {
  return items.map((item) => item.fileName);
}

describe('compareFileNames', () => {
  it('自然排序：数字段按数值比较', () => {
    const sorted = ['10.pdf', '2.pdf', '1.pdf'].sort(compareFileNames);
    expect(sorted).toEqual(['1.pdf', '2.pdf', '10.pdf']);
  });

  it('与资源管理器一致：数值相等时前导零更多者靠前', () => {
    const sorted = ['1-单页.pdf', '002-目录.pdf', '001-封面.pdf', '010-附件.pdf', '003-正文.pdf', '011-尾页.pdf']
      .sort(compareFileNames);
    expect(sorted).toEqual([
      '001-封面.pdf',
      '1-单页.pdf',
      '002-目录.pdf',
      '003-正文.pdf',
      '010-附件.pdf',
      '011-尾页.pdf',
    ]);
  });

  it('中文名称按 zh-CN 排序且结果稳定', () => {
    const sorted = ['b.pdf', 'a.pdf', 'c.pdf'].sort(compareFileNames);
    expect(sorted).toEqual(['a.pdf', 'b.pdf', 'c.pdf']);
    expect(compareFileNames('a.pdf', 'a.pdf')).toBe(0);
  });
});

describe('sortQueueItems', () => {
  const byNameAsc: QueueSortRule = { field: 'name', direction: 'asc' };
  const byNameDesc: QueueSortRule = { field: 'name', direction: 'desc' };

  it('按「拖入顺序」排列时先拖入的在前，与文件名无关', () => {
    const items = [
      makeItem('003-正文.pdf', { addedAt: 1_000 }),
      makeItem('001-封面.pdf', { addedAt: 2_000 }),
      makeItem('002-目录.pdf', { addedAt: 3_000 }),
    ];

    expect(names(sortQueueItems(items, { field: 'added', direction: 'asc' }))).toEqual([
      '003-正文.pdf',
      '001-封面.pdf',
      '002-目录.pdf',
    ]);
    expect(names(sortQueueItems(items, { field: 'added', direction: 'desc' }))).toEqual([
      '002-目录.pdf',
      '001-封面.pdf',
      '003-正文.pdf',
    ]);
  });

  it('同一时刻拖入的文件按文件名兜底', () => {
    const items = [
      makeItem('003-正文.pdf', { addedAt: 1_000 }),
      makeItem('001-封面.pdf', { addedAt: 1_000 }),
    ];

    expect(names(sortQueueItems(items, { field: 'added', direction: 'asc' }))).toEqual([
      '001-封面.pdf',
      '003-正文.pdf',
    ]);
  });

  it('按文件名正序与反序排列', () => {
    const items = [makeItem('003-正文.pdf'), makeItem('001-封面.pdf'), makeItem('002-目录.pdf')];

    expect(names(sortQueueItems(items, byNameAsc))).toEqual([
      '001-封面.pdf',
      '002-目录.pdf',
      '003-正文.pdf',
    ]);
    expect(names(sortQueueItems(items, byNameDesc))).toEqual([
      '003-正文.pdf',
      '002-目录.pdf',
      '001-封面.pdf',
    ]);
  });

  it('按修改时间正序与反序排列', () => {
    const items = [
      makeItem('b.pdf', { modifiedAt: 200 }),
      makeItem('a.pdf', { modifiedAt: 100 }),
      makeItem('c.pdf', { modifiedAt: 300 }),
    ];

    expect(names(sortQueueItems(items, { field: 'modified', direction: 'asc' }))).toEqual([
      'a.pdf',
      'b.pdf',
      'c.pdf',
    ]);
    expect(names(sortQueueItems(items, { field: 'modified', direction: 'desc' }))).toEqual([
      'c.pdf',
      'b.pdf',
      'a.pdf',
    ]);
  });

  it('按创建时间排列', () => {
    const items = [
      makeItem('b.pdf', { createdAt: 20 }),
      makeItem('a.pdf', { createdAt: 10 }),
    ];
    expect(names(sortQueueItems(items, { field: 'created', direction: 'asc' }))).toEqual([
      'a.pdf',
      'b.pdf',
    ]);
  });

  it('时间未知的项目无论正序反序都排在最后', () => {
    const items = [
      makeItem('unknown.pdf', { modifiedAt: null }),
      makeItem('new.pdf', { modifiedAt: 300 }),
      makeItem('old.pdf', { modifiedAt: 100 }),
    ];

    expect(names(sortQueueItems(items, { field: 'modified', direction: 'asc' }))).toEqual([
      'old.pdf',
      'new.pdf',
      'unknown.pdf',
    ]);
    expect(names(sortQueueItems(items, { field: 'modified', direction: 'desc' }))).toEqual([
      'new.pdf',
      'old.pdf',
      'unknown.pdf',
    ]);
  });

  it('时间相同时按文件名正序兜底，保证结果可复现', () => {
    const items = [
      makeItem('b.pdf', { modifiedAt: 100 }),
      makeItem('a.pdf', { modifiedAt: 100 }),
    ];
    expect(names(sortQueueItems(items, { field: 'modified', direction: 'desc' }))).toEqual([
      'a.pdf',
      'b.pdf',
    ]);
  });

  it('不修改入参数组', () => {
    const items = [makeItem('b.pdf'), makeItem('a.pdf')];
    const before = names(items);
    sortQueueItems(items, byNameAsc);
    expect(names(items)).toEqual(before);
  });
});