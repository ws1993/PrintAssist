import { describe, expect, it } from 'vitest';
import { selectPrintableItems } from './printBatch';
import type { QueueItem, QueueItemStatus } from './queueTypes';

function makeItem(id: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id,
    path: `C:\\docs\\${id}.pdf`,
    fileName: `${id}.pdf`,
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

const none = new Set<string>();

describe('selectPrintableItems', () => {
  it('保持入参顺序：拖拽后的顺序就是下发顺序', () => {
    // 用户把 c 拖到最前，队列数组随之变成 c、a、b。
    const items = [makeItem('c'), makeItem('a'), makeItem('b')];

    const selected = selectPrintableItems(items, { onlyFailed: false, failedIds: none });

    expect(selected.map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('筛选时不打乱剩余项的相对顺序', () => {
    const statuses: QueueItemStatus[] = ['succeeded', 'ready', 'failed', 'ready'];
    const items = statuses.map((status, index) => makeItem(`f${index}`, { status }));

    const selected = selectPrintableItems(items, { onlyFailed: false, failedIds: none });

    // succeeded 被排除，其余保持原相对次序。
    expect(selected.map((item) => item.id)).toEqual(['f1', 'f2', 'f3']);
  });

  it('排除不支持的文件类型', () => {
    const items = [makeItem('ok'), makeItem('bad', { kind: 'unknown', status: 'failed' })];

    const selected = selectPrintableItems(items, { onlyFailed: false, failedIds: none });

    expect(selected.map((item) => item.id)).toEqual(['ok']);
  });

  it('onlyFailed 只取失败项，且保持它们在队列里的先后', () => {
    const items = [
      makeItem('a', { status: 'failed' }),
      makeItem('b', { status: 'ready' }),
      makeItem('c', { status: 'failed' }),
    ];
    const failedIds = new Set(['c', 'a']);

    const selected = selectPrintableItems(items, { onlyFailed: true, failedIds });

    expect(selected.map((item) => item.id)).toEqual(['a', 'c']);
  });

  it('onlyFailed 但空失败集合时不下发任何项目', () => {
    const items = [makeItem('a', { status: 'ready' })];

    const selected = selectPrintableItems(items, { onlyFailed: true, failedIds: none });

    expect(selected).toEqual([]);
  });
});