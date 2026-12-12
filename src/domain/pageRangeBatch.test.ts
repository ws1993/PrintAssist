import { describe, expect, it } from 'vitest';
import { resolveBatchPageRange, type BatchPageRangeItem } from './pageRange';

const mixedItems: BatchPageRangeItem[] = [
  { id: 'pdf-10', fileName: 'ten.pdf', kind: 'pdf', pageCount: 10, pageRangeSupported: true },
  { id: 'word-3', fileName: 'three.docx', kind: 'word', pageCount: 3 },
];

describe('resolveBatchPageRange', () => {
  it('expands odd and even pages against each document page count', () => {
    const odd = resolveBatchPageRange(mixedItems, { mode: 'odd' });
    const even = resolveBatchPageRange(mixedItems, { mode: 'even' });

    expect(odd).toMatchObject({
      ok: true,
      updates: [
        { id: 'pdf-10', pageRange: { mode: 'custom', expression: '1, 3, 5, 7, 9' } },
        { id: 'word-3', pageRange: { mode: 'custom', expression: '1, 3' } },
      ],
    });
    expect(even).toMatchObject({
      ok: true,
      updates: [
        { id: 'pdf-10', pageRange: { mode: 'custom', expression: '2, 4, 6, 8, 10' } },
        { id: 'word-3', pageRange: { mode: 'custom', expression: '2' } },
      ],
    });
  });

  it('truncates first N pages independently and reports truncated files', () => {
    expect(resolveBatchPageRange(mixedItems, { mode: 'first', count: 5 })).toEqual({
      ok: true,
      updates: [
        { id: 'pdf-10', pageRange: { mode: 'custom', expression: '1-5' } },
        { id: 'word-3', pageRange: { mode: 'custom', expression: '1-3' } },
      ],
      skipped: [],
      truncated: [{ fileName: 'three.docx', actualCount: 3 }],
    });
  });

  it('sets all pages without requiring a page count', () => {
    expect(
      resolveBatchPageRange(
        [{ id: 'office', fileName: 'unknown.docx', kind: 'word', pageCount: null }],
        { mode: 'all' },
      ),
    ).toMatchObject({
      ok: true,
      updates: [{ id: 'office', pageRange: { mode: 'all', expression: '' } }],
    });
  });

  it('skips non-PDF and non-Office files while returning valid document updates', () => {
    expect(
      resolveBatchPageRange(
        [...mixedItems, { id: 'image', fileName: 'photo.png', kind: 'image', pageCount: 1 }],
        { mode: 'odd' },
      ),
    ).toMatchObject({ ok: true, skipped: ['photo.png'], updates: [{ id: 'pdf-10' }, { id: 'word-3' }] });
  });

  it('rejects the whole operation if one Office page count is unknown', () => {
    const result = resolveBatchPageRange(
      [...mixedItems, { id: 'unknown', fileName: 'unknown.xlsx', kind: 'excel', pageCount: null }],
      { mode: 'odd' },
    );

    expect(result).toEqual({
      ok: false,
      fileName: 'unknown.xlsx',
      message: '无法确定文档总页数，请等待页数分析完成后重试',
      skipped: [],
    });
  });

  it('rejects custom ranges that exceed any selected document', () => {
    expect(resolveBatchPageRange(mixedItems, { mode: 'custom', expression: '1-4' })).toMatchObject({
      ok: false,
      fileName: 'three.docx',
      message: '页码 4 超出文档总页数 3',
    });
  });

  it('rejects PDFs that can be counted but cannot extract pages', () => {
    expect(
      resolveBatchPageRange(
        [{ ...mixedItems[0], pageRangeSupported: false }],
        { mode: 'odd' },
      ),
    ).toMatchObject({ ok: false, fileName: 'ten.pdf' });
  });

  it('rejects an empty even-page selection instead of writing an empty range', () => {
    expect(
      resolveBatchPageRange(
        [{ id: 'one', fileName: 'one.pdf', kind: 'pdf', pageCount: 1, pageRangeSupported: true }],
        { mode: 'even' },
      ),
    ).toMatchObject({ ok: false, fileName: 'one.pdf', message: '此预设在该文档中没有可打印页' });
  });

  it('rejects batches with no supported files', () => {
    expect(
      resolveBatchPageRange(
        [{ id: 'text', fileName: 'notes.txt', kind: 'text', pageCount: 1 }],
        { mode: 'all' },
      ),
    ).toMatchObject({ ok: false, skipped: ['notes.txt'] });
  });
});
