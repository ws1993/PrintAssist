/**
 * 队列拖拽预览的纯计算。
 *
 * 组件只负责取指针坐标与行几何，落点判定和「让位位移」全部在这里算，
 * 便于脱离 DOM 单测，也避免把这类边界条件散在 JSX 里。
 */

export type DragRowMetrics = {
  /** 行顶相对滚动内容顶部的距离（已折算 scrollTop，滚动时不需要重算） */
  top: number;
  height: number;
};

export type DragPreviewRow = {
  /** 预览态下这一行显示的顺序号（0 起；渲染时 +1） */
  displayIndex: number;
  /** 让位位移（px）：向上让位为负，向下让位为正，被拖行恒为 0 */
  shift: number;
};

/** 指针落到哪一行：取行中心最近的一行，不要求精确命中。 */
export function resolveNearestRowIndex(
  pointerY: number,
  rows: DragRowMetrics[],
): number | null {
  let closestIndex: number | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;

  rows.forEach((row, index) => {
    const distance = Math.abs(pointerY - (row.top + row.height / 2));
    if (distance < closestDistance) {
      closestDistance = distance;
      closestIndex = index;
    }
  });

  return closestIndex;
}

/**
 * 拖动过程中的活体预览。
 *
 * - 被拖行由调用方按指针位移跟随（`shift` 恒为 0）；
 * - 被跨过的行整体让开 `gap`（被拖行高度），现场腾出落点空位；
 * - 序号同步显示预览后的位置，避免「松手才跳一下」。
 */
export function buildDragPreview(
  rowCount: number,
  fromIndex: number,
  toIndex: number,
  gap: number,
): DragPreviewRow[] {
  if (rowCount <= 0) return [];

  const from = clampIndex(fromIndex, rowCount);
  const to = clampIndex(toIndex, rowCount);
  const rows: DragPreviewRow[] = [];

  for (let index = 0; index < rowCount; index += 1) {
    if (index === from) {
      rows.push({ displayIndex: to, shift: 0 });
      continue;
    }

    if (from < to && index > from && index <= to) {
      rows.push({ displayIndex: index - 1, shift: -gap });
      continue;
    }

    if (from > to && index >= to && index < from) {
      rows.push({ displayIndex: index + 1, shift: gap });
      continue;
    }

    rows.push({ displayIndex: index, shift: 0 });
  }

  return rows;
}

function clampIndex(index: number, rowCount: number): number {
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.trunc(index), rowCount - 1));
}