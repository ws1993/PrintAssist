import { describe, expect, it } from 'vitest';
import { buildDragPreview, resolveNearestRowIndex } from './queueDragPreview';

describe('resolveNearestRowIndex', () => {
  const rows = [
    { top: 0, height: 60 },
    { top: 60, height: 60 },
    { top: 120, height: 60 },
  ];

  it('落在某行中心区间内就取该行，不要求精确命中', () => {
    expect(resolveNearestRowIndex(20, rows)).toBe(0);
    expect(resolveNearestRowIndex(80, rows)).toBe(1);
    expect(resolveNearestRowIndex(170, rows)).toBe(2);
  });

  it('行交界与越界时取最近的一行', () => {
    expect(resolveNearestRowIndex(59, rows)).toBe(0);
    expect(resolveNearestRowIndex(61, rows)).toBe(1);
    expect(resolveNearestRowIndex(-40, rows)).toBe(0);
    expect(resolveNearestRowIndex(400, rows)).toBe(2);
  });

  it('没有可测行时返回 null', () => {
    expect(resolveNearestRowIndex(10, [])).toBeNull();
  });
});

describe('buildDragPreview', () => {
  const gap = 60;

  it('向下拖：被跨过的行上移让位，被拖行显示目标位', () => {
    // 第 1 位（index 0）拖到第 3 位（index 2）
    const preview = buildDragPreview(4, 0, 2, gap);

    expect(preview[0]).toEqual({ displayIndex: 2, shift: 0 });
    expect(preview[1]).toEqual({ displayIndex: 0, shift: -gap });
    expect(preview[2]).toEqual({ displayIndex: 1, shift: -gap });
    expect(preview[3]).toEqual({ displayIndex: 3, shift: 0 });
  });

  it('向上拖：被跨过的行下移让位，被拖行显示目标位', () => {
    // 第 4 位（index 3）拖到第 1 位（index 0）
    const preview = buildDragPreview(4, 3, 0, gap);

    expect(preview[0]).toEqual({ displayIndex: 1, shift: gap });
    expect(preview[1]).toEqual({ displayIndex: 2, shift: gap });
    expect(preview[2]).toEqual({ displayIndex: 3, shift: gap });
    expect(preview[3]).toEqual({ displayIndex: 0, shift: 0 });
  });

  it('没有跨行时整体不动（原地拖拽不产生视觉跳动）', () => {
    const preview = buildDragPreview(3, 1, 1, gap);

    expect(preview).toEqual([
      { displayIndex: 0, shift: 0 },
      { displayIndex: 1, shift: 0 },
      { displayIndex: 2, shift: 0 },
    ]);
  });

  it('空隙取被拖行高度，行高不同也让位一致', () => {
    const preview = buildDragPreview(3, 0, 2, 88);
    expect(preview[1].shift).toBe(-88);
    expect(preview[2].shift).toBe(-88);
  });

  it('下标越界被夹紧到有效范围', () => {
    expect(buildDragPreview(2, 5, 1, gap)).toEqual([
      { displayIndex: 0, shift: 0 },
      { displayIndex: 1, shift: 0 },
    ]);
    expect(buildDragPreview(2, -3, 0, gap)).toEqual([
      { displayIndex: 0, shift: 0 },
      { displayIndex: 1, shift: 0 },
    ]);
  });

  it('空队列返回空数组', () => {
    expect(buildDragPreview(0, 0, 0, gap)).toEqual([]);
  });
});