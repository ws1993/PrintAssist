/**
 * 发布说明（GitHub Release 正文 / CHANGELOG 段落）的轻量 Markdown 解析。
 *
 * 只覆盖发布说明实际会用到的子集：标题（#）、无序/有序列表、段落、加粗、行内代码与链接。
 * 解析结果交给 React 元素渲染，全程不产生 HTML 字符串。
 */

export type ReleaseNoteInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; text: string; url: string };

export type ReleaseNoteBlock =
  | { kind: 'heading'; level: number; inline: ReleaseNoteInline[] }
  | { kind: 'paragraph'; inline: ReleaseNoteInline[] }
  | { kind: 'list'; ordered: boolean; items: ReleaseNoteInline[][] };

const INLINE_PATTERN = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const UNORDERED_PATTERN = /^\s*[-*+]\s+(.*)$/;
const ORDERED_PATTERN = /^\s*\d+[.)]\s+(.*)$/;
const RULE_PATTERN = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;

/** 把一行文本切分为纯文本 / 加粗 / 行内代码 / http(s) 链接片段。 */
export function parseReleaseNoteInline(text: string): ReleaseNoteInline[] {
  const nodes: ReleaseNoteInline[] = [];
  let cursor = 0;
  INLINE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > cursor) {
      nodes.push({ kind: 'text', text: text.slice(cursor, match.index) });
    }
    if (match[1] !== undefined) {
      nodes.push({ kind: 'strong', text: match[1] });
    } else if (match[2] !== undefined) {
      nodes.push({ kind: 'code', text: match[2] });
    } else if (match[3] !== undefined && match[4] !== undefined) {
      nodes.push({ kind: 'link', text: match[3], url: match[4] });
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) {
    nodes.push({ kind: 'text', text: text.slice(cursor) });
  }
  return nodes;
}

/** 把发布说明 Markdown 文本解析为块结构；空文本返回空数组。 */
export function parseReleaseNotes(markdown: string): ReleaseNoteBlock[] {
  const blocks: ReleaseNoteBlock[] = [];
  const lines = (markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  let paragraphLines: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushParagraph = () => {
    const text = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (text) {
      blocks.push({ kind: 'paragraph', inline: parseReleaseNoteInline(text) });
    }
  };

  const flushList = () => {
    if (list && list.items.length > 0) {
      blocks.push({
        kind: 'list',
        ordered: list.ordered,
        items: list.items.map((item) => parseReleaseNoteInline(item)),
      });
    }
    list = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/g, '');
    const trimmed = line.trim();

    if (trimmed === '' || RULE_PATTERN.test(line)) {
      flushParagraph();
      flushList();
      continue;
    }

    const heading = HEADING_PATTERN.exec(trimmed);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({
        kind: 'heading',
        level: heading[1].length,
        inline: parseReleaseNoteInline(heading[2].trim()),
      });
      continue;
    }

    const unordered = UNORDERED_PATTERN.exec(line);
    const ordered = unordered ? null : ORDERED_PATTERN.exec(line);
    const itemText = unordered ? unordered[1] : ordered ? ordered[1] : null;

    if (itemText !== null) {
      flushParagraph();
      const isOrdered = ordered !== null;
      if (!list || list.ordered !== isOrdered) {
        flushList();
        list = { ordered: isOrdered, items: [] };
      }
      list.items.push(itemText.trim());
      continue;
    }

    if (list && list.items.length > 0) {
      // 列表项的续行（缩进或直接换行）并入上一项
      const last = list.items.length - 1;
      list.items[last] = `${list.items[last]}\n${trimmed}`;
      continue;
    }

    paragraphLines.push(trimmed);
  }

  flushParagraph();
  flushList();
  return blocks;
}
