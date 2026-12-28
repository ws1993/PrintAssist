import { Spin } from 'antd';
import { ChevronsLeft, ChevronsRight, ImageOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePageImageLoader } from './usePageImageLoader';

/** 缩略图边长：够看清版式与页码，且渲染成本远低于大图。 */
export const RAIL_THUMBNAIL_MAX_EDGE = 150;
export const RAIL_THUMBNAIL_CACHE_SIZE = 40;

type PageImageLoader = ReturnType<typeof usePageImageLoader>;

export interface PageRailProps {
  pdfPath: string;
  /** 打开加密 PDF 所需的密码。 */
  password?: string | null;
  pageCount: number;
  /** 当前大图页码，用于高亮与自动跟随。 */
  pageNumber: number;
  open: boolean;
  onToggle: () => void;
  onSelectPage: (pageNumber: number) => void;
}

interface RailThumbProps {
  pageNumber: number;
  active: boolean;
  loader: PageImageLoader;
  onSelectPage: (pageNumber: number) => void;
}

/** 单个页缩略图：进入可视区才挂载，因此只在需要时向原生请求渲染。 */
function RailThumb({ pageNumber, active, loader, onSelectPage }: RailThumbProps) {
  const { getSnapshot, loadPage, retryPage, releasePage } = loader;
  const snapshot = getSnapshot(pageNumber);

  useEffect(() => {
    void loadPage(pageNumber);
    return () => releasePage(pageNumber);
  }, [loadPage, pageNumber, releasePage]);

  // 缓存被逐出后又滚回可视区：补拉一次，避免卡片永久停在占位。
  useEffect(() => {
    if (snapshot.status === 'idle') void loadPage(pageNumber);
  }, [loadPage, pageNumber, snapshot.status]);

  return (
    <button
      type="button"
      className={`page-rail-item${active ? ' is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      aria-label={`跳到第 ${pageNumber} 页`}
      title={`跳到第 ${pageNumber} 页`}
      onClick={() => onSelectPage(pageNumber)}
    >
      <span className="page-rail-thumb">
        {snapshot.status === 'loaded' && snapshot.image ? (
          <img
            src={`data:image/png;base64,${snapshot.image.pngBase64}`}
            alt={`第 ${pageNumber} 页缩略图`}
            draggable={false}
          />
        ) : snapshot.status === 'error' ? (
          <span
            className="page-rail-thumb-fallback page-rail-thumb-error"
            title="缩略图加载失败，点击重试"
            onClick={(event) => {
              event.stopPropagation();
              void retryPage(pageNumber);
            }}
          >
            <ImageOff size={14} />
          </span>
        ) : (
          <span className="page-rail-thumb-fallback">
            <Spin size="small" />
          </span>
        )}
      </span>
      <span className="page-rail-item-label">{pageNumber}</span>
    </button>
  );
}

/**
 * 预览页左侧的页面缩略图栏（阅读器式侧栏）。
 *
 * 展开时纵向列出各页缩略图：点一下就跳页，当前页高亮并在翻页后自动滚到可视区；
 * 收起时只留一条窄轨，把宽度让给大图。缩略图按可视区懒加载，
 * 几十页的文档也不会一开预览就排满渲染任务。
 */
export function PageRail({
  pdfPath,
  password,
  pageCount,
  pageNumber,
  open,
  onToggle,
  onSelectPage,
}: PageRailProps) {
  const loader = usePageImageLoader(
    pdfPath,
    RAIL_THUMBNAIL_MAX_EDGE,
    RAIL_THUMBNAIL_CACHE_SIZE,
    password,
  );
  const listRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef(new Map<number, HTMLDivElement>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const [visiblePages, setVisiblePages] = useState<ReadonlySet<number>>(() => new Set());

  const pages = useMemo(
    () => Array.from({ length: Math.max(0, pageCount) }, (_, index) => index + 1),
    [pageCount],
  );

  // 换文档时清空可视区集合，避免沿用上一份文档的页码。
  useEffect(() => {
    setVisiblePages(new Set());
  }, [pdfPath]);

  // 只在展开时观察条目；收起后不再发起任何缩略图渲染。
  useEffect(() => {
    if (!open) return;
    const root = listRef.current;
    if (typeof IntersectionObserver === 'undefined' || !root) {
      // 没有观察器时退化为全部加载：功能不减，只是不省渲染。
      setVisiblePages(new Set(pages));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((current) => {
          const next = new Set(current);
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.pageNumber);
            if (!Number.isInteger(page) || page < 1) continue;
            if (entry.isIntersecting) next.add(page);
            else next.delete(page);
          }
          return next;
        });
      },
      { root, rootMargin: '160px 0px' },
    );

    observerRef.current = observer;
    for (const slot of slotRefs.current.values()) observer.observe(slot);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [open, pages]);

  // 当前页自动滚进可视区：用上一页/下一页或键盘翻页时，缩略图栏会跟着走。
  useEffect(() => {
    if (!open) return;
    slotRefs.current.get(pageNumber)?.scrollIntoView({ block: 'nearest' });
  }, [open, pageNumber]);

  if (!open) {
    return (
      <aside className="page-rail" aria-label="页面缩略图栏">
        <button
          type="button"
          className="page-rail-btn page-rail-collapsed"
          title="展开缩略图栏"
          aria-label="展开缩略图栏"
          onClick={onToggle}
        >
          <ChevronsRight size={14} />
          <span className="page-rail-collapsed-label">页面</span>
        </button>
      </aside>
    );
  }

  return (
    <aside className="page-rail is-open" aria-label="页面缩略图栏">
      <div className="page-rail-panel">
        <div className="page-rail-header">
          <span className="page-rail-title">
            {pageNumber} / {pageCount} 页
          </span>
          <button
            type="button"
            className="page-rail-btn page-rail-toggle"
            title="收起缩略图栏，把宽度让给大图"
            aria-label="收起缩略图栏"
            onClick={onToggle}
          >
            <ChevronsLeft size={14} />
          </button>
        </div>

        <div className="page-rail-list" ref={listRef}>
          {pages.map((page) => (
            <div
              key={page}
              className="page-rail-slot"
              data-page-number={page}
              ref={(node) => {
                const slots = slotRefs.current;
                const previous = slots.get(page);
                if (previous && previous !== node) {
                  observerRef.current?.unobserve(previous);
                  slots.delete(page);
                }
                if (node) {
                  slots.set(page, node);
                  observerRef.current?.observe(node);
                }
              }}
            >
              {visiblePages.has(page) && (
                <RailThumb
                  pageNumber={page}
                  active={page === pageNumber}
                  loader={loader}
                  onSelectPage={onSelectPage}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}