import { describe, expect, it } from 'vitest';
import { parseReleaseNoteInline, parseReleaseNotes } from './releaseNotes';

describe('发布说明 Markdown 解析', () => {
  it('把标题与列表解析为结构化块，而不是裸文本', () => {
    const blocks = parseReleaseNotes('### 新增\n\n- 条目一\n- 条目二\n\n### 修复\n\n- 修复项');
    expect(blocks.map((block) => block.kind)).toEqual(['heading', 'list', 'heading', 'list']);
    const heading = blocks[0];
    expect(heading.kind === 'heading' && heading.level === 3).toBe(true);
    expect(heading.kind === 'heading' && heading.inline).toEqual([{ kind: 'text', text: '新增' }]);
    const list = blocks[1];
    expect(list.kind === 'list' && list.ordered === false).toBe(true);
    expect(list.kind === 'list' && list.items).toEqual([
      [{ kind: 'text', text: '条目一' }],
      [{ kind: 'text', text: '条目二' }],
    ]);
  });

  it('识别有序列表与段落，列表类型切换时拆分', () => {
    const blocks = parseReleaseNotes('说明段落\n第二行\n1. 第一步\n2. 第二步\n- 补充');
    expect(blocks.map((block) => block.kind)).toEqual(['paragraph', 'list', 'list']);
    const ordered = blocks[1];
    expect(ordered.kind === 'list' && ordered.ordered).toBe(true);
    const unordered = blocks[2];
    expect(unordered.kind === 'list' && unordered.ordered).toBe(false);
  });

  it('行内加粗、行内代码与 http(s) 链接被切分', () => {
    expect(parseReleaseNoteInline('修复 **弹窗** 的 `body` 渲染，详见 [说明](https://example.com/a)')).toEqual([
      { kind: 'text', text: '修复 ' },
      { kind: 'strong', text: '弹窗' },
      { kind: 'text', text: ' 的 ' },
      { kind: 'code', text: 'body' },
      { kind: 'text', text: ' 渲染，详见 ' },
      { kind: 'link', text: '说明', url: 'https://example.com/a' },
    ]);
  });

  it('列表续行并入上一项，分隔线被忽略', () => {
    const blocks = parseReleaseNotes('- 第一条\n  续行内容\n\n---\n\n第二条段落');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      kind: 'list',
      ordered: false,
      items: [[{ kind: 'text', text: '第一条\n续行内容' }]],
    });
    expect(blocks[1]).toEqual({
      kind: 'paragraph',
      inline: [{ kind: 'text', text: '第二条段落' }],
    });
  });

  it('空文本与仅空白返回空数组', () => {
    expect(parseReleaseNotes('')).toEqual([]);
    expect(parseReleaseNotes('  \n\n  ')).toEqual([]);
  });
});
