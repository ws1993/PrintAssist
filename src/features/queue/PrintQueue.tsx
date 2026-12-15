import {
  ArrowUpDown,
  BookOpen,
  Check,
  ChevronDown,
  CircleDot,
  Eye,
  EyeOff,
  File,
  FileSpreadsheet,
  FileText,
  Files,
  GripVertical,
  Inbox,
  Leaf,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Palette,
  Pause,
  Play,
  Presentation,
  RefreshCw,
  RotateCcw,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash,
  Trash2,
  X,
} from 'lucide-react';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { App as AntdApp, Popconfirm, Tooltip } from 'antd';
import type { QueueItem } from '../../domain/queueTypes';
import { SORT_FIELD_LABELS, type QueueSortField, type QueueSortRule } from '../../domain/queueSort';
import {
  formatQueueTimestamp,
  resolveQueueTimeField,
  shouldShowQueueTimeColumn,
} from '../../domain/queueTimeColumn';
import { describePageRange, type BatchPageRangeRequest } from '../../domain/pageRange';
import { previewUnsupportedReason } from '../../domain/previewSupport';
import {
  buildDragPreview,
  resolveNearestRowIndex,
  type DragRowMetrics,
} from '../../domain/queueDragPreview';
import { FloatingSelect } from '../../components/FloatingSelect';
import {
  calculateBatchMetrics,
  buildPaperSourceChoices,
  describeExcelOrientation,
  describeExcelScaleMode,
  describePageScaleMode,
  describePaperSource,
  effectiveSidesMode,
  mergePrintSettings,
  resolveDuplexAvailability,
  resolvePageScaleAvailability,
  resolvePaperSourceAvailability,
  supportsDuplexForKind,
  supportsExcelPageOptions,
  supportsPptLayout,
  type ExcelOrientation,
  type ExcelScaleMode,
  type FileSettingsOverride,
  type PageScaleMode,
  type PptLayout,
  type PrintSettings,
} from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';

export interface PrintQueueProps {
  items: QueueItem[];
  globalSettings: PrintSettings;
  isPrinting: boolean;
  /** 批次暂停中：按钮切换为「继续」，仍可停止。 */
  isPaused: boolean;
  /** 批次实时进度（已完成份数 / 本批总份数）。 */
  batchProgress?: { completed: number; total: number } | null;
  /** 批量页码探测转换进度文案（多份 Office 转换时展示）。 */
  batchRangeProgressText?: string | null;
  colorEnabled?: boolean;
  duplexEnabled?: boolean;
  printer?: SystemPrinter;
  /** 用户自填的纸盒纸型标注，按打印机隔离。 */
  paperSourceLabels?: PaperSourceLabelMap;
  onRemove: (id: string) => void;
  onBatchRemove: (ids: string[]) => void;
  onOpenSettings: (id: string) => void;
  /** 列表页快捷预览：只查看页面，不进入单文件设置抽屉。 */
  onPreview: (id: string) => void;
  onUpdateOverride: (id: string, override: FileSettingsOverride) => void;
  onBatchUpdateOverride: (ids: string[], patch: Partial<FileSettingsOverride>) => void;
  onApplyBatchPageRange: (ids: string[], request: BatchPageRangeRequest) => Promise<void>;
  onClearQueue: () => void;
  onStartPrint: () => void;
  onPausePrint: () => void;
  onResumePrint: () => void;
  onCancelPrint: () => void;
  sortRule: QueueSortRule | null;
  manualOrder: boolean;
  onApplySort: (rule: QueueSortRule) => void;
  onReorder: (id: string, toIndex: number) => void;
  printDisabled?: boolean;
  onPickFiles?: () => void;
}

const BATCH_PAGE_RANGE_OPTIONS: Array<{
  value: 'all' | 'odd' | 'even' | 'first' | 'custom';
  label: string;
}> = [
  { value: 'all', label: '全部页' },
  { value: 'odd', label: '仅奇数页' },
  { value: 'even', label: '仅偶数页' },
  { value: 'first', label: '只打前 N 页' },
  { value: 'custom', label: '自定义页码区间' },
];

interface QueueCheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: (nextChecked: boolean, shiftKey: boolean) => void;
}

/** 2.0 统一圆角矢量复选框：保留原生无障碍与键盘能力，同时支持全选框半选态。 */
function QueueCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  ariaLabel,
  onToggle,
}: QueueCheckboxProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const shiftKeyRef = useRef(false);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate && !checked;
    }
  }, [checked, indeterminate]);

  return (
    <label
      className={`ui-checkbox ${checked ? 'is-checked' : ''} ${
        indeterminate && !checked ? 'is-indeterminate' : ''
      } ${disabled ? 'is-disabled' : ''}`}
      onClick={(event: ReactMouseEvent<HTMLLabelElement>) => {
        shiftKeyRef.current = event.shiftKey;
        event.stopPropagation();
      }}
    >
      <input
        ref={inputRef}
        type="checkbox"
        className="ui-checkbox-native"
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          const withShift = shiftKeyRef.current;
          shiftKeyRef.current = false;
          onToggle(event.target.checked, withShift);
        }}
      />
      <span className="ui-checkbox-box" aria-hidden="true">
        {checked ? (
          <Check size={11} strokeWidth={3} />
        ) : indeterminate ? (
          <Minus size={11} strokeWidth={3} />
        ) : null}
      </span>
    </label>
  );
}

function getKindInfo(kind: QueueItem['kind']) {
  switch (kind) {
    case 'pdf':
      return { className: 'file-type-pdf', text: 'PDF' };
    case 'excel':
      return { className: 'file-type-excel', text: 'XLSX' };
    case 'word':
      return { className: 'file-type-word', text: 'DOC' };
    case 'powerpoint':
      return { className: 'file-type-ppt', text: 'PPT' };
    case 'image':
      return { className: 'file-type-img', text: 'IMG' };
    case 'text':
      return { className: 'file-type-txt', text: 'TXT' };
    default:
      return { className: 'file-type-txt', text: 'FILE' };
  }
}

function renderStatusBadge(status: QueueItem['status'], errorMessage?: string) {
  if (status === 'printing') {
    return (
      <span className="status-badge status-printing">
        <Loader2 size={12} className="spin" /> 正在打印
      </span>
    );
  }
  if (status === 'succeeded') {
    return (
      <span className="status-badge status-success">
        <Check size={12} /> 打印成功
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <div className="status-cell">
        <span className="status-badge status-failed">
          <X size={12} /> 打印失败
        </span>
        {errorMessage && (
          <Tooltip title={errorMessage} placement="topLeft">
            <span className="error-msg">{errorMessage}</span>
          </Tooltip>
        )}
      </div>
    );
  }
  if (status === 'analyzing') {
    return (
      <span className="status-badge status-analyzing">
        <Loader2 size={12} className="spin" /> 页面分析中
      </span>
    );
  }
  if (status === 'skipped') {
    return <span className="status-badge status-ready">已跳过</span>;
  }
  return <span className="status-badge status-ready">待打印</span>;
}

export function PrintQueue({
  items,
  globalSettings,
  isPrinting,
  isPaused,
  batchProgress = null,
  batchRangeProgressText = null,
  colorEnabled = true,
  duplexEnabled = true,
  printer,
  paperSourceLabels = {},
  onRemove,
  onBatchRemove,
  onOpenSettings,
  onPreview,
  onUpdateOverride,
  onBatchUpdateOverride,
  onApplyBatchPageRange,
  onClearQueue,
  onStartPrint,
  onPausePrint,
  onResumePrint,
  onCancelPrint,
  sortRule,
  manualOrder,
  onApplySort,
  onReorder,
  printDisabled = false,
  onPickFiles,
}: PrintQueueProps) {
  const { message } = AntdApp.useApp();
  const paperSourceChoices = buildPaperSourceChoices(printer, paperSourceLabels);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIndexRef = useRef<number | null>(null);
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const [batchCopies, setBatchCopies] = useState(1);
  const [batchPageRangeMode, setBatchPageRangeMode] = useState<
    'all' | 'odd' | 'even' | 'first' | 'custom'
  >('all');
  const [batchPageCount, setBatchPageCount] = useState(2);
  const [batchPageExpression, setBatchPageExpression] = useState('1-2');
  const [batchPageApplying, setBatchPageApplying] = useState(false);

  const batchMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const dragListRef = useRef<HTMLDivElement | null>(null);
  const dragMetricsRef = useRef<DragRowMetrics[]>([]);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragClientYRef = useRef<number | null>(null);
  const [dragState, setDragState] = useState<{
    id: string;
    fromIndex: number;
    overIndex: number;
    pointerStartY: number;
    offsetY: number;
    rowHeight: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
      }
    };
  }, []);

  // Clean up selected IDs that don't exist anymore
  const validSelectedIds = useMemo(() => {
    const valid = new Set<string>();
    for (const item of items) {
      if (selectedIds.has(item.id)) {
        valid.add(item.id);
      }
    }
    return valid;
  }, [selectedIds, items]);

  const metrics = useMemo(
    () => calculateBatchMetrics(items, globalSettings, duplexEnabled),
    [items, globalSettings, duplexEnabled],
  );

  const isAllSelected = items.length > 0 && validSelectedIds.size === items.length;
  const isIndeterminate = validSelectedIds.size > 0 && !isAllSelected;
  const hasSelection = validSelectedIds.size > 0;

  // 批量操作严格作用于勾选项：未勾选时批量设置/批量删除均不可用
  const targetIds = useMemo(() => Array.from(validSelectedIds), [validSelectedIds]);
  const selectedItems = useMemo(
    () => items.filter((item) => validSelectedIds.has(item.id)),
    [items, validSelectedIds],
  );
  const targetLabel = `已选 ${validSelectedIds.size} 项`;

  // 汇总已选文件的共同有效设置：在批量浮层内高亮当前一致项，点击即亮、反馈明确
  const sharedSelection = useMemo(() => {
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

  // ---- 排序规则与人工拖拽 ----
  const activeSortField: QueueSortField = sortRule?.field ?? 'name';
  const activeSortDirection = sortRule?.direction ?? 'asc';
  const sortDisabled = items.length === 0 || isPrinting;

  const applySort = (field: QueueSortField, direction: 'asc' | 'desc') => {
    onApplySort({ field, direction });
  };

  // 时间列按需出现：只在按时间排序时展开，按名称排序时折成零宽轨道，把宽度留给文件名
  const timeField = resolveQueueTimeField(sortRule);
  const showTimeColumn = shouldShowQueueTimeColumn(sortRule);

  const dragPreview = dragState
    ? buildDragPreview(items.length, dragState.fromIndex, dragState.overIndex, dragState.rowHeight)
    : null;

  const readDragRowMetrics = (): DragRowMetrics[] => {
    const list = dragListRef.current;
    const listRect = list?.getBoundingClientRect();
    const scrollTop = list?.scrollTop ?? 0;
    const rowMetrics: DragRowMetrics[] = [];

    items.forEach((item) => {
      const element = rowRefs.current.get(item.id);
      if (!element) return;
      const rect = element.getBoundingClientRect();
      rowMetrics.push({
        top: rect.top - (listRect?.top ?? 0) + scrollTop,
        height: rect.height,
      });
    });

    return rowMetrics;
  };

  const resolveDropIndex = (clientY: number): number | null => {
    const list = dragListRef.current;
    if (!list) return null;
    const listRect = list.getBoundingClientRect();
    const pointerContentY = clientY - listRect.top + list.scrollTop;
    return resolveNearestRowIndex(pointerContentY, dragMetricsRef.current);
  };

  const handleDragStart = (
    event: ReactPointerEvent<HTMLButtonElement>,
    item: QueueItem,
    index: number,
  ) => {
    if (sortDisabled) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragMetricsRef.current = readDragRowMetrics();
    setDragState({
      id: item.id,
      fromIndex: index,
      overIndex: index,
      pointerStartY: event.clientY,
      offsetY: 0,
      rowHeight: dragMetricsRef.current[index]?.height ?? 0,
    });
  };

  const handleDragMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!dragState) return;
    pendingDragClientYRef.current = event.clientY;
    if (dragRafRef.current !== null) return;
    dragRafRef.current = window.requestAnimationFrame(() => {
      dragRafRef.current = null;
      const clientY = pendingDragClientYRef.current;
      if (clientY === null) return;
      setDragState((current) => {
        if (!current) return null;
        const overIndex = resolveDropIndex(clientY) ?? current.overIndex;
        const offsetY = clientY - current.pointerStartY;
        if (overIndex === current.overIndex && offsetY === current.offsetY) return current;
        return { ...current, overIndex, offsetY };
      });
    });
  };

  const handleDragEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const finalClientY = pendingDragClientYRef.current;
    pendingDragClientYRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (dragState) {
      const targetOverIndex =
        (finalClientY !== null ? resolveDropIndex(finalClientY) : null) ?? dragState.overIndex;
      if (targetOverIndex !== dragState.fromIndex) {
        onReorder(dragState.id, targetOverIndex);
      }
    }
    dragMetricsRef.current = [];
    setDragState(null);
  };

  const handleToggleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(items.map((item) => item.id)));
    } else {
      setSelectedIds(new Set());
    }
  };

  const handleToggleItem = (index: number, id: string, checked: boolean, shiftKey = false) => {
    const next = new Set(validSelectedIds);
    if (shiftKey && lastClickedIndexRef.current !== null && lastClickedIndexRef.current !== index) {
      const start = Math.min(lastClickedIndexRef.current, index);
      const end = Math.max(lastClickedIndexRef.current, index);
      for (let i = start; i <= end; i += 1) {
        const rowId = items[i]?.id;
        if (!rowId) continue;
        if (checked) next.add(rowId);
        else next.delete(rowId);
      }
    } else if (checked) {
      next.add(id);
    } else {
      next.delete(id);
    }
    lastClickedIndexRef.current = index;
    setSelectedIds(next);
  };

  const handleQuickToggleColor = (item: QueueItem) => {
    if (isPrinting) return;
    if (item.kind === 'text' || item.kind === 'unknown') {
      message.info('文本文件由系统关联程序打印，无法强制切换色彩模式');
      return;
    }
    const resolved = mergePrintSettings(globalSettings, item.override);
    if (resolved.colorMode === 'monochrome' && !colorEnabled) {
      message.info('当前打印机不支持彩色打印');
      return;
    }
    const nextColor = resolved.colorMode === 'color' ? 'monochrome' : 'color';
    onUpdateOverride(item.id, {
      ...item.override,
      colorMode: nextColor,
    });
  };

  const handleQuickToggleSides = (item: QueueItem) => {
    if (isPrinting) return;
    const duplex = resolveDuplexAvailability({
      printerDuplexEnabled: duplexEnabled,
      kind: item.kind,
    });
    if (!duplex.enabled) {
      message.info(duplex.reason ?? '当前无法使用双面打印');
      return;
    }
    const resolved = mergePrintSettings(globalSettings, item.override);
    const nextSides = resolved.sidesMode === 'duplex' ? 'simplex' : 'duplex';
    onUpdateOverride(item.id, {
      ...item.override,
      sidesMode: nextSides,
      flipMode: resolved.flipMode || 'longEdge',
    });
  };

  const activeRangeOptionLabel =
    BATCH_PAGE_RANGE_OPTIONS.find((opt) => opt.value === batchPageRangeMode)?.label ?? '全部页';

  const pagesSummaryLabel =
    metrics.unknownPageFilesCount > 0
      ? metrics.totalPages > 0
        ? `${metrics.totalPages}+ 页内容`
        : `${metrics.unknownPageFilesCount} 份页数待测`
      : `${metrics.totalPages} 页内容`;

  const progressBadgeText =
    batchProgress && batchProgress.total > 0
      ? ` (${batchProgress.completed}/${batchProgress.total})`
      : '';

  return (
    <div className="main-workspace-inner">
      {/* 顶部工具条 */}
      <div className="action-toolbar">
        <div className="toolbar-left">
          <div className="batch-selection-box">
            <QueueCheckbox
              checked={isAllSelected}
              indeterminate={isIndeterminate}
              disabled={isPrinting || items.length === 0}
              ariaLabel="全选或取消全选队列文件"
              onToggle={(checked) => handleToggleSelectAll(checked)}
            />
            <span className="selection-count-text">已选 {validSelectedIds.size} 项</span>
          </div>

          <div className="batch-actions-group" ref={batchMenuContainerRef}>
            <Tooltip
              title={
                hasSelection
                  ? undefined
                  : '请先在下方列表勾选文件，再批量配置打印参数'
              }
            >
              <span>
                <button
                  type="button"
                  className={`btn-batch-trigger ${batchMenuOpen ? 'active' : ''}`}
                  disabled={!hasSelection || isPrinting}
                  onClick={() => setBatchMenuOpen((prev) => !prev)}
                >
                  <SlidersHorizontal size={13} />
                  <span>批量设置 {hasSelection ? `(${validSelectedIds.size})` : ''}</span>
                  <ChevronDown size={13} className={`caret-down ${batchMenuOpen ? 'open' : ''}`} />
                </button>
              </span>
            </Tooltip>

            {/* 悬浮弹窗面板 */}
            {batchMenuOpen && (
              <div className="batch-settings-popover">
                <div className="batch-pop-header">
                  <span>批量设置参数 ({targetLabel})</span>
                </div>

                <div className="batch-pop-section">
                  <div className="batch-pop-label">页码范围（仅 PDF / Office）</div>
                  <FloatingSelect
                    value={batchPageRangeMode}
                    options={BATCH_PAGE_RANGE_OPTIONS}
                    onSelect={(nextMode) =>
                      setBatchPageRangeMode(nextMode as typeof batchPageRangeMode)
                    }
                    ariaLabel="批量页码范围预设"
                    triggerClassName="printer-selector-btn batch-range-trigger"
                    triggerTitle="选择批量页码预设"
                    disabled={batchPageApplying}
                    triggerContent={
                      <>
                        <span className="printer-active-name">{activeRangeOptionLabel}</span>
                        <ChevronDown size={14} className="caret-icon" />
                      </>
                    }
                  />
                  {batchPageRangeMode === 'first' && (
                    <div className="batch-page-range-input-row">
                      <span>只打印前</span>
                      <div className="stepper-input batch-range-stepper">
                        <button
                          type="button"
                          className="stepper-btn"
                          disabled={batchPageApplying}
                          aria-label="减少前 N 页数量"
                          onClick={() => setBatchPageCount((c) => Math.max(1, c - 1))}
                        >
                          -
                        </button>
                        <input
                          aria-label="前 N 页的 N"
                          type="text"
                          inputMode="numeric"
                          className="stepper-num-input"
                          value={batchPageCount}
                          disabled={batchPageApplying}
                          onChange={(event) => {
                            const digits = event.target.value.replace(/[^\d]/g, '');
                            setBatchPageCount(digits ? Math.max(1, Number(digits)) : 1);
                          }}
                        />
                        <button
                          type="button"
                          className="stepper-btn"
                          disabled={batchPageApplying}
                          aria-label="增加前 N 页数量"
                          onClick={() => setBatchPageCount((c) => Math.min(9999, c + 1))}
                        >
                          +
                        </button>
                      </div>
                      <span>页</span>
                    </div>
                  )}
                  {batchPageRangeMode === 'custom' && (
                    <input
                      aria-label="自定义页码表达式"
                      className="batch-page-range-expression"
                      value={batchPageExpression}
                      placeholder="例如 1, 3, 5-8"
                      disabled={batchPageApplying}
                      onChange={(event) => setBatchPageExpression(event.target.value)}
                    />
                  )}
                  <div className="batch-page-range-hint">
                    图片、文本会自动跳过；前 N 页按每份文档真实页数自动截断。
                  </div>
                  <button
                    type="button"
                    className="btn-batch-pop active-btn"
                    disabled={batchPageApplying || targetIds.length === 0}
                    onClick={() => void handleApplyBatchPageRange()}
                  >
                    {batchPageApplying
                      ? batchRangeProgressText ?? '正在准备并应用…'
                      : '应用页码范围'}
                  </button>
                </div>

                {/* 色彩设置 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">色彩模式（点击即套用）</div>
                  <div className="batch-pop-btns">
                    <button
                      type="button"
                      className={`btn-batch-pop ${
                        sharedSelection?.sharedColor === 'monochrome' ? 'is-current' : ''
                      }`}
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { colorMode: 'monochrome' });
                      }}
                    >
                      <CircleDot size={12} />
                      <span>设为黑白</span>
                    </button>
                    <button
                      type="button"
                      className={`btn-batch-pop ${
                        sharedSelection?.sharedColor === 'color' ? 'is-current' : ''
                      }`}
                      disabled={!colorEnabled}
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { colorMode: 'color' });
                      }}
                    >
                      <Palette size={12} />
                      <span>设为彩色</span>
                    </button>
                  </div>
                </div>

                {/* 单双面设置 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">单双面与装订</div>
                  <div className="batch-pop-btns">
                    <button
                      type="button"
                      className={`btn-batch-pop ${
                        sharedSelection?.sharedSides === 'simplex' ? 'is-current' : ''
                      }`}
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { sidesMode: 'simplex' });
                      }}
                    >
                      <File size={12} />
                      <span>单面</span>
                    </button>
                    <button
                      type="button"
                      className={`btn-batch-pop ${
                        sharedSelection?.sharedSides === 'duplex-long' ? 'is-current' : ''
                      }`}
                      disabled={!duplexEnabled || duplexTargetIds.length === 0}
                      onClick={() => {
                        onBatchUpdateOverride(duplexTargetIds, {
                          sidesMode: 'duplex',
                          flipMode: 'longEdge',
                        });
                      }}
                    >
                      <BookOpen size={12} />
                      <span>双面长边</span>
                    </button>
                    <button
                      type="button"
                      className={`btn-batch-pop ${
                        sharedSelection?.sharedSides === 'duplex-short' ? 'is-current' : ''
                      }`}
                      disabled={!duplexEnabled || duplexTargetIds.length === 0}
                      onClick={() => {
                        onBatchUpdateOverride(duplexTargetIds, {
                          sidesMode: 'duplex',
                          flipMode: 'shortEdge',
                        });
                      }}
                    >
                      <Files size={12} />
                      <span>双面短边</span>
                    </button>
                  </div>
                </div>

                {/* 纸张来源 */}
                {paperSourceChoices.length > 0 && (
                  <div className="batch-pop-section">
                    <div className="batch-pop-label">纸张来源</div>
                    <div className="batch-pop-btns">
                      {paperSourceChoices.map((choice) => {
                        const isCurrent =
                          sharedSelection?.sharedPaperSource.matched &&
                          sharedSelection.sharedPaperSource.code === choice.code;
                        return (
                          <button
                            key={choice.code ?? 'auto'}
                            type="button"
                            className={`btn-batch-pop ${isCurrent ? 'is-current' : ''}`}
                            onClick={() => {
                              const applicableIds = targetIds.filter((id) => {
                                const target = items.find((entry) => entry.id === id);
                                return target
                                  ? resolvePaperSourceAvailability({
                                      printer,
                                      kind: target.kind,
                                    }).enabled
                                  : false;
                              });
                              if (applicableIds.length === 0) {
                                message.warning('所选文件均无法指定纸张来源');
                                return;
                              }
                              if (applicableIds.length < targetIds.length) {
                                message.warning(
                                  `${targetIds.length - applicableIds.length} 个文件不支持纸张来源，已跳过`,
                                );
                              }
                              onBatchUpdateOverride(applicableIds, {
                                paperSource: choice.code,
                              });
                            }}
                          >
                            {choice.code === null ? <RefreshCw size={11} /> : <Inbox size={11} />}
                            <span>{choice.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 页面缩放 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">页面缩放（仅 PDF / Office）</div>
                  <div className="batch-pop-btns">
                    {(
                      [
                        { mode: 'fit', label: '适合页面', icon: <Maximize2 size={11} /> },
                        { mode: 'actual', label: '实际大小', icon: <Scan size={11} /> },
                        { mode: 'shrink', label: '仅缩小', icon: <Minimize2 size={11} /> },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.mode}
                        type="button"
                        className={`btn-batch-pop ${
                          sharedSelection?.sharedScale === option.mode ? 'is-current' : ''
                        }`}
                        onClick={() => {
                          const applicableIds = targetIds.filter((id) => {
                            const target = items.find((entry) => entry.id === id);
                            return target
                              ? resolvePageScaleAvailability(target.kind).enabled
                              : false;
                          });
                          if (applicableIds.length === 0) {
                            message.warning('所选文件均不支持自定义页面缩放');
                            return;
                          }
                          if (applicableIds.length < targetIds.length) {
                            message.warning(
                              `${targetIds.length - applicableIds.length} 个图片/文本文件不支持页面缩放，已跳过`,
                            );
                          }
                          onBatchUpdateOverride(applicableIds, {
                            pageScaleMode: option.mode as PageScaleMode,
                          });
                        }}
                      >
                        {option.icon}
                        <span>{option.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Excel 表格排版（仅勾选项含 Excel 时展示） */}
                {excelTargetIds.length > 0 && (
                  <div className="batch-pop-section">
                    <div className="batch-pop-label">
                      Excel 页面排版（作用于 {excelTargetIds.length} 个表格）
                    </div>
                    <div className="batch-pop-btns">
                      {(
                        [
                          { mode: 'original', label: '原缩放' },
                          { mode: 'fitAllColumns', label: '所有列一页' },
                          { mode: 'fitSheet', label: '整表一页' },
                          { mode: 'fitAllRows', label: '所有行一页' },
                        ] as const
                      ).map((option) => (
                        <button
                          key={option.mode}
                          type="button"
                          className="btn-batch-pop"
                          onClick={() => {
                            onBatchUpdateOverride(excelTargetIds, {
                              excelScaleMode: option.mode as ExcelScaleMode,
                            });
                          }}
                        >
                          <FileSpreadsheet size={11} />
                          <span>{option.label}</span>
                        </button>
                      ))}
                    </div>
                    <div className="batch-pop-btns">
                      {(
                        [
                          { orientation: 'original', label: '原方向' },
                          { orientation: 'landscape', label: '横向' },
                          { orientation: 'portrait', label: '纵向' },
                        ] as const
                      ).map((option) => (
                        <button
                          key={option.orientation}
                          type="button"
                          className="btn-batch-pop"
                          onClick={() => {
                            onBatchUpdateOverride(excelTargetIds, {
                              excelOrientation: option.orientation as ExcelOrientation,
                            });
                          }}
                        >
                          <span>{option.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* PowerPoint 版面（仅勾选项含 PPT 时展示） */}
                {pptTargetIds.length > 0 && (
                  <div className="batch-pop-section">
                    <div className="batch-pop-label">
                      PPT 版面（作用于 {pptTargetIds.length} 个演示文稿）
                    </div>
                    <div className="batch-pop-btns">
                      {(
                        [
                          { mode: 'slides', label: '每页 1 张' },
                          { mode: 'twoPerPage', label: '每页 2 张' },
                        ] as const
                      ).map((option) => (
                        <button
                          key={option.mode}
                          type="button"
                          className="btn-batch-pop"
                          onClick={() => {
                            onBatchUpdateOverride(pptTargetIds, {
                              pptLayout: option.mode as PptLayout,
                            });
                          }}
                        >
                          <Presentation size={11} />
                          <span>{option.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 批量份数设置 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">打印份数</div>
                  <div className="batch-copies-row">
                    <div className="stepper-input batch-copies-stepper">
                      <button
                        type="button"
                        className="stepper-btn"
                        aria-label="减少批量份数"
                        onClick={() => setBatchCopies((c) => Math.max(1, c - 1))}
                      >
                        -
                      </button>
                      <div className="stepper-val">{batchCopies} 份</div>
                      <button
                        type="button"
                        className="stepper-btn"
                        aria-label="增加批量份数"
                        onClick={() => setBatchCopies((c) => Math.min(99, c + 1))}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      className="btn-batch-pop active-btn batch-copies-apply"
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { copies: batchCopies });
                      }}
                    >
                      应用份数
                    </button>
                  </div>
                </div>

                <div className="batch-pop-divider" />

                <Popconfirm
                  title={`确定移除已勾选的 ${targetIds.length} 个文件吗？`}
                  okText="移除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => {
                    onBatchRemove(targetIds);
                    setSelectedIds(new Set());
                    setBatchMenuOpen(false);
                  }}
                >
                  <button type="button" className="btn-batch-pop btn-batch-pop-danger">
                    <Trash2 size={13} /> 批量移除 ({targetLabel})
                  </button>
                </Popconfirm>
              </div>
            )}

            <Popconfirm
              title={`确定移除已勾选的 ${targetIds.length} 个文件吗？`}
              disabled={!hasSelection || isPrinting}
              okText="移除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => {
                onBatchRemove(targetIds);
                setSelectedIds(new Set());
              }}
            >
              <button
                type="button"
                className="btn-batch btn-batch-danger"
                disabled={!hasSelection || isPrinting}
                aria-label="批量删除已选文件"
                title={hasSelection ? `批量删除已选 ${targetIds.length} 项` : '请先勾选要删除的文件'}
              >
                <Trash2 size={13} />
              </button>
            </Popconfirm>
          </div>

          <div className="sort-controls">
            <ArrowUpDown size={13} className="sort-icon" />
            <FloatingSelect
              value={activeSortField}
              options={(Object.keys(SORT_FIELD_LABELS) as QueueSortField[]).map((field) => ({
                value: field,
                label: SORT_FIELD_LABELS[field],
              }))}
              onSelect={(nextField) =>
                applySort(nextField as QueueSortField, activeSortDirection)
              }
              ariaLabel="排序字段"
              triggerClassName="sort-field-trigger"
              triggerTitle="选择排序字段，切换后立即重排"
              menuClassName="sort-field-menu"
              optionClassName="sort-field-option"
              disabled={sortDisabled}
              triggerContent={
                <>
                  <span>{SORT_FIELD_LABELS[activeSortField]}</span>
                  <ChevronDown size={13} className="sort-field-chevron" />
                </>
              }
            />
            <button
              type="button"
              className="btn-sort-dir"
              disabled={sortDisabled}
              title="切换正序 / 反序，切换后立即重排"
              onClick={() =>
                applySort(
                  activeSortField,
                  activeSortDirection === 'asc' ? 'desc' : 'asc',
                )
              }
            >
              {activeSortDirection === 'asc' ? '↑ 正序' : '↓ 反序'}
            </button>
            {manualOrder && (
              <button
                type="button"
                className="btn-sort-apply"
                disabled={sortDisabled}
                title="放弃手动拖拽顺序，恢复按当前规则自动归位"
                onClick={() => applySort(activeSortField, activeSortDirection)}
              >
                恢复自动归位
              </button>
            )}
            {sortRule && (
              <span
                className={`sort-manual-hint ${manualOrder ? 'is-manual' : 'is-auto'}`}
                title={
                  manualOrder
                    ? '已手动调整顺序；点击「恢复自动归位」可重新按当前规则排序'
                    : '自动归位：新拖入文件按当前排序字段自动就位；拖拽行首手柄即切为手动顺序'
                }
              >
                {manualOrder ? '手动顺序' : '自动归位'}
              </span>
            )}
          </div>
        </div>

        {/* 耗材与纸张智能计算条 */}
        <div className="paper-calculator-bar">
          <div className="eco-stat">
            <Files size={14} />
            <span>{metrics.totalFiles} 个文件</span>
          </div>
          <span className="eco-stat-divider">•</span>
          <div
            className="eco-stat"
            title={
              metrics.unknownPageFilesCount > 0
                ? `其中 ${metrics.unknownPageFilesCount} 个 Office 文档将在预览或打印转换后精确统计页数`
                : undefined
            }
          >
            <BookOpen size={14} />
            <span>{pagesSummaryLabel}</span>
          </div>
          {metrics.savedSheets > 0 && (
            <>
              <span className="eco-stat-divider">•</span>
              <div className="eco-stat eco-stat-highlight">
                <Leaf size={14} />
                <span>
                  节约 {metrics.savedSheets} 张纸 ({metrics.savingPercentage}%)
                </span>
              </div>
            </>
          )}
        </div>

        <div className="toolbar-right">
          <Popconfirm
            title={`确定清空当前队列中的 ${items.length} 个文件吗？`}
            description="清空后所有单文件独立设置也将一并移除。"
            disabled={isPrinting || items.length === 0}
            okText="确认清空"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => {
              onClearQueue();
              setSelectedIds(new Set());
            }}
          >
            <button
              type="button"
              className="btn-ghost-danger"
              disabled={isPrinting || items.length === 0}
            >
              <Trash size={14} /> 清空
            </button>
          </Popconfirm>

          {isPrinting && (
            <button
              type="button"
              className="btn-toolbar-control"
              onClick={isPaused ? onResumePrint : onPausePrint}
            >
              {isPaused ? <Play size={14} /> : <Pause size={14} />}
              <span>{isPaused ? '继续' : '暂停'}</span>
            </button>
          )}
          {isPrinting && (
            <button
              type="button"
              className="btn-toolbar-stop"
              onClick={onCancelPrint}
            >
              <Square size={13} />
              <span>停止</span>
            </button>
          )}
          <button
            type="button"
            className="btn-primary-print"
            disabled={isPrinting || items.length === 0 || printDisabled}
            onClick={onStartPrint}
          >
            {isPrinting ? (
              <>
                {isPaused ? (
                  <Pause size={16} />
                ) : (
                  <Loader2 size={16} className="spin" />
                )}
                <span>
                  {isPaused ? `已暂停${progressBadgeText}` : `打印中${progressBadgeText}`}
                </span>
              </>
            ) : (
              <>
                <Play size={16} fill="currentColor" />
                <span>开始打印</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 队列内容区域 */}
      <div className="queue-content-wrap">
        {items.length === 0 ? (
          <div className="queue-empty-card">
            <div className="empty-icon-wrap">
              <Inbox size={44} />
            </div>
            <div className="empty-title">队列为空</div>
            <div className="empty-subtitle">
              请在左侧拖放文件/文件夹、点击选择，或通过 Windows 资源管理器右键菜单追加
            </div>
            {onPickFiles && (
              <button
                type="button"
                className="btn-secondary empty-pick-btn"
                onClick={onPickFiles}
              >
                选择文件追加
              </button>
            )}
          </div>
        ) : (
          <div className={`queue-table-card ${showTimeColumn ? 'show-time' : ''}`}>
            <div className="table-header-row">
              <span className="drag-header" title="序号即打印顺序，按住行首手柄可拖动调整">顺序</span>
              <span>选</span>
              <span>文件名称与路径</span>
              <span>页数</span>
              <span
                className="time-col-header"
                aria-hidden={!showTimeColumn}
                title={timeField === null ? undefined : `当前按${SORT_FIELD_LABELS[timeField]}排序`}
              >
                {timeField === null ? null : SORT_FIELD_LABELS[timeField]}
              </span>
              <span>打印参数 (快捷微调)</span>
              <span>当前状态</span>
              <span>操作</span>
            </div>

            <div className={`queue-list ${dragState ? 'is-dragging' : ''}`} ref={dragListRef}>
              {items.map((item, index) => {
                const isSelected = validSelectedIds.has(item.id);
                const resolved = mergePrintSettings(globalSettings, item.override);
                const isColorLocked = item.kind === 'text' || item.kind === 'unknown';
                const isColorOverridden = item.override.colorMode !== undefined && !isColorLocked;
                const isSidesOverridden = item.override.sidesMode !== undefined;
                const isRangeOverridden = item.override.pageRange !== undefined;
                const isCopiesOverridden = item.override.copies !== undefined;
                const isPaperSourceOverridden = item.override.paperSource !== undefined;
                const itemPaperSourceAvailability = resolvePaperSourceAvailability({
                  printer,
                  kind: item.kind,
                });
                const effectivePaperSource = itemPaperSourceAvailability.enabled
                  ? resolved.paperSource
                  : null;
                const itemPageScaleAvailability = resolvePageScaleAvailability(item.kind);
                const isPageScaleOverridden =
                  item.override.pageScaleMode !== undefined && itemPageScaleAvailability.enabled;
                const showPageScaleChip =
                  itemPageScaleAvailability.enabled &&
                  (isPageScaleOverridden || resolved.pageScaleMode !== 'fit');
                const isExcelItem = supportsExcelPageOptions(item.kind);
                const hasExcelScale =
                  isExcelItem &&
                  item.override.excelScaleMode !== undefined &&
                  item.override.excelScaleMode !== 'original';
                const hasExcelOrientation =
                  isExcelItem &&
                  item.override.excelOrientation !== undefined &&
                  item.override.excelOrientation !== 'original';
                const hasPptLayout =
                  supportsPptLayout(item.kind) &&
                  item.override.pptLayout !== undefined &&
                  item.override.pptLayout !== 'slides';
                const excelSummaryParts: string[] = [];
                if (hasExcelScale) {
                  excelSummaryParts.push(describeExcelScaleMode(item.override.excelScaleMode));
                }
                if (hasExcelOrientation) {
                  excelSummaryParts.push(describeExcelOrientation(item.override.excelOrientation));
                }
                const kindInfo = getKindInfo(item.kind);
                const previewBlockedReason = previewUnsupportedReason(item.kind);
                const itemDuplex = resolveDuplexAvailability({
                  printerDuplexEnabled: duplexEnabled,
                  kind: item.kind,
                });
                const effectiveSides = effectiveSidesMode(resolved.sidesMode, itemDuplex);
                const hasAnyOverride =
                  isColorOverridden ||
                  isSidesOverridden ||
                  isRangeOverridden ||
                  isCopiesOverridden ||
                  (isPaperSourceOverridden && itemPaperSourceAvailability.enabled) ||
                  isPageScaleOverridden ||
                  hasExcelScale ||
                  hasExcelOrientation ||
                  hasPptLayout;

                const rowTime =
                  timeField === null
                    ? null
                    : formatQueueTimestamp(
                        timeField === 'modified' ? item.modifiedAt : item.createdAt,
                      );

                const previewRow = dragPreview ? dragPreview[index] : null;
                const isDragSource = dragState?.id === item.id;
                const rowShift = isDragSource
                  ? (dragState?.offsetY ?? 0)
                  : (previewRow?.shift ?? 0);
                const displayIndex = previewRow ? previewRow.displayIndex : index;

                return (
                  <div
                    key={item.id}
                    ref={(element) => {
                      if (element) {
                        rowRefs.current.set(item.id, element);
                      } else {
                        rowRefs.current.delete(item.id);
                      }
                    }}
                    className={`queue-row ${isSelected ? 'selected' : ''} ${
                      item.status === 'printing' ? 'printing' : ''
                    } ${item.status === 'failed' ? 'failed' : ''} ${
                      isDragSource ? 'dragging' : ''
                    } ${dragState && !isDragSource ? 'drag-shifting' : ''}`}
                    style={dragState ? { transform: `translateY(${rowShift}px)` } : undefined}
                    onDoubleClick={(event) => {
                      if (isPrinting) return;
                      const target = event.target as HTMLElement;
                      if (
                        target.closest(
                          'button, input, label, .quick-chip, .scope-reset-btn',
                        )
                      ) {
                        return;
                      }
                      if (previewBlockedReason === null) {
                        onPreview(item.id);
                      } else {
                        onOpenSettings(item.id);
                      }
                    }}
                  >
                    <button
                      type="button"
                      className="row-drag-handle"
                      title={`第 ${displayIndex + 1} 位，按住拖拽可调整打印顺序`}
                      aria-label={`调整 ${item.fileName} 的打印顺序`}
                      disabled={sortDisabled}
                      onPointerDown={(event) => handleDragStart(event, item, index)}
                      onPointerMove={handleDragMove}
                      onPointerUp={handleDragEnd}
                      onPointerCancel={handleDragEnd}
                    >
                      <span className="row-order-index">{displayIndex + 1}</span>
                      <GripVertical size={12} />
                    </button>

                    <div className="row-check-cell">
                      <QueueCheckbox
                        checked={isSelected}
                        disabled={isPrinting}
                        ariaLabel={`勾选 ${item.fileName}（按住 Shift 点击可区间连选）`}
                        onToggle={(checked, shiftKey) =>
                          handleToggleItem(index, item.id, checked, shiftKey)
                        }
                      />
                    </div>

                    <div
                      className="file-info-cell"
                      title="双击快速预览或打开单文件设置"
                    >
                      <div className={`file-type-icon ${kindInfo.className}`}>
                        {kindInfo.text}
                      </div>
                      <div className="file-meta-col">
                        <span className="file-name-text" title={item.fileName}>
                          {item.fileName}
                        </span>
                        <span className="file-path-text" title={item.path}>
                          {item.path}
                        </span>
                      </div>
                    </div>

                    <div>
                      <span className="page-count-badge">
                        <FileText size={12} className="page-count-icon" />
                        {item.pageCount !== null ? `${item.pageCount} 页` : '待测'}
                      </span>
                    </div>

                    {/* 时间列：仅在按时间排序时展开，其余模式折成零宽轨道 */}
                    <div
                      className="time-cell"
                      aria-hidden={!showTimeColumn}
                      title={
                        timeField === null
                          ? undefined
                          : `${SORT_FIELD_LABELS[timeField]}：${rowTime ? rowTime.full : '未知'}`
                      }
                    >
                      {rowTime ? (
                        <>
                          <span className="time-cell-date">{rowTime.date}</span>
                          <span className="time-cell-clock">{rowTime.clock}</span>
                        </>
                      ) : (
                        <span className="time-cell-date time-cell-unknown">—</span>
                      )}
                    </div>

                    <div className="inline-settings-cell">
                      <div className="quick-toggle-bar">
                        <span
                          className={`quick-chip is-toggle ${
                            isColorOverridden ? 'active-override' : ''
                          } ${isColorLocked ? 'locked' : ''}`}
                          onClick={() => handleQuickToggleColor(item)}
                          title={
                            isColorLocked
                              ? '文本由关联程序打印，无法强制切换色彩'
                              : '点击直接切换黑白 / 彩色'
                          }
                        >
                          {resolved.colorMode === 'color' && !isColorLocked ? (
                            <>
                              <Palette size={11} />
                              <span>彩色</span>
                            </>
                          ) : (
                            <>
                              <CircleDot size={11} />
                              <span>{isColorLocked ? '随关联程序' : '黑白'}</span>
                            </>
                          )}
                        </span>
                        <span
                          className={`quick-chip is-toggle ${
                            isSidesOverridden ? 'active-override' : ''
                          } ${itemDuplex.enabled ? '' : 'locked'}`}
                          onClick={() => handleQuickToggleSides(item)}
                          title={
                            itemDuplex.enabled
                              ? '点击直接切换单面 / 双面'
                              : `${itemDuplex.reason}；已按实际能力显示为单面`
                          }
                        >
                          {effectiveSides === 'duplex' ? (
                            <>
                              <BookOpen size={11} />
                              <span>
                                双面({resolved.flipMode === 'shortEdge' ? '短边' : '长边'})
                              </span>
                            </>
                          ) : (
                            <>
                              <File size={11} />
                              <span>{itemDuplex.enabled ? '单面' : '单面(受限)'}</span>
                            </>
                          )}
                        </span>
                        {isCopiesOverridden && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中修改份数"
                          >
                            {resolved.copies} 份
                          </span>
                        )}
                        {isPaperSourceOverridden && itemPaperSourceAvailability.enabled && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中修改纸张来源"
                          >
                            <Inbox size={11} />
                            <span>
                              {describePaperSource(printer, effectivePaperSource, paperSourceLabels)}
                            </span>
                          </span>
                        )}
                        {showPageScaleChip && (
                          <span
                            className={`quick-chip ${isPageScaleOverridden ? 'active-override' : ''}`}
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中调整页面缩放"
                          >
                            <Maximize2 size={11} />
                            <span>{describePageScaleMode(resolved.pageScaleMode)}</span>
                          </span>
                        )}
                        {excelSummaryParts.length > 0 && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中调整 Excel 页面排版"
                          >
                            <FileSpreadsheet size={11} />
                            <span>{excelSummaryParts.join(' · ')}</span>
                          </span>
                        )}
                        {hasPptLayout && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中调整 PPT 版面"
                          >
                            <Presentation size={11} />
                            <span>每页 2 张</span>
                          </span>
                        )}
                        <span
                          className={`quick-chip ${isRangeOverridden ? 'active-override' : ''}`}
                          onClick={() => onOpenSettings(item.id)}
                          title="点击在抽屉中配置自定义页码"
                        >
                          {describePageRange(resolved.pageRange)}
                        </span>
                      </div>
                      <div className="scope-note-row">
                        <span className="scope-note">
                          {hasAnyOverride ? (
                            <>
                              <Sparkles size={10} className="scope-override-icon" /> 独立覆盖
                            </>
                          ) : (
                            '· 继承公共设置'
                          )}
                        </span>
                        {hasAnyOverride && !isPrinting && (
                          <button
                            type="button"
                            className="scope-reset-btn"
                            title="清除此文件的所有独立覆盖，恢复继承左侧公共设置"
                            onClick={() => onUpdateOverride(item.id, {})}
                          >
                            <RotateCcw size={10} />
                            <span>恢复默认</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="status-cell">
                      {renderStatusBadge(item.status, item.errorMessage)}
                    </div>

                    <div className="actions-cell">
                      {previewBlockedReason === null ? (
                        <Tooltip title="快速预览（只看页面，不改设置）" mouseEnterDelay={0.35}>
                          <button
                            type="button"
                            className="btn-row-action preview"
                            aria-label={`快速预览 ${item.fileName}`}
                            disabled={isPrinting}
                            onClick={() => onPreview(item.id)}
                          >
                            <Eye size={14} />
                          </button>
                        </Tooltip>
                      ) : (
                        <Tooltip title={previewBlockedReason} placement="top">
                          <span
                            className="row-action-note"
                            role="note"
                            aria-label={`${item.fileName} 不支持页面预览：${previewBlockedReason}`}
                          >
                            <EyeOff size={13} />
                          </span>
                        </Tooltip>
                      )}
                      <Tooltip title="单文件高级设置" mouseEnterDelay={0.35}>
                        <button
                          type="button"
                          className="btn-row-action"
                          aria-label={`单文件高级设置 ${item.fileName}`}
                          disabled={isPrinting}
                          onClick={() => onOpenSettings(item.id)}
                        >
                          <SlidersHorizontal size={14} />
                        </button>
                      </Tooltip>
                      <Tooltip title="移除此文件" mouseEnterDelay={0.35}>
                        <button
                          type="button"
                          className="btn-row-action danger"
                          aria-label={`移除 ${item.fileName}`}
                          disabled={isPrinting}
                          onClick={() => onRemove(item.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
