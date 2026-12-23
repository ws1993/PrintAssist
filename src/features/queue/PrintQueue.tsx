import {
  ArrowUpDown,
  ChevronDown,
  Loader2,
  Pause,
  Play,
  SlidersHorizontal,
  Square,
  Trash,
  Trash2,
} from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Popconfirm, Tooltip } from 'antd';
import type { QueueItem } from '../../domain/queueTypes';
import { SORT_FIELD_LABELS, type QueueSortField, type QueueSortRule } from '../../domain/queueSort';
import { resolveQueueTimeField, shouldShowQueueTimeColumn } from '../../domain/queueTimeColumn';
import type { BatchPageRangeRequest } from '../../domain/pageRange';
import { FloatingSelect } from '../../components/FloatingSelect';
import {
  buildPaperSourceChoices,
  calculateBatchMetrics,
  type FileSettingsOverride,
  type PrintSettings,
} from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';
import { BatchSettingsPopover } from './BatchSettingsPopover';
import { PaperEcoBanner } from './PaperEcoBanner';
import { QueueCheckbox } from './QueueBadges';
import { QueueTable } from './QueueTable';
import { useBatchSettings } from './useBatchSettings';
import { useQueueDrag } from './useQueueDrag';
import { useQueueSelection } from './useQueueSelection';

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
  /** 打印完成后展示在工具栏下方、列表上方的紧凑结果条。 */
  summarySlot?: ReactNode;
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
  summarySlot,
}: PrintQueueProps) {
  const paperSourceChoices = buildPaperSourceChoices(printer, paperSourceLabels);

  const selection = useQueueSelection(items);
  const metrics = useMemo(
    () => calculateBatchMetrics(items, globalSettings, duplexEnabled),
    [items, globalSettings, duplexEnabled],
  );

  const batch = useBatchSettings({
    items,
    globalSettings,
    selectedItems: selection.selectedItems,
    targetIds: selection.targetIds,
    hasSelection: selection.hasSelection,
    onApplyBatchPageRange,
  });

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

  const drag = useQueueDrag({ items, sortDisabled, onReorder });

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
              checked={selection.isAllSelected}
              indeterminate={selection.isIndeterminate}
              disabled={isPrinting || items.length === 0}
              ariaLabel="全选或取消全选队列文件"
              onToggle={(checked) => selection.handleToggleSelectAll(checked)}
            />
            <span className="selection-count-text">已选 {selection.validSelectedIds.size} 项</span>
          </div>

          <div className="batch-actions-group" ref={batch.batchMenuContainerRef}>
            <Tooltip
              title={
                selection.hasSelection
                  ? undefined
                  : '请先在下方列表勾选文件，再批量配置打印参数'
              }
            >
              <span>
                <button
                  type="button"
                  className={`btn-batch-trigger ${batch.batchMenuOpen ? 'active' : ''}`}
                  disabled={!selection.hasSelection || isPrinting}
                  onClick={() => batch.setBatchMenuOpen((prev) => !prev)}
                >
                  <SlidersHorizontal size={13} />
                  <span>
                    批量设置 {selection.hasSelection ? `(${selection.validSelectedIds.size})` : ''}
                  </span>
                  <ChevronDown
                    size={13}
                    className={`caret-down ${batch.batchMenuOpen ? 'open' : ''}`}
                  />
                </button>
              </span>
            </Tooltip>

            {batch.batchMenuOpen && (
              <BatchSettingsPopover
                items={items}
                targetIds={selection.targetIds}
                targetLabel={selection.targetLabel}
                colorEnabled={colorEnabled}
                duplexEnabled={duplexEnabled}
                printer={printer}
                paperSourceChoices={paperSourceChoices}
                batchRangeProgressText={batchRangeProgressText}
                batchCopies={batch.batchCopies}
                onBatchCopiesChange={batch.setBatchCopies}
                batchPageRangeMode={batch.batchPageRangeMode}
                onBatchPageRangeModeChange={batch.setBatchPageRangeMode}
                batchPageCount={batch.batchPageCount}
                onBatchPageCountChange={batch.setBatchPageCount}
                batchPageExpression={batch.batchPageExpression}
                onBatchPageExpressionChange={batch.setBatchPageExpression}
                batchPageApplying={batch.batchPageApplying}
                activeRangeOptionLabel={batch.activeRangeOptionLabel}
                sharedSelection={batch.sharedSelection}
                duplexTargetIds={batch.duplexTargetIds}
                excelTargetIds={batch.excelTargetIds}
                pptTargetIds={batch.pptTargetIds}
                onApplyBatchPageRange={batch.handleApplyBatchPageRange}
                onBatchUpdateOverride={onBatchUpdateOverride}
                onBatchRemoveConfirm={() => {
                  onBatchRemove(selection.targetIds);
                  selection.clearSelection();
                  batch.setBatchMenuOpen(false);
                }}
              />
            )}

            <Popconfirm
              title={`确定移除已勾选的 ${selection.targetIds.length} 个文件吗？`}
              disabled={!selection.hasSelection || isPrinting}
              okText="移除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => {
                onBatchRemove(selection.targetIds);
                selection.clearSelection();
              }}
            >
              <button
                type="button"
                className="btn-batch btn-batch-danger"
                disabled={!selection.hasSelection || isPrinting}
                aria-label="批量删除已选文件"
                title={
                  selection.hasSelection
                    ? `批量删除已选 ${selection.targetIds.length} 项`
                    : '请先勾选要删除的文件'
                }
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

        <PaperEcoBanner metrics={metrics} />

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
              selection.clearSelection();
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

      <QueueTable
        items={items}
        globalSettings={globalSettings}
        isPrinting={isPrinting}
        colorEnabled={colorEnabled}
        duplexEnabled={duplexEnabled}
        printer={printer}
        paperSourceLabels={paperSourceLabels}
        validSelectedIds={selection.validSelectedIds}
        showTimeColumn={showTimeColumn}
        timeField={timeField}
        sortDisabled={sortDisabled}
        dragListRef={drag.dragListRef}
        dragState={drag.dragState}
        dragPreview={drag.dragPreview}
        registerRowRef={drag.registerRowRef}
        onDragStart={drag.handleDragStart}
        onDragMove={drag.handleDragMove}
        onDragEnd={drag.handleDragEnd}
        onToggleItem={selection.handleToggleItem}
        onRemove={onRemove}
        onOpenSettings={onOpenSettings}
        onPreview={onPreview}
        onUpdateOverride={onUpdateOverride}
        onPickFiles={onPickFiles}
        summarySlot={summarySlot}
      />
    </div>
  );
}
