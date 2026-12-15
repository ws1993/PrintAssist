// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PrintQueue } from './PrintQueue';
import { createDefaultGlobalSettings } from '../../domain/printSettings';
import type { QueueItem } from '../../domain/queueTypes';

afterEach(cleanup);

const sampleItems: QueueItem[] = [
  {
    id: 'item-1',
    path: 'C:\\docs\\a.pdf',
    fileName: 'a.pdf',
    kind: 'pdf',
    pageCount: 4,
    status: 'ready',
    override: {},
    addedAt: 1,
    modifiedAt: null,
    createdAt: null,
  },
  {
    id: 'item-2',
    path: 'C:\\docs\\b.xlsx',
    fileName: 'b.xlsx',
    kind: 'excel',
    pageCount: null,
    status: 'ready',
    override: { colorMode: 'color' },
    addedAt: 2,
    modifiedAt: null,
    createdAt: null,
  },
];

function renderQueue(overrides: Partial<Parameters<typeof PrintQueue>[0]> = {}) {
  return render(
    createElement(PrintQueue, {
      items: sampleItems,
      globalSettings: createDefaultGlobalSettings('测试打印机'),
      isPrinting: false,
      isPaused: false,
      batchProgress: null,
      onRemove: vi.fn(),
      onBatchRemove: vi.fn(),
      onOpenSettings: vi.fn(),
      onPreview: vi.fn(),
      onUpdateOverride: vi.fn(),
      onBatchUpdateOverride: vi.fn(),
      onApplyBatchPageRange: vi.fn().mockResolvedValue(undefined),
      onClearQueue: vi.fn(),
      onStartPrint: vi.fn(),
      onPausePrint: vi.fn(),
      onResumePrint: vi.fn(),
      onCancelPrint: vi.fn(),
      sortRule: { field: 'name', direction: 'asc' },
      manualOrder: false,
      onApplySort: vi.fn(),
      onReorder: vi.fn(),
      ...overrides,
    }),
  );
}

describe('PrintQueue 2.0 组件统一与先勾选再设置约束', () => {
  it('未勾选任何文件时批量设置禁用；勾选部分文件时全选框进入 indeterminate 半选态，且浮层内无原生 select', () => {
    const { container } = renderQueue();

    const batchTrigger = container.querySelector('.btn-batch-trigger') as HTMLButtonElement;
    expect(batchTrigger).toBeTruthy();
    expect(batchTrigger.disabled).toBe(true);

    const selectAllInput = screen.getByLabelText('全选或取消全选队列文件') as HTMLInputElement;
    expect(selectAllInput.indeterminate).toBe(false);

    const firstRowCheck = screen.getByLabelText(/勾选 a\.pdf/) as HTMLInputElement;
    fireEvent.click(firstRowCheck);

    expect(selectAllInput.indeterminate).toBe(true);
    expect(batchTrigger.disabled).toBe(false);

    fireEvent.click(batchTrigger);
    expect(container.querySelector('.batch-settings-popover')).toBeTruthy();
    // 批量设置面板必须使用统一 FloatingSelect，不得回退到浏览器原生 <select>
    expect(container.querySelector('select')).toBeNull();
  });

  it('打印进行中实时展示 (completed/total) 批次进度且行内覆盖支持一键恢复默认', () => {
    const onUpdateOverride = vi.fn();
    const { rerender } = renderQueue({ onUpdateOverride });

    const resetBtn = screen.getByRole('button', { name: /恢复默认/ });
    fireEvent.click(resetBtn);
    expect(onUpdateOverride).toHaveBeenCalledWith('item-2', {});

    rerender(
      createElement(PrintQueue, {
        items: sampleItems,
        globalSettings: createDefaultGlobalSettings('测试打印机'),
        isPrinting: true,
        isPaused: false,
        batchProgress: { completed: 1, total: 2 },
        onRemove: vi.fn(),
        onBatchRemove: vi.fn(),
        onOpenSettings: vi.fn(),
        onPreview: vi.fn(),
        onUpdateOverride,
        onBatchUpdateOverride: vi.fn(),
        onApplyBatchPageRange: vi.fn().mockResolvedValue(undefined),
        onClearQueue: vi.fn(),
        onStartPrint: vi.fn(),
        onPausePrint: vi.fn(),
        onResumePrint: vi.fn(),
        onCancelPrint: vi.fn(),
        sortRule: { field: 'name', direction: 'asc' },
        manualOrder: false,
        onApplySort: vi.fn(),
        onReorder: vi.fn(),
      }),
    );

    expect(screen.getByText('打印中 (1/2)')).toBeTruthy();
  });
});
