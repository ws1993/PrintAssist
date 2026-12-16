import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const modalsCss = readFileSync(new URL('./modals.css', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');

function reducedMotionBlock(): string {
  const match = modalsCss.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/);
  if (!match) throw new Error('modals.css 缺少 prefers-reduced-motion 降级块');
  return match[1];
}

describe('减少动画偏好', () => {
  it('降级规则不得命中 antd 元素，避免浮层定位状态机被打断', () => {
    const block = reducedMotionBlock();
    // 通配符写法会把 antd 弹层的入场动画一起压缩，rc-trigger 量到 0×0 后放弃对齐，
    // 弹层会永久停在 -1000vw/-1000vh 隐藏位（清空、批量删除的确认气泡点不出来）。
    expect(block).toContain("[class*='ant-']");
    expect(block).not.toMatch(/(^|[\s,{])\*:not\(\.spin\)/);
  });

  it('antd 自身动效由 ConfigProvider token.motion 关闭', () => {
    expect(appSource).toContain('usePrefersReducedMotion');
    expect(appSource).toContain('motion: !prefersReducedMotion');
  });

  it('旋转指示器保持循环，避免加载图标停住被误判为卡死', () => {
    const block = reducedMotionBlock();
    // .spin / .spin-once 在规则里被 :not() 排除，因此仍按各自声明循环或单次播放。
    expect(block).toContain(':not(.spin)');
    expect(block).toContain(':not(.spin-once)');
  });
});