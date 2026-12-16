import type { SupportedDocumentKind } from './queueTypes';
import { formatPageNumbersToRanges } from './pageSelection';
export type PageRangeMode = 'all' | 'custom';

export interface PageRangeInput {
  mode: PageRangeMode;
  expression: string;
}

export interface PageRangeParseSuccess {
  ok: true;
  pages: number[];
}

export interface PageRangeParseFailure {
  ok: false;
  message: string;
}

export type PageRangeParseResult = PageRangeParseSuccess | PageRangeParseFailure;
/**
 * 单个页码段的跨度上限。
 *
 * 页码表达式在界面上是**随输入实时解析**的（见 FileSettingsDrawer 的 useMemo），
 * 因此 `1-100000000` 这类输入会在用户敲完最后一位的瞬间就展开一亿次循环，
 * 直接把渲染线程锁死。上限在进入循环**之前**判定，保证不产生任何展开开销。
 */
export const MAX_PAGE_RANGE_SPAN = 10_000;

/**
 * 一次表达式展开后的总页数上限（多段合并后去重的最终规模）。
 * 用于拦住 `1-10000,1-10000,1-10000...` 这类"每段合法、总量爆炸"的输入。
 */
export const MAX_PAGE_RANGE_TOTAL = 20_000;

/**
 * Parses expressions such as "1,3,5-8".
 * Pages are 1-based, unique, sorted ascending.
 */
export function parsePageRangeExpression(
  expression: string,
  totalPages?: number,
): PageRangeParseResult {
  const normalizedExpression = expression.replace(/\s+/g, '');
  if (!normalizedExpression) {
    return { ok: false, message: '页码表达式不能为空' };
  }

  if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(normalizedExpression)) {
    return {
      ok: false,
      message: '页码格式无效，请使用类似 1,3,5-8 的表达式',
    };
  }

  const pageSet = new Set<number>();
  const segments = normalizedExpression.split(',');

  for (const segment of segments) {
    if (segment.includes('-')) {
      const [startText, endText] = segment.split('-');
      const rangeStart = Number(startText);
      const rangeEnd = Number(endText);
      if (!Number.isInteger(rangeStart) || !Number.isInteger(rangeEnd)) {
        return { ok: false, message: `页码段无效：${segment}` };
      }
      if (rangeStart < 1 || rangeEnd < 1) {
        return { ok: false, message: '页码必须从 1 开始' };
      }
      if (rangeStart > rangeEnd) {
        return { ok: false, message: `页码范围起止颠倒：${segment}` };
      }
      // 跨度先于循环判定：保证超限输入不产生任何展开开销。
      if (rangeEnd - rangeStart + 1 > MAX_PAGE_RANGE_SPAN) {
        return {
          ok: false,
          message: `页码区间跨度过大（${segment}），单段最多 ${MAX_PAGE_RANGE_SPAN} 页`,
        };
      }
      for (let pageNumber = rangeStart; pageNumber <= rangeEnd; pageNumber += 1) {
        if (totalPages !== undefined && pageNumber > totalPages) {
          return {
            ok: false,
            message: `页码 ${pageNumber} 超出文档总页数 ${totalPages}`,
          };
        }
        pageSet.add(pageNumber);
        if (pageSet.size > MAX_PAGE_RANGE_TOTAL) {
          return {
            ok: false,
            message: `页码范围展开后超过 ${MAX_PAGE_RANGE_TOTAL} 页，请缩小范围`,
          };
        }
      }
      continue;
    }

    const pageNumber = Number(segment);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
      return { ok: false, message: `页码无效：${segment}` };
    }
    if (totalPages !== undefined && pageNumber > totalPages) {
      return {
        ok: false,
        message: `页码 ${pageNumber} 超出文档总页数 ${totalPages}`,
      };
    }
    pageSet.add(pageNumber);
  }

  const pages = Array.from(pageSet).sort((left, right) => left - right);
  if (pages.length === 0) {
    return { ok: false, message: '未解析到有效页码' };
  }

  return { ok: true, pages };
}

export function describePageRange(pageRange: PageRangeInput): string {
  if (pageRange.mode === 'all') {
    return '全部页';
  }
  return pageRange.expression.trim() || '未指定';
}

export type BatchPageRangeRequest =
  | { mode: 'all' }
  | { mode: 'odd' }
  | { mode: 'even' }
  | { mode: 'first'; count: number }
  | { mode: 'custom'; expression: string };

export interface BatchPageRangeItem {
  id: string;
  fileName: string;
  kind: SupportedDocumentKind;
  pageCount: number | null;
  pageRangeSupported?: boolean | null;
}

export interface BatchPageRangeUpdate {
  id: string;
  pageRange: PageRangeInput;
}

export type BatchPageRangeResolution =
  | {
      ok: true;
      updates: BatchPageRangeUpdate[];
      skipped: string[];
      truncated: Array<{ fileName: string; actualCount: number }>;
    }
  | { ok: false; fileName: string; message: string; skipped: string[] };

/** Expand one batch request against each PDF/Office document's own page count. */
export function resolveBatchPageRange(
  items: BatchPageRangeItem[],
  request: BatchPageRangeRequest,
): BatchPageRangeResolution {
  const isSupported = (item: BatchPageRangeItem) =>
    ['pdf', 'word', 'excel', 'powerpoint', 'markdown'].includes(item.kind);
  const supportedItems = items.filter(isSupported);
  const skipped = items.filter((item) => !isSupported(item)).map((item) => item.fileName);

  if (supportedItems.length === 0) {
    return {
      ok: false,
      fileName: '',
      message: '所选文件中没有可设置页码范围的 PDF 或 Office 文档',
      skipped,
    };
  }
  if (request.mode === 'first' && (!Number.isInteger(request.count) || request.count < 1)) {
    return { ok: false, fileName: '', message: '前 N 页的 N 必须是大于 0 的整数', skipped };
  }

  const updates: BatchPageRangeUpdate[] = [];
  const truncated: Array<{ fileName: string; actualCount: number }> = [];
  for (const item of supportedItems) {
    if (request.mode === 'all') {
      updates.push({ id: item.id, pageRange: { mode: 'all', expression: '' } });
      continue;
    }
    if (item.kind === 'pdf' && item.pageRangeSupported === false) {
      return {
        ok: false,
        fileName: item.fileName,
        message: '此 PDF 无法按页码提取，请先修复 PDF 或选择全部页',
        skipped,
      };
    }
    if (request.mode === 'custom') {
      const parsed = parsePageRangeExpression(request.expression, item.pageCount ?? undefined);
      if (!parsed.ok) return { ok: false, fileName: item.fileName, message: parsed.message, skipped };
      updates.push({
        id: item.id,
        pageRange: { mode: 'custom', expression: request.expression.trim() },
      });
      continue;
    }
    if (!item.pageCount || item.pageCount < 1) {
      return {
        ok: false,
        fileName: item.fileName,
        message: '无法确定文档总页数，请等待页数分析完成后重试',
        skipped,
      };
    }

    let pages: number[];
    if (request.mode === 'odd' || request.mode === 'even') {
      const parity = request.mode === 'odd' ? 1 : 0;
      pages = Array.from({ length: item.pageCount }, (_, index) => index + 1).filter(
        (page) => page % 2 === parity,
      );
    } else {
      const count = Math.min(request.count, item.pageCount);
      pages = Array.from({ length: count }, (_, index) => index + 1);
      if (request.count > item.pageCount) {
        truncated.push({ fileName: item.fileName, actualCount: item.pageCount });
      }
    }
    if (pages.length === 0) {
      return {
        ok: false,
        fileName: item.fileName,
        message: '此预设在该文档中没有可打印页',
        skipped,
      };
    }
    updates.push({
      id: item.id,
      pageRange: { mode: 'custom', expression: formatPageNumbersToRanges(pages) },
    });
  }
  return { ok: true, updates, skipped, truncated };
}
