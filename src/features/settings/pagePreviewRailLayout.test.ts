import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles/preview.css', import.meta.url), 'utf8');

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Missing CSS rule: ${selector}`);
  return match[1].replace(/\s+/g, ' ').trim();
}

describe('预览弹窗的高度与分栏', () => {
  it('弹窗主体是一整块左右分栏舞台，高度只在这里定义一次', () => {
    const rule = ruleBody('.page-preview-modal-body');
    expect(rule).toContain('display: flex');
    expect(rule).toContain('align-items: stretch');
    // 高度集中在一处，内部子块不再各自写死高度（避免「弹窗里套弹窗」）
    expect(rule).toContain('height: min(72vh, 660px)');
    expect(rule).toContain('min-height: 320px');
  });

  it('右侧舞台是纵向 flex，工具条不参与压缩', () => {
    const rule = ruleBody('.page-preview-stage');
    expect(rule).toContain('flex: 1');
    expect(rule).toContain('flex-direction: column');
    expect(rule).toContain('min-height: 0');
    expect(ruleBody('.page-preview-toolbar')).toContain('flex-shrink: 0');
  });
});

describe('页面画布与缩放', () => {
  it('画布是唯一的滚动容器，且不再是一张带边框的内层卡片', () => {
    const rule = ruleBody('.page-preview-canvas');
    expect(rule).toContain('overflow: auto');
    expect(rule).toContain('flex: 1');
    expect(rule).toContain('min-height: 0');
    // 内层不再画边框/圆角：这就是「模态框后面还有模态框」的根因
    expect(rule).not.toContain('border:');
    expect(rule).not.toContain('border-radius');
    // 画布不得成为定位上下文，否则缩放条会挂在滚动内容上、跟着一起滚
    expect(rule).not.toContain('position:');
  });

  it('定位参照放在不滚动的外层，缩放条才能钉在可视区角落', () => {
    const wrap = ruleBody('.page-preview-canvas-wrap');
    expect(wrap).toContain('position: relative');
    expect(wrap).toContain('flex: 1');
    expect(wrap).toContain('min-height: 0');
    // 外层不滚动，滚动只发生在内层
    expect(wrap).not.toContain('overflow');
  });

  it('缩放控件绝对定位在右下角：不随内容滚动，也不占据文档流', () => {
    const rule = ruleBody('.page-preview-zoom-dock');
    expect(rule).toContain('position: absolute');
    expect(rule).toContain('right: 14px');
    expect(rule).toContain('bottom: 14px');
    // 绝对定位 + 不在 flex 流里，页面内容不会被它挤走
    expect(rule).not.toContain('position: static');
  });

  it('页码与翻页是页面内联控件，不再占用弹窗 footer', () => {
    expect(ruleBody('.page-preview-page-box')).toContain('border: 1px solid var(--border-light)');
    expect(ruleBody('.page-preview-page-input')).toContain('text-align: right');
    expect(ruleBody('.page-preview-nav')).toContain('width: 28px');
    // 旧 footer 布局已移除
    expect(css).not.toContain('.page-preview-modal-footer');
  });
});

describe('左侧缩略图栏', () => {
  it('贴边分隔而不是一张卡片，宽度收起/展开走过渡', () => {
    const rule = ruleBody('.page-rail');
    expect(rule).toContain('border-right: 1px solid var(--border-light)');
    expect(rule).toContain('background: transparent');
    expect(rule).toContain('width: var(--rail-collapsed-width)');
    expect(rule).toContain('--rail-collapsed-width: 34px');
    expect(rule).toContain('--rail-expanded-width: 132px');
    expect(rule).toContain('transition: width 180ms');
    expect(rule).toContain('overflow: hidden');
  });

  it('展开态只切换宽度变量', () => {
    expect(ruleBody('.page-rail.is-open')).toContain('width: var(--rail-expanded-width)');
    expect(ruleBody('.page-rail-panel')).toContain('width: var(--rail-expanded-width)');
  });

  it('缩略图列表是弹窗内的独立滚动容器', () => {
    const list = ruleBody('.page-rail-list');
    expect(list).toContain('overflow-y: auto');
    expect(list).toContain('min-height: 0');
  });

  it('缩略图按比例内嵌，不撑破窄轨', () => {
    const thumb = ruleBody('.page-rail-thumb img');
    expect(thumb).toContain('max-width: 100%');
    expect(thumb).toContain('max-height: 100%');
    expect(thumb).toContain('object-fit: contain');
  });

  it('当前页有高亮，与普通条目区分', () => {
    expect(ruleBody('.page-rail-item.is-active')).toContain('border-color: var(--primary-border)');
    expect(ruleBody('.page-rail-item.is-active .page-rail-item-label')).toContain('color: var(--primary)');
  });

  it('收起态是竖排窄轨，点一下即可展开', () => {
    expect(ruleBody('.page-rail-collapsed')).toContain('flex-direction: column');
    expect(ruleBody('.page-rail-collapsed-label')).toContain('writing-mode: vertical-rl');
  });
});