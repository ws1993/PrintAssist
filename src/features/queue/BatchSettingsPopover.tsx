import {
  BookOpen,
  ChevronDown,
  CircleDot,
  File,
  FileSpreadsheet,
  Files,
  Inbox,
  Maximize2,
  Minimize2,
  Palette,
  Presentation,
  RefreshCw,
  Scan,
  Trash2,
} from 'lucide-react';
import { App as AntdApp, Popconfirm } from 'antd';
import { FloatingSelect } from '../../components/FloatingSelect';
import type { QueueItem } from '../../domain/queueTypes';
import {
  resolvePageScaleAvailability,
  resolvePaperSourceAvailability,
  type ExcelOrientation,
  type ExcelScaleMode,
  type FileSettingsOverride,
  type PageScaleMode,
  type PaperSourceChoice,
  type PptLayout,
} from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';
import {
  BATCH_PAGE_RANGE_OPTIONS,
  type BatchPageRangeMode,
  type SharedSelectionSummary,
} from './useBatchSettings';

export interface BatchSettingsPopoverProps {
  items: QueueItem[];
  targetIds: string[];
  targetLabel: string;
  colorEnabled: boolean;
  duplexEnabled: boolean;
  printer?: SystemPrinter;
  paperSourceChoices: PaperSourceChoice[];
  batchRangeProgressText: string | null;

  batchCopies: number;
  onBatchCopiesChange: (updater: (current: number) => number) => void;
  batchPageRangeMode: BatchPageRangeMode;
  onBatchPageRangeModeChange: (mode: BatchPageRangeMode) => void;
  batchPageCount: number;
  onBatchPageCountChange: (next: number | ((current: number) => number)) => void;
  batchPageExpression: string;
  onBatchPageExpressionChange: (expression: string) => void;
  batchPageApplying: boolean;
  activeRangeOptionLabel: string;

  sharedSelection: SharedSelectionSummary | null;
  duplexTargetIds: string[];
  excelTargetIds: string[];
  pptTargetIds: string[];

  onApplyBatchPageRange: () => Promise<void>;
  onBatchUpdateOverride: (ids: string[], patch: Partial<FileSettingsOverride>) => void;
  onBatchRemoveConfirm: () => void;
}

export function BatchSettingsPopover({
  items,
  targetIds,
  targetLabel,
  colorEnabled,
  duplexEnabled,
  printer,
  paperSourceChoices,
  batchRangeProgressText,
  batchCopies,
  onBatchCopiesChange,
  batchPageRangeMode,
  onBatchPageRangeModeChange,
  batchPageCount,
  onBatchPageCountChange,
  batchPageExpression,
  onBatchPageExpressionChange,
  batchPageApplying,
  activeRangeOptionLabel,
  sharedSelection,
  duplexTargetIds,
  excelTargetIds,
  pptTargetIds,
  onApplyBatchPageRange,
  onBatchUpdateOverride,
  onBatchRemoveConfirm,
}: BatchSettingsPopoverProps) {
  const { message } = AntdApp.useApp();

  return (
    <div className="batch-settings-popover">
      <div className="batch-pop-header">
        <span>批量设置参数 ({targetLabel})</span>
      </div>

      <div className="batch-pop-section">
        <div className="batch-pop-label">页码范围（仅 PDF / Office）</div>
        <FloatingSelect
          value={batchPageRangeMode}
          options={BATCH_PAGE_RANGE_OPTIONS}
          onSelect={(nextMode) => onBatchPageRangeModeChange(nextMode as BatchPageRangeMode)}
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
                onClick={() => onBatchPageCountChange((c) => Math.max(1, c - 1))}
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
                  onBatchPageCountChange(digits ? Math.max(1, Number(digits)) : 1);
                }}
              />
              <button
                type="button"
                className="stepper-btn"
                disabled={batchPageApplying}
                aria-label="增加前 N 页数量"
                onClick={() => onBatchPageCountChange((c) => Math.min(9999, c + 1))}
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
            onChange={(event) => onBatchPageExpressionChange(event.target.value)}
          />
        )}
        <div className="batch-page-range-hint">
          图片、文本会自动跳过；前 N 页按每份文档真实页数自动截断。
        </div>
        <button
          type="button"
          className="btn-batch-pop active-btn"
          disabled={batchPageApplying || targetIds.length === 0}
          onClick={() => void onApplyBatchPageRange()}
        >
          {batchPageApplying ? (batchRangeProgressText ?? '正在准备并应用…') : '应用页码范围'}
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
                  return target ? resolvePageScaleAvailability(target.kind).enabled : false;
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
              onClick={() => onBatchCopiesChange((c) => Math.max(1, c - 1))}
            >
              -
            </button>
            <div className="stepper-val">{batchCopies} 份</div>
            <button
              type="button"
              className="stepper-btn"
              aria-label="增加批量份数"
              onClick={() => onBatchCopiesChange((c) => Math.min(99, c + 1))}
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
        onConfirm={onBatchRemoveConfirm}
      >
        <button type="button" className="btn-batch-pop btn-batch-pop-danger">
          <Trash2 size={13} /> 批量移除 ({targetLabel})
        </button>
      </Popconfirm>
    </div>
  );
}
