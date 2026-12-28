import { describe, expect, it } from 'vitest';
import { createEmptyQueueState } from '../../domain/queueTypes';
import {
  calculateBatchMetrics,
  createDefaultGlobalSettings,
  effectiveSidesMode,
  resolveDuplexAvailability,
  supportsDuplexForKind,
} from '../../domain/printSettings';
import { createPrintSummary, detectDocumentKind, queueReducer } from './queueReducer';

describe('detectDocumentKind', () => {
  it('recognizes common image formats as image', () => {
    const imagePaths = [
      'photo.webp',
      'scan.jfif',
      'camera.heic',
      'shot.avif',
      'logo.ico',
      'clip.emf',
      'raw.dib',
      'pic.jpe',
    ];
    for (const path of imagePaths) {
      expect(detectDocumentKind(path)).toBe('image');
    }
  });

  it('classifies Markdown separately from plain text', () => {
    expect(detectDocumentKind('notes.md')).toBe('markdown');
    expect(detectDocumentKind('notes.txt')).toBe('text');
    expect(detectDocumentKind('server.log')).toBe('text');
  });
});

describe('queueReducer', () => {
  it('appends unique files and keeps existing items', () => {
    const first = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\a.pdf', 'C:\\\\docs\\\\b.docx'],
    });
    const second = queueReducer(first, {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\a.pdf', 'C:\\\\docs\\\\c.txt'],
    });
    expect(second.items).toHaveLength(3);
    expect(second.items.map((item) => item.fileName)).toEqual(['a.pdf', 'b.docx', 'c.txt']);
  });

  it('resets on clear and supports failed retry', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\a.pdf'],
    });
    state = queueReducer(state, {
      type: 'finish_print',
      summary: createPrintSummary([
        {
          queueItemId: state.items[0].id,
          path: state.items[0].path,
          fileName: state.items[0].fileName,
          status: 'failed',
          message: 'demo',
        },
      ]),
    });
    expect(state.items[0].status).toBe('failed');
    state = queueReducer(state, { type: 'retry_failed', ids: [state.items[0].id] });
    expect(state.items[0].status).toBe('ready');
    state = queueReducer(state, { type: 'clear_queue' });
    expect(state.items).toHaveLength(0);
  });

  it('retries only failures from the current summary and preserves older errors', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\a.pdf', 'C:\\docs\\b.pdf', 'C:\\docs\\c.pdf'],
    });
    const [idA, idB, idC] = state.items.map((item) => item.id);
    const result = (id: string, status: 'failed' | 'succeeded') => ({
      queueItemId: id,
      path: `C:\\docs\\${id}.pdf`,
      fileName: `${id}.pdf`,
      status,
      message: status === 'failed' ? `error-${id}` : undefined,
    });

    state = queueReducer(state, {
      type: 'finish_print',
      summary: createPrintSummary([result(idA, 'failed'), result(idB, 'failed')]),
    });
    state = queueReducer(state, {
      type: 'finish_print',
      summary: createPrintSummary([result(idC, 'failed')]),
    });
    state = queueReducer(state, { type: 'retry_failed', ids: [idC] });

    expect(state.items.map((item) => item.status)).toEqual(['failed', 'failed', 'ready']);
    expect(state.items[0].errorMessage).toBe(`error-${idA}`);
    expect(state.items[1].errorMessage).toBe(`error-${idB}`);
    expect(state.items[2].errorMessage).toBeUndefined();
  });

  it('marks only targeted items pending when a single-file print starts', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\a.pdf', 'C:\\docs\\b.pdf'],
    });
    const firstId = state.items[0].id;
    state = queueReducer(state, { type: 'begin_print', ids: [firstId] });

    expect(state.isPrinting).toBe(true);
    expect(state.items[0].status).toBe('pending');
    expect(state.items[1].status).toBe('ready');
  });

  it('resets succeeded items to pending when a reprint starts', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\a.pdf'],
    });
    const id = state.items[0].id;
    state = queueReducer(state, {
      type: 'finish_print',
      summary: createPrintSummary([
        {
          queueItemId: id,
          path: state.items[0].path,
          fileName: state.items[0].fileName,
          status: 'succeeded',
        },
      ]),
    });
    expect(state.items[0].status).toBe('succeeded');

    state = queueReducer(state, { type: 'begin_print', ids: [id] });

    expect(state.items[0].status).toBe('pending');
  });

  it('supports batch update and batch remove', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\a.pdf', 'C:\\\\docs\\\\b.pdf', 'C:\\\\docs\\\\c.pdf'],
    });
    const idA = state.items[0].id;
    const idB = state.items[1].id;
    const idC = state.items[2].id;

    state = queueReducer(state, {
      type: 'batch_update_override',
      ids: [idA, idB],
      overridePatch: { colorMode: 'color', sidesMode: 'duplex' },
    });
    expect(state.items[0].override.colorMode).toBe('color');
    expect(state.items[0].override.sidesMode).toBe('duplex');
    expect(state.items[1].override.colorMode).toBe('color');
    expect(state.items[2].override.colorMode).toBeUndefined();

    state = queueReducer(state, {
      type: 'batch_remove',
      ids: [idA, idC],
    });
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe(idB);
  });

  it('atomically applies distinct page ranges only to the listed files', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\a.pdf', 'C:\\\\docs\\\\b.pdf', 'C:\\\\docs\\\\c.pdf'],
    });
    const [idA, idB] = state.items.map((item) => item.id);

    state = queueReducer(state, {
      type: 'batch_update_page_ranges',
      updates: [
        { id: idA, pageRange: { mode: 'custom', expression: '1, 3, 5' } },
        { id: idB, pageRange: { mode: 'all', expression: '' } },
      ],
    });

    expect(state.items[0].override.pageRange).toEqual({ mode: 'custom', expression: '1, 3, 5' });
    expect(state.items[1].override.pageRange).toEqual({ mode: 'all', expression: '' });
    expect(state.items[2].override.pageRange).toBeUndefined();
  });

  it('updates pageCount with set_item_page_count', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\report.pdf'],
    });
    expect(state.items[0].pageCount).toBeNull();

    state = queueReducer(state, {
      type: 'set_item_page_count',
      id: state.items[0].id,
      pageCount: 18,
    });
    expect(state.items[0].pageCount).toBe(18);
  });

  it('records pageRangeSupported from the probe result', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\broken-tail.pdf'],
    });
    expect(state.items[0].pageRangeSupported).toBeUndefined();

    state = queueReducer(state, {
      type: 'set_item_page_count',
      id: state.items[0].id,
      pageCount: 5,
      pageRangeSupported: false,
    });
    expect(state.items[0].pageCount).toBe(5);
    expect(state.items[0].pageRangeSupported).toBe(false);
  });

  it('keeps the previous pageRangeSupported when the probe omits it', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\normal.pdf'],
    });
    state = queueReducer(state, {
      type: 'set_item_page_count',
      id: state.items[0].id,
      pageCount: 3,
      pageRangeSupported: true,
    });
    state = queueReducer(state, {
      type: 'set_item_page_count',
      id: state.items[0].id,
      pageCount: 4,
    });
    expect(state.items[0].pageCount).toBe(4);
    expect(state.items[0].pageRangeSupported).toBe(true);
  });

  it('stores and clears the PDF open password in memory', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\secret.pdf'],
    });
    expect(state.items[0].pdfPassword).toBeUndefined();

    const id = state.items[0].id;
    state = queueReducer(state, { type: 'set_item_pdf_password', id, password: '123456' });
    expect(state.items[0].pdfPassword).toBe('123456');

    // 重复写入同一密码不产生新的条目引用，避免无谓重渲染。
    const before = state.items[0];
    state = queueReducer(state, { type: 'set_item_pdf_password', id, password: '123456' });
    expect(state.items[0]).toBe(before);
  });

  it('tracks paused state across begin, pause and resume', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\a.pdf', 'C:\\\\docs\\\\b.pdf'],
    });

    state = queueReducer(state, {
      type: 'begin_print',
      ids: state.items.map((item) => item.id),
    });
    expect(state.isPrinting).toBe(true);
    expect(state.isPaused).toBe(false);

    state = queueReducer(state, { type: 'pause_print' });
    expect(state.isPaused).toBe(true);

    state = queueReducer(state, { type: 'resume_print' });
    expect(state.isPaused).toBe(false);
  });

  it('invalidates cached pageCount when Excel layout options change', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\\\docs\\\\budget.xlsx', 'C:\\\\docs\\\\report.pdf'],
    });
    const [excelId, pdfId] = state.items.map((item) => item.id);
    state = queueReducer(state, { type: 'set_item_page_count', id: excelId, pageCount: 6 });
    state = queueReducer(state, { type: 'set_item_page_count', id: pdfId, pageCount: 10 });

    // Changing Excel scale mode clears stale pageCount for Excel only.
    state = queueReducer(state, {
      type: 'update_override',
      id: excelId,
      override: { excelScaleMode: 'fitAllColumns' },
    });
    expect(state.items[0].pageCount).toBeNull();
    expect(state.items[1].pageCount).toBe(10);

    // Restoring pageCount then changing non-layout settings keeps pageCount intact.
    state = queueReducer(state, { type: 'set_item_page_count', id: excelId, pageCount: 2 });
    state = queueReducer(state, {
      type: 'batch_update_override',
      ids: [excelId, pdfId],
      overridePatch: { pageScaleMode: 'actual' },
    });
    expect(state.items[0].pageCount).toBe(2);
    expect(state.items[1].pageCount).toBe(10);

    // Batch updating Excel orientation invalidates Excel pageCount again.
    state = queueReducer(state, {
      type: 'batch_update_override',
      ids: [excelId],
      overridePatch: { excelOrientation: 'landscape' },
    });
    expect(state.items[0].pageCount).toBeNull();
  });

  it('set_item_page_count returns identical state reference when page count is unchanged', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\a.pdf'],
    });
    const id = state.items[0].id;
    state = queueReducer(state, {
      type: 'set_item_page_count',
      id,
      pageCount: 5,
      pageRangeSupported: true,
    });
    const next = queueReducer(state, {
      type: 'set_item_page_count',
      id,
      pageCount: 5,
      pageRangeSupported: true,
    });
    expect(next).toBe(state);
  });

});


describe('calculateBatchMetrics', () => {
  it('correctly calculates total pages, sheets, and paper savings with duplex', () => {
    const globalSettings = createDefaultGlobalSettings('HP');
    globalSettings.sidesMode = 'duplex';

    const items = [
      { pageCount: 4, override: {} },
      { pageCount: 12, override: { pageRange: { mode: 'custom' as const, expression: '1,3,5-8' } } }, // 6 pages
      { pageCount: 1, override: { sidesMode: 'simplex' as const } }, // 1 page, simplex = 1 sheet
    ];

    const metrics = calculateBatchMetrics(items, globalSettings);
    // Item 1: 4 pages duplex -> 2 sheets
    // Item 2: 6 pages duplex -> 3 sheets
    // Item 3: 1 page simplex -> 1 sheet
    // Total pages = 4 + 6 + 1 = 11
    // Total sheets = 2 + 3 + 1 = 6
    // Saved sheets = 11 - 6 = 5
    expect(metrics.totalFiles).toBe(3);
    expect(metrics.totalPages).toBe(11);
    expect(metrics.totalSheets).toBe(6);
    expect(metrics.savedSheets).toBe(5);
    expect(metrics.savingPercentage).toBe(45);
  });
});

describe('duplex capability by file kind', () => {
  it('honors duplex for text because it now prints through the PDF path', () => {
    expect(supportsDuplexForKind('text')).toBe(true);
    expect(supportsDuplexForKind('unknown')).toBe(false);
    expect(supportsDuplexForKind('pdf')).toBe(true);
    expect(supportsDuplexForKind('word')).toBe(true);
  });

  it('reports why duplex is unavailable', () => {
    expect(
      resolveDuplexAvailability({ printerDuplexEnabled: false, kind: 'pdf' }).enabled,
    ).toBe(false);
    const unknown = resolveDuplexAvailability({ printerDuplexEnabled: true, kind: 'unknown' });
    expect(unknown.enabled).toBe(false);
    expect(unknown.reason).toContain('无法打印');
  });

  it('halves sheets for both text and pdf when duplex is available', () => {
    const globalSettings = createDefaultGlobalSettings('HP');
    globalSettings.sidesMode = 'duplex';

    const metrics = calculateBatchMetrics(
      [
        { pageCount: 8, override: {}, kind: 'text' },
        { pageCount: 8, override: {}, kind: 'pdf' },
      ],
      globalSettings,
      true,
    );

    expect(metrics.totalPages).toBe(16);
    expect(metrics.totalSheets).toBe(8);
    expect(metrics.savedSheets).toBe(8);
  });

  it('does not halve sheets when the printer cannot duplex', () => {
    const globalSettings = createDefaultGlobalSettings('HP');
    globalSettings.sidesMode = 'duplex';

    const metrics = calculateBatchMetrics(
      [{ pageCount: 10, override: {}, kind: 'pdf' }],
      globalSettings,
      false,
    );

    expect(metrics.totalSheets).toBe(10);
    expect(metrics.savedSheets).toBe(0);
  });

  it('effectiveSidesMode degrades to simplex when duplex is unavailable', () => {
    const unavailable = resolveDuplexAvailability({
      printerDuplexEnabled: true,
      kind: 'unknown',
    });
    expect(effectiveSidesMode('duplex', unavailable)).toBe('simplex');

    const available = resolveDuplexAvailability({
      printerDuplexEnabled: true,
      kind: 'pdf',
    });
    expect(effectiveSidesMode('duplex', available)).toBe('duplex');
  });
});


describe('queueReducer 排序与人工调整', () => {
  const THREE_FILES = ['C:\\docs\\003-正文.pdf', 'C:\\docs\\001-封面.pdf', 'C:\\docs\\002-目录.pdf'];

  it('apply_sort 按文件名正序重排并记录规则', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: THREE_FILES,
    });

    state = queueReducer(state, {
      type: 'apply_sort',
      rule: { field: 'name', direction: 'asc' },
    });

    expect(state.items.map((item) => item.fileName)).toEqual([
      '001-封面.pdf',
      '002-目录.pdf',
      '003-正文.pdf',
    ]);
    expect(state.sortRule).toEqual({ field: 'name', direction: 'asc' });
    expect(state.manualOrder).toBe(false);
  });

  it('默认按文件名自然排序：拖入顺序不影响装订次序', () => {
    const state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: THREE_FILES,
    });

    expect(state.items.map((item) => item.fileName)).toEqual([
      '001-封面.pdf',
      '002-目录.pdf',
      '003-正文.pdf',
    ]);
    expect(state.sortRule).toEqual({ field: 'name', direction: 'asc' });
    expect(state.manualOrder).toBe(false);
  });

  it('默认排序下新拖入的文件自动按名称插入正确位置', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\003-正文.pdf', 'C:\\docs\\001-封面.pdf'],
    });

    state = queueReducer(state, {
      type: 'append_files',
      paths: ['C:\\docs\\002-目录.pdf'],
    });

    expect(state.items.map((item) => item.fileName)).toEqual([
      '001-封面.pdf',
      '002-目录.pdf',
      '003-正文.pdf',
    ]);
  });

  it('清空队列后保留排序偏好，人工顺序归零', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: THREE_FILES,
    });
    state = queueReducer(state, {
      type: 'apply_sort',
      rule: { field: 'added', direction: 'desc' },
    });
    state = queueReducer(state, {
      type: 'reorder_item',
      id: state.items[0].id,
      toIndex: 2,
    });
    expect(state.manualOrder).toBe(true);

    state = queueReducer(state, { type: 'clear_queue' });
    expect(state.items).toHaveLength(0);
    expect(state.sortRule).toEqual({ field: 'added', direction: 'desc' });
    expect(state.manualOrder).toBe(false);
  });

  it('apply_sort 强制覆盖此前的人工拖拽顺序', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: THREE_FILES,
    });

    // 人工把最后一项拖到最前
    const lastFileName = state.items[2].fileName;
    state = queueReducer(state, {
      type: 'reorder_item',
      id: state.items[2].id,
      toIndex: 0,
    });
    expect(state.manualOrder).toBe(true);
    expect(state.items[0].fileName).toBe(lastFileName);

    state = queueReducer(state, {
      type: 'apply_sort',
      rule: { field: 'name', direction: 'asc' },
    });
    expect(state.items.map((item) => item.fileName)).toEqual([
      '001-封面.pdf',
      '002-目录.pdf',
      '003-正文.pdf',
    ]);
    expect(state.manualOrder).toBe(false);
  });

  it('reorder_item 按目标下标移动并标记人工顺序', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: THREE_FILES,
    });

    const movedId = state.items[0].id;
    state = queueReducer(state, {
      type: 'reorder_item',
      id: movedId,
      toIndex: 2,
    });
    expect(state.items[2].id).toBe(movedId);
    expect(state.manualOrder).toBe(true);
  });

  it('时间排序规则下，新追加文件按规则插入正确位置', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\b.pdf'],
      times: { 'C:\\docs\\b.pdf': { modifiedAt: 200, createdAt: 1 } },
    });
    state = queueReducer(state, {
      type: 'apply_sort',
      rule: { field: 'modified', direction: 'asc' },
    });

    state = queueReducer(state, {
      type: 'append_files',
      paths: ['C:\\docs\\a.pdf'],
      times: { 'C:\\docs\\a.pdf': { modifiedAt: 100, createdAt: 1 } },
    });

    expect(state.items.map((item) => item.fileName)).toEqual(['a.pdf', 'b.pdf']);
  });

  it('人工调整后新追加文件追加到末尾，不再按规则重排', () => {
    let state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\a.pdf', 'C:\\docs\\b.pdf'],
      times: {
        'C:\\docs\\a.pdf': { modifiedAt: 100, createdAt: 1 },
        'C:\\docs\\b.pdf': { modifiedAt: 200, createdAt: 1 },
      },
    });
    state = queueReducer(state, {
      type: 'apply_sort',
      rule: { field: 'modified', direction: 'asc' },
    });
    expect(state.manualOrder).toBe(false);

    // 人工把第二个文件拖到首位，进入人工顺序
    state = queueReducer(state, { type: 'reorder_item', id: state.items[1].id, toIndex: 0 });
    expect(state.manualOrder).toBe(true);
    expect(state.items.map((item) => item.fileName)).toEqual(['b.pdf', 'a.pdf']);

    state = queueReducer(state, {
      type: 'append_files',
      paths: ['C:\\docs\\0-earlier.pdf'],
      times: { 'C:\\docs\\0-earlier.pdf': { modifiedAt: 10, createdAt: 1 } },
    });

    expect(state.items.map((item) => item.fileName)).toEqual([
      'b.pdf',
      'a.pdf',
      '0-earlier.pdf',
    ]);
  });

  it('追加时写入文件时间戳', () => {
    const state = queueReducer(createEmptyQueueState(), {
      type: 'append_files',
      paths: ['C:\\docs\\a.pdf'],
      times: { 'C:\\docs\\a.pdf': { modifiedAt: 123, createdAt: 45 } },
    });

    expect(state.items[0].modifiedAt).toBe(123);
    expect(state.items[0].createdAt).toBe(45);
  });
});
