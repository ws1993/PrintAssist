import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles/queue.css', import.meta.url), 'utf8');

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Missing CSS rule: ${selector}`);
  return match[1].replace(/\s+/g, ' ').trim();
}

describe('文件队列滚动布局', () => {
  it('外层容器只撑满剩余高度，不再承担滚动', () => {
    const rule = ruleBody('.queue-content-wrap');
    expect(rule).toContain('min-height: 0');
    expect(rule).toContain('overflow: hidden');
    expect(rule).not.toContain('overflow-y: auto');
  });

  it('表格卡片占满剩余高度并成为列容器，表头与列表分区', () => {
    const rule = ruleBody('.queue-table-card');
    expect(rule).toContain('flex: 1');
    expect(rule).toContain('min-height: 0');
    expect(rule).toContain('flex-direction: column');
    expect(rule).toContain('overflow: hidden');
  });

  it('文件列表是唯一滚动容器，大量文件时表头保持可见', () => {
    const rule = ruleBody('.queue-list');
    expect(rule).toContain('flex: 1');
    expect(rule).toContain('min-height: 0');
    expect(rule).toContain('overflow-y: auto');
    expect(rule).toContain('scrollbar-gutter: stable');
  });

  it('表头不参与滚动，并预留滚动条槽宽度与列对齐', () => {
    const rule = ruleBody('.table-header-row');
    expect(rule).toContain('flex-shrink: 0');
    expect(rule).toContain('var(--queue-scroll-gutter)');
  });
});

describe('顺序列', () => {
  it('首列宽度同时容纳两位序号与拖拽手柄', () => {
    expect(ruleBody('.table-header-row')).toContain('grid-template-columns: 46px 44px');
    expect(ruleBody('.queue-row')).toContain('grid-template-columns: 46px 44px');
  });

  it('拖拽手柄使用 move 光标，禁用时回到 not-allowed', () => {
    expect(ruleBody('.row-drag-handle')).toContain('cursor: move');
    expect(ruleBody('.row-drag-handle:disabled')).toContain('cursor: not-allowed');
  });
});

describe('拖拽活体预览', () => {
  it('被拖行跟手浮起，且禁用过渡以免落后于指针', () => {
    const rule = ruleBody('.queue-row.dragging');
    // .queue-row 本身是 transition: all .2s，这里必须显式压掉，否则拖动会延迟半拍
    expect(rule).toContain('transition: none');
    expect(rule).toContain('z-index: 5');
    expect(rule).toContain('position: relative');
  });

  it('让位行只过渡 transform，不牵动其它属性', () => {
    expect(ruleBody('.queue-row.drag-shifting')).toContain('transition: transform');
  });
});

describe('时间列（按需显示）', () => {
  it('时间列默认折成零宽，仅在按时间排序时展开为固定宽度', () => {
    expect(ruleBody('.queue-table-card')).toContain('--queue-time-col-width: 0px');
    expect(ruleBody('.queue-table-card.show-time')).toContain('--queue-time-col-width: 92px');
  });

  it('表头与数据行共用同一套列定义，折起展开都不改变轨道数量', () => {
    const headerTracks = ruleBody('.table-header-row').match(/grid-template-columns:[^;]*;/)?.[0];
    const rowTracks = ruleBody('.queue-row').match(/grid-template-columns:[^;]*;/)?.[0];
    expect(headerTracks).toBeDefined();
    expect(headerTracks).toBe(rowTracks);
    expect(headerTracks).toContain('var(--queue-time-col-width)');
  });

  it('列轨道宽度走过渡，切排序时不瞬间跳位', () => {
    expect(ruleBody('.table-header-row')).toContain('transition: grid-template-columns');
    expect(ruleBody('.queue-row')).toContain('grid-template-columns 200ms');
  });

  it('折起的时间列内容可裁剪，不会撑开零宽轨道', () => {
    const header = ruleBody('.time-col-header');
    expect(header).toContain('overflow: hidden');
    expect(header).toContain('white-space: nowrap');
    const cell = ruleBody('.time-cell');
    expect(cell).toContain('overflow: hidden');
    expect(cell).toContain('min-width: 0');
  });

  it('时间文案不换行，展开收起时行高保持稳定', () => {
    expect(ruleBody('.time-cell-date')).toContain('white-space: nowrap');
    expect(ruleBody('.time-cell-clock')).toContain('white-space: nowrap');
  });
});

describe('队列顶部工具栏防挤压折行', () => {
  it('工具栏外层按逻辑分组换行，右区保持右对齐且不被压缩', () => {
    expect(ruleBody('.action-toolbar')).toContain('flex-wrap: wrap');
    const right = ruleBody('.toolbar-right');
    expect(right).toContain('flex-shrink: 0');
    expect(right).toContain('margin-left: auto');
  });

  it('统计胶囊与工具栏按钮禁止文字竖向断行', () => {
    const ecoBar = ruleBody('.paper-calculator-bar');
    expect(ecoBar).toContain('white-space: nowrap');
    expect(ecoBar).toContain('flex-shrink: 0');

    const ecoStat = ruleBody('.eco-stat');
    expect(ecoStat).toContain('white-space: nowrap');
    expect(ecoStat).toContain('flex-shrink: 0');

    for (const selector of [
      '.batch-selection-box',
      '.btn-batch-trigger',
      '.btn-ghost-danger',
      '.btn-toolbar-control,\r\n.btn-toolbar-stop',
      '.btn-primary-print',
    ]) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\r\\n/g, '\\s*');
      const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
      expect(match, `Missing CSS rule: ${selector}`).toBeTruthy();
      const body = match![1].replace(/\s+/g, ' ');
      expect(body).toContain('white-space: nowrap');
      expect(body).toContain('flex-shrink: 0');
    }
  });
});
