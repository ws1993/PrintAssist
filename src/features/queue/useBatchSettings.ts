import { useEffect, useMemo, useRef, useState } from 'react';
import type { QueueItem } from '../../domain/queueTypes';
import type { BatchPageRangeRequest } from '../../domain/pageRange';
import {
  mergePrintSettings,
  supportsDuplexForKind,
  supportsExcelPageOptions,
  supportsPptLayout,
  type ColorMode,
  type PageScaleMode,
  type PrintSettings,
} from '../../domain/printSettings';

export type BatchPageRangeMode = 'all' | 'odd' | 'even' | 'first' | 'custom';

export const BATCH_PAGE_RANGE_OPTIONS: Array<{
  value: BatchPageRangeMode;
  label: string;
}> = [
  { value: 'all', label: '全部页' },
  { value: 'odd', label: '仅奇数页' },
  { value: 'even', label: '仅偶数页' },
  { value: 'first', label: '只打前 N 页' },
  { value: 'custom', label: '自定义页码区间' },
];

export interface SharedSelectionSummary {
  sharedColor: ColorMode | null;
  sharedSides: 'simplex' | 'duplex-long' | 'duplex-short' | null;
  sharedPaperSource: { matched: true; code: number | null } | { matched: false; code: null };
  sharedScale: PageScaleMode | null;
}

export interface UseBatchSettingsOptions {
  items: QueueItem[];
  globalSettings: PrintSettings;
  selectedItems: QueueItem[];
  targetIds: string[];
  hasSelection: boolean;
  onApplyBatchPageRange: (ids: string[], request: BatchPageRangeRequest) => Promise<void>;
}

export function useBatchSettings({
  items,
  globalSettings,
  selectedItems,
  targetIds,
  hasSelection,
  onApplyBatchPageRange,
}: UseBatchSettingsOptions) {
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const [batchCopies, setBatchCopies] = useState(1);
  const [batchPageRangeMode, setBatchPageRangeMode] = useState<BatchPageRangeMode>('all');
  const [batchPageCount, setBatchPageCount] = useState(2);
  const [batchPageExpression, setBatchPageExpression] = useState('1-2');
  const [batchPageApplying, setBatchPageApplying] = useState(false);
  const batchMenuContainerRef = useRef<HTMLDivElement | null>(null);

  // 汇总已选文件的共同有效设置：在批量浮层内高亮当前一致项，点击即亮、反馈明确
  const sharedSelection = useMemo<SharedSelectionSummary | null>(() => {
    if (selectedItems.length === 0) return null;
    const resolvedList = selectedItems.map((item) =>
      mergePrintSettings(globalSettings, item.override),
    );
    const first = resolvedList[0];
    const sharedColor = resolvedList.every((entry) => entry.colorMode === first.colorMode)
      ? first.colorMode
      : null;
    const sharedSides = resolvedList.every(
      (entry) =>
        entry.sidesMode === first.sidesMode &&
        (entry.sidesMode === 'simplex' || entry.flipMode === first.flipMode),
    )
      ? first.sidesMode === 'simplex'
        ? 'simplex'
        : first.flipMode === 'shortEdge'
          ? 'duplex-short'
          : 'duplex-long'
      : null;
    const sharedPaperSource = resolvedList.every(
      (entry) => entry.paperSource === first.paperSource,
    )
      ? { matched: true as const, code: first.paperSource }
      : { matched: false as const, code: null };
    const sharedScale = resolvedList.every(
      (entry) => entry.pageScaleMode === first.pageScaleMode,
    )
      ? first.pageScaleMode
      : null;
    return { sharedColor, sharedSides, sharedPaperSource, sharedScale };
  }, [globalSettings, selectedItems]);

  // 批量双面只对“真正能下发双面”的文件生效，避免把无效承诺写进任务
  const duplexTargetIds = useMemo(
    () =>
      targetIds.filter((id) => {
        const item = items.find((candidate) => candidate.id === id);
        return supportsDuplexForKind(item?.kind);
      }),
    [targetIds, items],
  );

  // 批量 Excel 排版仅作用于勾选的 Excel 文件
  const excelTargetIds = useMemo(
    () =>
      targetIds.filter((id) => {
        const item = items.find((candidate) => candidate.id === id);
        return supportsExcelPageOptions(item?.kind);
      }),
    [targetIds, items],
  );

  // 批量 PPT 版面仅作用于勾选的演示文稿
  const pptTargetIds = useMemo(
    () =>
      targetIds.filter((id) => {
        const item = items.find((candidate) => candidate.id === id);
        return supportsPptLayout(item?.kind);
      }),
    [targetIds, items],
  );

  // Close floating batch menu on outside click or escape (ignoring portaled FloatingSelect listbox)
  useEffect(() => {
    if (!batchMenuOpen) return;

    const handlePointerDownOutside = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('.floating-select-menu') || target?.closest?.('.ant-popover')) {
        return;
      }
      if (
        batchMenuContainerRef.current &&
        target &&
        !batchMenuContainerRef.current.contains(target)
      ) {
        setBatchMenuOpen(false);
      }
    };

    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('.floating-select-menu')) return;
        setBatchMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDownOutside);
    document.addEventListener('keydown', handleEscapeKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDownOutside);
      document.removeEventListener('keydown', handleEscapeKey);
    };
  }, [batchMenuOpen]);

  // 勾选清空时收起批量设置面板，避免面板停留在无目标项状态
  useEffect(() => {
    if (!hasSelection) setBatchMenuOpen(false);
  }, [hasSelection]);

  const handleApplyBatchPageRange = async () => {
    const request: BatchPageRangeRequest =
      batchPageRangeMode === 'first'
        ? { mode: 'first', count: batchPageCount }
        : batchPageRangeMode === 'custom'
          ? { mode: 'custom', expression: batchPageExpression }
          : { mode: batchPageRangeMode };
    setBatchPageApplying(true);
    try {
      await onApplyBatchPageRange(targetIds, request);
    } finally {
      setBatchPageApplying(false);
    }
  };

  const activeRangeOptionLabel =
    BATCH_PAGE_RANGE_OPTIONS.find((opt) => opt.value === batchPageRangeMode)?.label ?? '全部页';

  return {
    batchMenuOpen,
    setBatchMenuOpen,
    batchMenuContainerRef,
    batchCopies,
    setBatchCopies,
    batchPageRangeMode,
    setBatchPageRangeMode,
    batchPageCount,
    setBatchPageCount,
    batchPageExpression,
    setBatchPageExpression,
    batchPageApplying,
    sharedSelection,
    duplexTargetIds,
    excelTargetIds,
    pptTargetIds,
    activeRangeOptionLabel,
    handleApplyBatchPageRange,
  };
}
