import { describe, expect, it } from 'vitest';
import { computeFloatingMenuPosition } from './FloatingSelect';

const viewport = { width: 1280, height: 800 };

describe('computeFloatingMenuPosition', () => {
  it('空间充足时贴在触发器下方并限制首选最大高度', () => {
    const position = computeFloatingMenuPosition(
      { top: 100, bottom: 130, left: 200, width: 120 },
      viewport,
    );

    expect(position.placement).toBe('bottom');
    expect(position.top).toBe(136);
    expect(position.left).toBe(200);
    expect(position.width).toBe(120);
    expect(position.maxHeight).toBe(280);
  });

  it('下方空间不足时翻转到上方并与触发器上沿留出间距', () => {
    const position = computeFloatingMenuPosition(
      { top: 700, bottom: 730, left: 200, width: 120 },
      viewport,
    );

    expect(position.placement).toBe('top');
    expect(position.top + position.maxHeight).toBe(694);
    expect(position.maxHeight).toBe(280);
  });

  it('菜单宽度不小于 minWidth，缺省跟随触发器宽度', () => {
    const narrowTrigger = { top: 100, bottom: 130, left: 200, width: 70 };

    expect(computeFloatingMenuPosition(narrowTrigger, viewport).width).toBe(70);
    expect(computeFloatingMenuPosition(narrowTrigger, viewport, 240).width).toBe(240);
  });

  it('靠右的触发器会把菜单左边界夹进视口', () => {
    const position = computeFloatingMenuPosition(
      { top: 100, bottom: 130, left: 1250, width: 70 },
      viewport,
    );

    expect(position.left).toBe(1202);
    expect(position.left + position.width).toBeLessThanOrEqual(viewport.width);
  });
});
