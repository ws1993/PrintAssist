import { Button, Modal, Spin, Typography } from 'antd';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Maximize2,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { PageRail } from './PageRail';
import { usePageImageLoader } from './usePageImageLoader';

export const LARGE_PREVIEW_MAX_EDGE = 1400;
export const LARGE_PREVIEW_CACHE_SIZE = 6;
const ZOOM_MIN = 50;
const ZOOM_MAX = 200;
const ZOOM_STEP = 25;

export interface PagePreviewModalProps {
  pdfPath: string;
  /** 打开加密 PDF 所需的密码。 */
  password?: string | null;
  pageCount: number;
  pageNumber: number;
  /** 模态框标题（通常是文件名）。 */
  title?: string;
  /** 只读取预览（如列表页快捷预览）时省略，则不渲染勾选按钮。 */
  selected?: boolean;
  onClose: () => void;
  onPageChange: (pageNumber: number) => void;
  onTogglePage?: (pageNumber: number) => void;
}

/**
 * 只读页面预览弹窗。
 *
 * 布局按阅读器来做：左侧页缩略图栏 + 右侧页面舞台。页面上只保留「页码 / 翻页」这一行
 * 内联控件，缩放浮在页面右下角；弹窗主体是一整块舞台，不再是「弹窗里再套一个带边框的框」。
 * 预览全程只读，不改任何打印设置。
 */
export function PagePreviewModal({
  pdfPath,
  password,
  pageCount,
  pageNumber,
  title,
  selected = false,
  onClose,
  onPageChange,
  onTogglePage,
}: PagePreviewModalProps) {
  const [zoom, setZoom] = useState(100);
  // 缩略图栏默认展开：阅读器里左侧缩略图是常驻导航，需要更宽的大图时再收起。
  const [railOpen, setRailOpen] = useState(true);
  // 页码输入框的草稿值：允许输入到一半的数字，回车/失焦时才落到真实页码。
  const [pageDraft, setPageDraft] = useState(String(pageNumber));
  const { getSnapshot, loadPage, retryPage, releasePage } = usePageImageLoader(
    pdfPath,
    LARGE_PREVIEW_MAX_EDGE,
    LARGE_PREVIEW_CACHE_SIZE,
    password,
  );
  const snapshot = getSnapshot(pageNumber);

  useEffect(() => {
    setZoom(100);
  }, [pageNumber]);

  useEffect(() => {
    setPageDraft(String(pageNumber));
  }, [pageNumber]);

  useEffect(() => {
    void loadPage(pageNumber);
    return () => releasePage(pageNumber);
  }, [loadPage, pageNumber, releasePage]);

  useEffect(() => {
    if (snapshot.status === 'idle') void loadPage(pageNumber);
  }, [loadPage, pageNumber, snapshot.status]);

  // 键盘快速翻页：← / →（以及 PageUp / PageDown）直接换页，手不离键盘也能连翻。
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const back =
        event.key === 'ArrowLeft' || event.key === 'PageUp'
          ? true
          : event.key === 'ArrowRight' || event.key === 'PageDown'
            ? false
            : null;
      if (back === null) return;
      const next = back
        ? Math.max(1, pageNumber - 1)
        : Math.min(pageCount, pageNumber + 1);
      if (next === pageNumber) return;
      event.preventDefault();
      onPageChange(next);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onPageChange, pageCount, pageNumber]);

  const changeZoom = (delta: number) => {
    setZoom((current) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, current + delta)));
  };

  /** 提交页码输入：越界钳制，非法输入还原成当前页。 */
  const commitPageDraft = () => {
    const parsed = Number.parseInt(pageDraft, 10);
    if (!Number.isFinite(parsed)) {
      setPageDraft(String(pageNumber));
      return;
    }
    const next = Math.min(pageCount, Math.max(1, parsed));
    setPageDraft(String(next));
    if (next !== pageNumber) onPageChange(next);
  };

  return (
    <Modal
      className="page-preview-modal"
      title={title ?? '页面预览'}
      open
      onCancel={onClose}
      width={980}
      destroyOnHidden
      footer={null}
    >
      <div className="page-preview-modal-body">
        <PageRail
          pdfPath={pdfPath}
          password={password}
          pageCount={pageCount}
          pageNumber={pageNumber}
          open={railOpen}
          onToggle={() => setRailOpen((current) => !current)}
          onSelectPage={onPageChange}
        />

        <section className="page-preview-stage" aria-label="页面预览">
          {/* 页码与翻页：跟着页面走，不再塞进弹窗 footer */}
          <div className="page-preview-toolbar">
            <span className="page-preview-page-label">页码：</span>
            <div className="page-preview-page-box">
              <input
                className="page-preview-page-input"
                type="text"
                inputMode="numeric"
                value={pageDraft}
                aria-label="当前页码，可输入后回车跳转"
                onChange={(event) => setPageDraft(event.target.value.replace(/[^\d]/g, ''))}
                onBlur={commitPageDraft}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitPageDraft();
                  } else if (event.key === 'Escape') {
                    setPageDraft(String(pageNumber));
                  }
                }}
              />
              <span className="page-preview-page-total">/ {pageCount}</span>
            </div>
            <button
              type="button"
              className="page-preview-nav"
              title="上一页（←）"
              aria-label="上一页"
              disabled={pageNumber <= 1}
              onClick={() => onPageChange(pageNumber - 1)}
            >
              <ChevronLeft size={17} />
            </button>
            <button
              type="button"
              className="page-preview-nav"
              title="下一页（→）"
              aria-label="下一页"
              disabled={pageNumber >= pageCount}
              onClick={() => onPageChange(pageNumber + 1)}
            >
              <ChevronRight size={17} />
            </button>

            <div className="page-preview-toolbar-spacer" />

            {onTogglePage && (
              <Button
                size="small"
                type={selected ? 'primary' : 'default'}
                icon={<Check size={13} />}
                onClick={() => onTogglePage(pageNumber)}
              >
                {selected ? '已选此页' : '选择此页'}
              </Button>
            )}
          </div>

          {/* 外层只负责定位：缩放条钉在可视区右下角，不随内容滚动；内层才是滚动容器 */}
          <div className="page-preview-canvas-wrap">
            <div className="page-preview-canvas">
            {snapshot.status === 'loaded' && snapshot.image ? (
              <img
                className="page-preview-modal-image"
                src={`data:image/png;base64,${snapshot.image.pngBase64}`}
                width={snapshot.image.width}
                height={snapshot.image.height}
                style={{ width: `${zoom}%` }}
                alt={`第 ${pageNumber} 页大图`}
                draggable={false}
              />
            ) : snapshot.status === 'error' ? (
              <div className="page-preview-modal-placeholder page-preview-modal-error">
                <ImageOff size={34} />
                <Typography.Text type="danger">大图加载失败</Typography.Text>
                {snapshot.error && (
                  <Typography.Text type="secondary" className="page-preview-error-detail">
                    {snapshot.error}
                  </Typography.Text>
                )}
                <Button
                  icon={<RotateCw size={14} />}
                  onClick={() => void retryPage(pageNumber)}
                >
                  重试
                </Button>
              </div>
            ) : (
              <div className="page-preview-modal-placeholder">
                <Spin />
                <Typography.Text type="secondary">正在加载第 {pageNumber} 页大图</Typography.Text>
              </div>
            )}
            </div>

            {/* 缩放：定位在外层（非滚动）上，钉在可视区右下角，不占据文档流 */}
            <div className="page-preview-zoom-dock">
              <button
                type="button"
                className="page-preview-zoom-btn"
                aria-label="缩小大图"
                title="缩小"
                disabled={zoom <= ZOOM_MIN}
                onClick={() => changeZoom(-ZOOM_STEP)}
              >
                <ZoomOut size={14} />
              </button>
              <span className="page-preview-zoom-label">{zoom}%</span>
              <button
                type="button"
                className="page-preview-zoom-btn"
                aria-label="放大图片"
                title="放大"
                disabled={zoom >= ZOOM_MAX}
                onClick={() => changeZoom(ZOOM_STEP)}
              >
                <ZoomIn size={14} />
              </button>
              <button
                type="button"
                className="page-preview-zoom-btn"
                aria-label="还原为原始比例"
                title="还原 100%"
                disabled={zoom === 100}
                onClick={() => setZoom(100)}
              >
                <Maximize2 size={13} />
              </button>
            </div>
          </div>
        </section>
      </div>
    </Modal>
  );
}