import {
  ArrowUpDown,
  BookOpen,
  ChevronDown,
  Copy,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Files,
  GripVertical,
  Image as ImageIcon,
  Inbox,
  Leaf,
  Loader2,
  Palette,
  Pause,
  Play,
  SlidersHorizontal,
  Trash,
  Trash2,
  Square,
  Eye,
  EyeOff,
} from 'lucide-react';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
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
import { Button, Tooltip, message } from 'antd';
import {
  calculateBatchMetrics,
  buildPaperSourceChoices,
  describeExcelOrientation,
  describeExcelScaleMode,
  describePageScaleMode,
  describePaperSource,
  effectiveSidesMode,
  hasFileOverride,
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

interface PrintQueueProps {
  items: QueueItem[];
  globalSettings: PrintSettings;
  isPrinting: boolean;
  /** 批次暂停中：按钮切换为「继续」，仍可停止。 */
  isPaused: boolean;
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
        <Loader2 size={12} className="spin" /> 正在打印...
      </span>
    );
  }
  if (status === 'succeeded') {
    return (
      <span className="status-badge status-success">
        ✓ 打印成功
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <div className="status-cell">
        <span className="status-badge status-failed">
          ✕ 打印失败
        </span>
        {errorMessage && <span className="error-msg" title={errorMessage}>{errorMessage}</span>}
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
  return (
    <span className="status-badge status-ready">
      待打印
    </span>
  );
}

export function PrintQueue({
  items,
  globalSettings,
  isPrinting,
  isPaused,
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

  const paperSourceChoices = buildPaperSourceChoices(printer, paperSourceLabels);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const [batchCopies, setBatchCopies] = useState(1);
  const [batchPageRangeMode, setBatchPageRangeMode] = useState<'all' | 'odd' | 'even' | 'first' | 'custom'>('all');
  const [batchPageCount, setBatchPageCount] = useState(2);
  const [batchPageExpression, setBatchPageExpression] = useState('1-2');
  const [batchPageApplying, setBatchPageApplying] = useState(false);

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
  const batchMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const dragListRef = useRef<HTMLDivElement | null>(null);
  const dragMetricsRef = useRef<DragRowMetrics[]>([]);
  const [dragState, setDragState] = useState<{
    id: string;
    fromIndex: number;
    overIndex: number;
    /** 按下时的指针 Y：被拖行据此跟随指针 */
    pointerStartY: number;
    /** 被拖行当前跟随位移（px，正值向下） */
    offsetY: number;
    /** 被拖行高度：其它行按这个量让出空位 */
    rowHeight: number;
  } | null>(null);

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
  const hasSelection = validSelectedIds.size > 0;

  // 批量操作严格作用于勾选项：未勾选时批量设置/批量删除均不可用
  const targetIds = useMemo(() => Array.from(validSelectedIds), [validSelectedIds]);

  const targetLabel = `已选 ${validSelectedIds.size} 项`;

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

  // Close floating batch menu on outside click or escape
  useEffect(() => {
    if (!batchMenuOpen) return;

    const handlePointerDownOutside = (event: MouseEvent) => {
      if (
        batchMenuContainerRef.current &&
        !batchMenuContainerRef.current.contains(event.target as Node)
      ) {
        setBatchMenuOpen(false);
      }
    };

    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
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

  /**
   * 拖动中的活体预览：被拖行跟指针走，跨过的行按被拖行高度让位，序号同步预览位。
   * 位移与序号由 domain/queueDragPreview 的纯函数计算，drop 时只提交落点下标。
   */
  const dragPreview = dragState
    ? buildDragPreview(items.length, dragState.fromIndex, dragState.overIndex, dragState.rowHeight)
    : null;

  /** 拖拽开始时抓一份行几何：折算成「相对滚动内容顶部」的坐标，拖动中滚动也不会失准。 */
  const readDragRowMetrics = (): DragRowMetrics[] => {
    const list = dragListRef.current;
    const listRect = list?.getBoundingClientRect();
    const scrollTop = list?.scrollTop ?? 0;
    const metrics: DragRowMetrics[] = [];

    items.forEach((item) => {
      const element = rowRefs.current.get(item.id);
      if (!element) return;
      const rect = element.getBoundingClientRect();
      metrics.push({
        top: rect.top - (listRect?.top ?? 0) + scrollTop,
        height: rect.height,
      });
    });

    return metrics;
  };

  /** 指针落在第几行：取行中心最近的一行，不要求精确命中。 */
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
    const overIndex = resolveDropIndex(event.clientY) ?? dragState.overIndex;
    const offsetY = event.clientY - dragState.pointerStartY;
    if (overIndex === dragState.overIndex && offsetY === dragState.offsetY) return;
    setDragState({ ...dragState, overIndex, offsetY });
  };

  const handleDragEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (dragState && dragState.overIndex !== dragState.fromIndex) {
      onReorder(dragState.id, dragState.overIndex);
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

  const handleToggleItem = (id: string, checked: boolean) => {
    const next = new Set(validSelectedIds);
    if (checked) {
      next.add(id);
    } else {
      next.delete(id);
    }
    setSelectedIds(next);
  };

  const handleQuickToggleColor = (item: QueueItem) => {
    if (isPrinting) return;
    const resolved = mergePrintSettings(globalSettings, item.override);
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

  return (
    <div className="main-workspace-inner">
      {/* 顶部工具条 */}
      <div className="action-toolbar">
        <div className="toolbar-left">
          <div className="batch-selection-box">
            <input
              type="checkbox"
              className="checkbox"
              checked={isAllSelected}
              disabled={isPrinting || items.length === 0}
              onChange={(e) => handleToggleSelectAll(e.target.checked)}
            />
            <span className="selection-count-text">已选 {validSelectedIds.size} 项</span>
          </div>

          <div className="batch-actions-group" ref={batchMenuContainerRef}>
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

            {/* 悬浮弹窗面板 */}
            {batchMenuOpen && (
              <div className="batch-settings-popover">
                <div className="batch-pop-header">
                  <span>批量设置参数 ({targetLabel})</span>
                </div>

                <div className="batch-pop-section">
                  <div className="batch-pop-label">页码范围（仅 PDF / Office）</div>
                  <select
                    aria-label="批量页码范围预设"
                    className="batch-page-range-select"
                    value={batchPageRangeMode}
                    disabled={batchPageApplying}
                    onChange={(event) =>
                      setBatchPageRangeMode(event.target.value as typeof batchPageRangeMode)
                    }
                  >
                    <option value="all">全部页</option>
                    <option value="odd">仅奇数页</option>
                    <option value="even">仅偶数页</option>
                    <option value="first">只打前 N 页</option>
                    <option value="custom">自定义页码</option>
                  </select>
                  {batchPageRangeMode === 'first' && (
                    <label className="batch-page-range-input-row">
                      <span>前</span>
                      <input
                        aria-label="前 N 页的 N"
                        type="number"
                        min={1}
                        max={999999}
                        value={batchPageCount}
                        disabled={batchPageApplying}
                        onChange={(event) => setBatchPageCount(Number(event.target.value))}
                      />
                      <span>页</span>
                    </label>
                  )}
                  {batchPageRangeMode === 'custom' && (
                    <input
                      aria-label="自定义页码表达式"
                      className="batch-page-range-expression"
                      value={batchPageExpression}
                      placeholder="例如 1,3,5-8"
                      disabled={batchPageApplying}
                      onChange={(event) => setBatchPageExpression(event.target.value)}
                    />
                  )}
                  <div className="batch-page-range-hint">
                    图片、文本等其他类型会跳过并提示；前 N 页按每份文档页数截断。
                  </div>
                  <button
                    type="button"
                    className="btn-batch-pop active-btn"
                    disabled={batchPageApplying || targetIds.length === 0}
                    onClick={() => void handleApplyBatchPageRange()}
                  >
                    {batchPageApplying ? '正在准备并应用…' : '应用页码范围'}
                  </button>
                </div>

                {/* 色彩设置 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">色彩模式</div>
                  <div className="batch-pop-btns">
                    <button
                      type="button"
                      className="btn-batch-pop"
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { colorMode: 'monochrome' });
                      }}
                    >
                      ⚫ 设为黑白
                    </button>
                    <button
                      type="button"
                      className="btn-batch-pop"
                      disabled={!colorEnabled}
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { colorMode: 'color' });
                      }}
                    >
                      🎨 设为彩色
                    </button>
                  </div>
                </div>

                {/* 单双面设置 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">单双面与装订</div>
                  <div className="batch-pop-btns">
                    <button
                      type="button"
                      className="btn-batch-pop"
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { sidesMode: 'simplex' });
                      }}
                    >
                      📃 单面
                    </button>
                    <button
                      type="button"
                      className="btn-batch-pop"
                      disabled={!duplexEnabled || duplexTargetIds.length === 0}
                      onClick={() => {
                        onBatchUpdateOverride(duplexTargetIds, {
                          sidesMode: 'duplex',
                          flipMode: 'longEdge',
                        });
                      }}
                    >
                      📄 双面长边
                    </button>
                    <button
                      type="button"
                      className="btn-batch-pop"
                      disabled={!duplexEnabled || duplexTargetIds.length === 0}
                      onClick={() => {
                        onBatchUpdateOverride(duplexTargetIds, {
                          sidesMode: 'duplex',
                          flipMode: 'shortEdge',
                        });
                      }}
                    >
                      📑 双面短边
                    </button>
                  </div>
                </div>

                {/* 纸张来源 */}
                {paperSourceChoices.length > 0 && (
                  <div className="batch-pop-section">
                    <div className="batch-pop-label">纸张来源</div>
                    <div className="batch-pop-btns">
                      {paperSourceChoices.map((choice) => (
                        <button
                          key={choice.code ?? 'auto'}
                          type="button"
                          className="btn-batch-pop"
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
                          {choice.code === null ? '🔄' : '📥'} {choice.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 页面缩放 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">页面缩放（仅 PDF / Office）</div>
                  <div className="batch-pop-btns">
                    {(
                      [
                        { mode: 'fit', label: '📐 适合页面' },
                        { mode: 'actual', label: '📏 实际大小' },
                        { mode: 'shrink', label: '↘ 仅缩小' },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.mode}
                        type="button"
                        className="btn-batch-pop"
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
                        {option.label}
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
                          {option.label}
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
                          {option.label}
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
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 批量份数设置 */}
                <div className="batch-pop-section">
                  <div className="batch-pop-label">打印份数</div>
                  <div className="batch-copies-row">
                    <div className="stepper-input" style={{ width: '100px' }}>
                      <button
                        type="button"
                        className="stepper-btn"
                        onClick={() => setBatchCopies((c) => Math.max(1, c - 1))}
                      >
                        -
                      </button>
                      <div className="stepper-val">{batchCopies} 份</div>
                      <button
                        type="button"
                        className="stepper-btn"
                        onClick={() => setBatchCopies((c) => Math.min(99, c + 1))}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      className="btn-batch-pop active-btn"
                      style={{ flex: 1 }}
                      onClick={() => {
                        onBatchUpdateOverride(targetIds, { copies: batchCopies });
                      }}
                    >
                      应用份数
                    </button>
                  </div>
                </div>

                <div className="batch-pop-divider" />

                <button
                  type="button"
                  className="btn-batch-pop btn-batch-pop-danger"
                  onClick={() => {
                    onBatchRemove(targetIds);
                    setSelectedIds(new Set());
                    setBatchMenuOpen(false);
                  }}
                >
                  <Trash2 size={13} /> 批量移除 ({targetLabel})
                </button>
              </div>
            )}

            <button
              type="button"
              className="btn-batch btn-batch-danger"
              disabled={!hasSelection || isPrinting}
              onClick={() => {
                onBatchRemove(targetIds);
                setSelectedIds(new Set());
              }}
              title="批量删除"
            >
              <Trash2 size={13} />
            </button>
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
            <button
              type="button"
              className="btn-sort-apply"
              disabled={sortDisabled}
              title="按当前规则强制重排，会覆盖手动拖拽的顺序"
              onClick={() => applySort(activeSortField, activeSortDirection)}
            >
              重排
            </button>
            {sortRule && (
              <span
                className={`sort-manual-hint ${manualOrder ? 'is-manual' : 'is-auto'}`}
                title={
                  manualOrder
                    ? '已手动调整顺序；点「重排」可恢复按当前规则自动归位'
                    : '自动归位：新拖入的文件按当前排序字段就位；拖拽行首手柄即切为手动'
                }
              >
                {manualOrder ? '手动顺序' : '自动'}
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
          <div className="eco-stat">
            <BookOpen size={14} />
            <span>{metrics.totalPages} 页内容</span>
          </div>
          {metrics.savedSheets > 0 && (
            <>
              <span className="eco-stat-divider">•</span>
              <div className="eco-stat eco-stat-highlight">
                <Leaf size={14} />
                <span>
                  🌱 双面节约 {metrics.savedSheets} 页 ({metrics.savingPercentage}%)
                </span>
              </div>
            </>
          )}
        </div>

        <div className="toolbar-right">
          <button
            type="button"
            className="btn-ghost-danger"
            disabled={isPrinting || items.length === 0}
            onClick={onClearQueue}
          >
            <Trash size={14} /> 清空
          </button>

          {isPrinting && (
            <Button
              size="small"
              icon={isPaused ? <Play size={14} /> : <Pause size={14} />}
              onClick={isPaused ? onResumePrint : onPausePrint}
            >
              {isPaused ? '继续' : '暂停'}
            </Button>
          )}
          {isPrinting && (
            <Button size="small" danger icon={<Square size={14} />} onClick={onCancelPrint}>
              停止
            </Button>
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
                <span>{isPaused ? '已暂停' : '打印中...'}</span>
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
              请在左侧拖放文件、选择文件或通过 Windows 资源管理器右键“发送到”追加
            </div>
            {onPickFiles && (
              <button
                type="button"
                className="btn-secondary"
                style={{ marginTop: '12px', padding: '0 12px' }}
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
                const isColorOverridden = item.override.colorMode !== undefined;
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
                      <input
                        type="checkbox"
                        className="checkbox"
                        checked={isSelected}
                        disabled={isPrinting}
                        onChange={(e) => handleToggleItem(item.id, e.target.checked)}
                      />
                    </div>


                    <div className="file-info-cell">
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
                        <FileText size={12} style={{ opacity: 0.6 }} />
                        {item.pageCount !== null ? `${item.pageCount} 页` : '—'}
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
                          className={`quick-chip ${isColorOverridden ? 'active-override' : ''}`}
                          onClick={() => handleQuickToggleColor(item)}
                          title="点击快速切换色彩模式"
                        >
                          {resolved.colorMode === 'color' ? '🎨 彩色' : '⚫ 黑白'}
                        </span>
                        <span
                          className={`quick-chip ${isSidesOverridden ? 'active-override' : ''} ${
                            itemDuplex.enabled ? '' : 'locked'
                          }`}
                          onClick={() => handleQuickToggleSides(item)}
                          title={
                            itemDuplex.enabled
                              ? '点击快速切换单双面'
                              : `${itemDuplex.reason}；已按实际能力显示为单面`
                          }
                        >
                          {effectiveSides === 'duplex'
                            ? `📄 双面(${resolved.flipMode === 'shortEdge' ? '短边' : '长边'})`
                            : itemDuplex.enabled
                              ? '📃 单面'
                              : '📃 单面（类型限制）'}
                        </span>
                        {isCopiesOverridden && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="份数覆盖"
                          >
                            {resolved.copies} 份
                          </span>
                        )}
                        {isPaperSourceOverridden && itemPaperSourceAvailability.enabled && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="纸张来源覆盖"
                          >
                            📥 {describePaperSource(printer, effectivePaperSource, paperSourceLabels)}
                          </span>
                        )}
                        {showPageScaleChip && (
                          <span
                            className={`quick-chip ${isPageScaleOverridden ? 'active-override' : ''}`}
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中调整页面缩放"
                          >
                            📐 {describePageScaleMode(resolved.pageScaleMode)}
                          </span>
                        )}
                        {excelSummaryParts.length > 0 && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中调整 Excel 页面排版"
                          >
                            📊 {excelSummaryParts.join(' · ')}
                          </span>
                        )}
                        {hasPptLayout && (
                          <span
                            className="quick-chip active-override"
                            onClick={() => onOpenSettings(item.id)}
                            title="点击在抽屉中调整 PPT 版面"
                          >
                            🖼 每页 2 张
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
                      <span className="scope-note">
                        {isColorOverridden ||
                        isSidesOverridden ||
                        isRangeOverridden ||
                        isCopiesOverridden ||
                        (isPaperSourceOverridden && itemPaperSourceAvailability.enabled) ||
                        isPageScaleOverridden ||
                        hasExcelScale ||
                        hasExcelOrientation || hasPptLayout
                          ? '⚡ 含有独立覆盖'
                          : '· 继承公共设置'}
                      </span>
                    </div>

                    <div className="status-cell">
                      {renderStatusBadge(item.status, item.errorMessage)}
                    </div>

                    <div className="actions-cell">
                      {previewBlockedReason === null ? (
                        <button
                          type="button"
                          className="btn-row-action preview"
                          title="快速预览（只看页面，不改打印设置）"
                          aria-label={`快速预览 ${item.fileName}`}
                          disabled={isPrinting}
                          onClick={() => onPreview(item.id)}
                        >
                          <Eye size={14} />
                        </button>
                      ) : (
                        // 不支持预览的类型不提供按钮，只留一个不可点击的提示，
                        // 悬停可看到具体原因（图片/文本各自的原因不同）。
                        <Tooltip title={previewBlockedReason} placement="top">
                          <span
                            className="row-action-note"
                            role="note"
                            aria-label={`${item.fileName} 不支持页面预览：${previewBlockedReason}`}
                            title={previewBlockedReason}
                          >
                            <EyeOff size={13} />
                            <span>不可预览</span>
                          </span>
                        </Tooltip>
                      )}
                      <button
                        type="button"
                        className="btn-row-action"
                        title="单文件高级设置"
                        disabled={isPrinting}
                        onClick={() => onOpenSettings(item.id)}
                      >
                        <SlidersHorizontal size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn-row-action danger"
                        title="移除此文件"
                        disabled={isPrinting}
                        onClick={() => onRemove(item.id)}
                      >
                        <Trash2 size={14} />
                      </button>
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
