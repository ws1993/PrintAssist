import {
  BookOpen,
  CircleDot,
  Eye,
  EyeOff,
  File,
  FileSpreadsheet,
  FileText,
  GripVertical,
  Inbox,
  Maximize2,
  Palette,
  Presentation,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import { App as AntdApp, Tooltip } from 'antd';
import type { QueueItem } from '../../domain/queueTypes';
import { SORT_FIELD_LABELS } from '../../domain/queueSort';
import { formatQueueTimestamp, type QueueTimeField } from '../../domain/queueTimeColumn';
import { describePageRange } from '../../domain/pageRange';
import { previewUnsupportedReason } from '../../domain/previewSupport';
import type { DragPreviewRow } from '../../domain/queueDragPreview';
import {
  describeExcelOrientation,
  describeExcelScaleMode,
  describePageScaleMode,
  describePaperSource,
  effectiveSidesMode,
  mergePrintSettings,
  resolveDuplexAvailability,
  resolvePageScaleAvailability,
  resolvePaperSourceAvailability,
  supportsExcelPageOptions,
  supportsPptLayout,
  type FileSettingsOverride,
  type PrintSettings,
} from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';
import { QueueCheckbox, getKindInfo, renderStatusBadge } from './QueueBadges';
import type { QueueDragState } from './useQueueDrag';

export interface QueueTableProps {
  items: QueueItem[];
  globalSettings: PrintSettings;
  isPrinting: boolean;
  colorEnabled: boolean;
  duplexEnabled: boolean;
  printer?: SystemPrinter;
  paperSourceLabels: PaperSourceLabelMap;
  validSelectedIds: Set<string>;
  showTimeColumn: boolean;
  timeField: QueueTimeField | null;
  sortDisabled: boolean;
  dragListRef: RefObject<HTMLDivElement | null>;
  dragState: QueueDragState | null;
  dragPreview: DragPreviewRow[] | null;
  registerRowRef: (id: string, element: HTMLDivElement | null) => void;
  onDragStart: (
    event: ReactPointerEvent<HTMLButtonElement>,
    item: QueueItem,
    index: number,
  ) => void;
  onDragMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragEnd: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onToggleItem: (index: number, id: string, checked: boolean, shiftKey?: boolean) => void;
  onRemove: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onPreview: (id: string) => void;
  onUpdateOverride: (id: string, override: FileSettingsOverride) => void;
  onPickFiles?: () => void;
  summarySlot?: ReactNode;
}

export function QueueTable({
  items,
  globalSettings,
  isPrinting,
  colorEnabled,
  duplexEnabled,
  printer,
  paperSourceLabels,
  validSelectedIds,
  showTimeColumn,
  timeField,
  sortDisabled,
  dragListRef,
  dragState,
  dragPreview,
  registerRowRef,
  onDragStart,
  onDragMove,
  onDragEnd,
  onToggleItem,
  onRemove,
  onOpenSettings,
  onPreview,
  onUpdateOverride,
  onPickFiles,
  summarySlot,
}: QueueTableProps) {
  const { message } = AntdApp.useApp();

  const handleQuickToggleColor = (item: QueueItem) => {
    if (isPrinting) return;
    if (item.kind === 'unknown') {
      message.info('未知类型的文件无法打印');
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

  return (
    <div className="queue-content-wrap">
      {summarySlot}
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
            <span className="drag-header" title="序号即打印顺序，按住行首手柄可拖动调整">
              顺序
            </span>
            <span>选</span>
            <span>文件名称与路径</span>
            <span>页数</span>
            <span
              className="time-col-header"
              aria-hidden={!showTimeColumn}
              title={
                timeField === null ? undefined : `当前按${SORT_FIELD_LABELS[timeField]}排序`
              }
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
              const isColorLocked = item.kind === 'unknown';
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
                  ref={(element) => registerRowRef(item.id, element)}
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
                      target.closest('button, input, label, .quick-chip, .scope-reset-btn')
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
                    onPointerDown={(event) => onDragStart(event, item, index)}
                    onPointerMove={onDragMove}
                    onPointerUp={onDragEnd}
                    onPointerCancel={onDragEnd}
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
                        onToggleItem(index, item.id, checked, shiftKey)
                      }
                    />
                  </div>

                  <div className="file-info-cell" title="双击快速预览或打开单文件设置">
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
                            ? '未知类型的文件无法打印'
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
                            <span>{isColorLocked ? '不可用' : '黑白'}</span>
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
                            {describePaperSource(
                              printer,
                              effectivePaperSource,
                              paperSourceLabels,
                            )}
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
  );
}
