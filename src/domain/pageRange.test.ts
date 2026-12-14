import { describe, expect, it } from 'vitest';
import {
  MAX_PAGE_RANGE_SPAN,
  MAX_PAGE_RANGE_TOTAL,
  parsePageRangeExpression,
} from './pageRange';

describe('parsePageRangeExpression', () => {
  it('parses mixed commas and ranges', () => {
    const result = parsePageRangeExpression('1,3,5-8');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pages).toEqual([1, 3, 5, 6, 7, 8]);
    }
  });

  it('rejects inverted ranges', () => {
    const result = parsePageRangeExpression('8-5');
    expect(result.ok).toBe(false);
  });

  it('rejects out of bounds pages', () => {
    const result = parsePageRangeExpression('1,12', 10);
    expect(result.ok).toBe(false);
  });
});

describe('parsePageRangeExpression 资源上限', () => {
  it('超大单段区间在展开前即被拒绝，不产生循环开销', () => {
    // 回归 Issue #11-3：页数未知时传 undefined，旧实现会对 1-100000000 展开一亿次。
    const startedAt = Date.now();
    const result = parsePageRangeExpression('1-100000000');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('跨度过大');
    }
    // 拦截发生在循环之前，耗时必须是毫秒级下限而非展开量级。
    expect(Date.now() - startedAt).toBeLessThan(50);
  });

  it('单段跨度恰好等于上限时仍然放行', () => {
    const result = parsePageRangeExpression(`1-${MAX_PAGE_RANGE_SPAN}`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pages).toHaveLength(MAX_PAGE_RANGE_SPAN);
    }
  });

  it('多段各自合法但总量超限时被拒绝', () => {
    // 每段跨度均未超限，但合并展开后越过总页数上限。
    const segments = Array.from({ length: 3 }, (_, index) => {
      const start = 1 + index * MAX_PAGE_RANGE_SPAN;
      return `${start}-${start + MAX_PAGE_RANGE_SPAN - 1}`;
    });
    const result = parsePageRangeExpression(segments.join(','));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain(`${MAX_PAGE_RANGE_TOTAL}`);
    }
  });

  it('常规文档页码不受上限影响', () => {
    // 5000 页文档使用全量区间是合法用法，不能被上限误伤。
    const result = parsePageRangeExpression('1-5000', 5000);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pages).toHaveLength(5000);
    }
  });
});
