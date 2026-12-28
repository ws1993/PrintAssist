import { Alert, Button, Input, Spin, Switch, Typography } from 'antd';
import { BookOpen, CheckCheck, RotateCw } from 'lucide-react';
import { previewUnsupportedReason } from '../../domain/previewSupport';
import type { QueueItem } from '../../domain/queueTypes';
import { PageThumbnailGrid } from './PageThumbnailGrid';
import type { RangeQuickMode } from './useFileSettingsDraft';
import type { PreparedPreviewState } from './usePreparedPreview';

export interface PageRangeSectionProps {
  item: QueueItem | null;
  useCustomPages: boolean;
  pageRangeSupported: boolean;
  isPageCountKnown: boolean;
  actualPages: number;
  rangeQuickMode: RangeQuickMode;
  pageExpression: string;
  selectedPagesList: number[];
  selectedPageSet: Set<number>;
  hasInvalidExpression: boolean;
  selectionError: string | null;
  isEmptySelection: boolean;
  previewable: boolean;
  preparedPreview: { pdfPath: string; pageCount: number; password?: string } | null;
  previewState: PreparedPreviewState;
  onCustomPagesToggle: (checked: boolean) => void;
  onQuickModeChange: (mode: RangeQuickMode) => void;
  onPageExpressionChange: (expression: string) => void;
  onInvertSelection: () => void;
  onClearSelection: () => void;
  onTogglePage: (pageNumber: number) => void;
  onPreviewPage: (pageNumber: number) => void;
  onRetryPreview: () => void;
  onCloseDrawer: () => void;
}

export function PageRangeSection({
  item,
  useCustomPages,
  pageRangeSupported,
  isPageCountKnown,
  actualPages,
  rangeQuickMode,
  pageExpression,
  selectedPagesList,
  selectedPageSet,
  hasInvalidExpression,
  selectionError,
  isEmptySelection,
  previewable,
  preparedPreview,
  previewState,
  onCustomPagesToggle,
  onQuickModeChange,
  onPageExpressionChange,
  onInvertSelection,
  onClearSelection,
  onTogglePage,
  onPreviewPage,
  onRetryPreview,
  onCloseDrawer,
}: PageRangeSectionProps) {
  return (
    <div className="drawer-section-box">
      <div className="drawer-field-head">
        <div className="field-title-group">
          <BookOpen size={15} />
          <Typography.Text strong>页码范围选择</Typography.Text>
        </div>
        <Switch
          size="small"
          checked={useCustomPages}
          onChange={onCustomPagesToggle}
          disabled={!pageRangeSupported}
        />
      </div>

      {!pageRangeSupported && (
        <Alert
          type="warning"
          showIcon
          message="该 PDF 只能读取页数，无法按页码提取，已禁用自定义页码。"
        />
      )}

      <div className="page-mode-row">
        <div className="setting-segmented four-cols">
          {(
            [
              { label: '全部页', value: 'all', disabled: false },
              { label: '仅奇数页', value: 'odd', disabled: !isPageCountKnown },
              { label: '仅偶数页', value: 'even', disabled: !isPageCountKnown },
              { label: '自定义', value: 'custom', disabled: !pageRangeSupported },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={option.disabled}
              className={`seg-btn ${(useCustomPages ? rangeQuickMode : 'all') === option.value ? 'active' : ''}`}
              onClick={() => onQuickModeChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="page-range-input-wrap">
        <Input
          size="small"
          disabled={!pageRangeSupported}
          value={pageExpression}
          placeholder={isPageCountKnown ? `例如 1, 3, 5-${actualPages}` : '例如 1, 3, 5-8'}
          onChange={(event) => onPageExpressionChange(event.target.value)}
        />
        <Button
          size="small"
          disabled={!isPageCountKnown || hasInvalidExpression || !pageRangeSupported}
          onClick={onInvertSelection}
        >
          反选
        </Button>
        <Button size="small" disabled={!pageRangeSupported} onClick={onClearSelection}>
          清空
        </Button>
        {isPageCountKnown && (
          <div className="range-summary-text">
            已选 {selectedPagesList.length}/{actualPages} 页
          </div>
        )}
      </div>

      {hasInvalidExpression && <Alert type="error" showIcon message={selectionError} />}
      {isEmptySelection && (
        <Alert
          type="warning"
          showIcon
          message="当前未选择任何页面，请至少选择一页后再打印。"
        />
      )}

      {previewable ? (
        preparedPreview ? (
          <div className="visual-page-grid-container is-thumbnail-mode">
            <div className="grid-label">
              真实页面预览 · 点击卡片勾选，右下角按钮放大
            </div>
            <PageThumbnailGrid
              pdfPath={preparedPreview.pdfPath}
              password={preparedPreview.password}
              pageCount={preparedPreview.pageCount}
              selectedPages={selectedPageSet}
              onTogglePage={onTogglePage}
              onPreviewPage={onPreviewPage}
            />
          </div>
        ) : previewState.status === 'error' ? (
          <Alert
            type="error"
            showIcon
            message="页面预览准备失败"
            description={`${previewState.message}。仍可使用上方页码表达式保存或打印。`}
            action={
              <Button size="small" icon={<RotateCw size={13} />} onClick={onRetryPreview}>
                重试预览
              </Button>
            }
          />
        ) : (
          <div className="preview-prepare-panel" aria-live="polite">
            <div className="preview-prepare-heading">
              <Spin size="small" />
              <Typography.Text strong>
                {item?.kind === 'pdf'
                  ? '正在准备页面预览'
                  : item?.kind === 'markdown'
                    ? '正在排版 Markdown 并生成分页 PDF'
                    : '正在调用 Office 转换预览 PDF'}
              </Typography.Text>
            </div>
            <Typography.Text type="secondary" className="preview-prepare-hint">
              {item?.kind === 'pdf'
                ? '正在解析页数，缩略图会在准备完成后按可视区逐页渲染。'
                : item?.kind === 'markdown'
                  ? '按 A4 版式排版后导出分页 PDF；产物会持久缓存，再次预览或打印直接复用。'
                  : '首次转换大文件约需 2–10 秒；转换产物与缩略图会自动持久缓存，下次预览或打印直接秒开。'}
            </Typography.Text>
            <div
              className="indeterminate-progress-track"
              role="progressbar"
              aria-label="预览准备中"
            >
              <div className="indeterminate-progress-bar" />
            </div>
            <div>
              <Button size="small" onClick={onCloseDrawer}>
                取消并关闭
              </Button>
            </div>
          </div>
        )
      ) : isPageCountKnown ? (
        actualPages > 1 ? (
          <div className="visual-page-grid-container">
            <div className="grid-label">
              实际页数 ({actualPages} 页) · 点击页码勾选/取消
            </div>
            <div className="visual-page-grid">
              {Array.from({ length: Math.min(actualPages, 60) }, (_, index) => index + 1).map(
                (page) => {
                  const isSelected = selectedPageSet.has(page);
                  return (
                    <div
                      key={page}
                      className={`page-grid-block ${isSelected ? 'selected' : ''}`}
                      onClick={() => onTogglePage(page)}
                      title={`点击切换第 ${page} 页`}
                    >
                      {isSelected && <CheckCheck size={11} className="check-icon" />}
                      <span className="page-num">{page}</span>
                    </div>
                  );
                },
              )}
            </div>
            <div className="legacy-page-range-hint">
              {previewUnsupportedReason(item?.kind) ?? '该文件类型不支持页面预览。'}{' '}
              仍可用上方页码表达式或在此按页数勾选打印范围。
            </div>
            {actualPages > 60 && (
              <div className="legacy-page-grid-hint">
                页面较多，前 60 页已展示在网格中，超出部分可通过上方输入框指定。
              </div>
            )}
          </div>
        ) : (
          <div className="legacy-page-range-hint">
            {previewUnsupportedReason(item?.kind) ?? '该文件类型不支持页面预览。'}
          </div>
        )
      ) : (
        <div className="legacy-page-range-hint">
          提示：当前文件类型未直接探测到物理总页数，您可在上方输入框直接填写需打印的页码区间（如{' '}
          <code>1-5</code> 或 <code>1,3,5</code>）。
        </div>
      )}
    </div>
  );
}
