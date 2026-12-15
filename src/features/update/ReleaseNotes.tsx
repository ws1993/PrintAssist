import { Fragment, useMemo, type ReactNode } from 'react';
import { parseReleaseNotes, type ReleaseNoteInline } from '../../domain/releaseNotes';

interface ReleaseNotesProps {
  markdown: string;
  onOpenLink: (url: string) => void;
}

function renderInline(nodes: ReleaseNoteInline[], keyPrefix: string, onOpenLink: (url: string) => void): ReactNode {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    if (node.kind === 'strong') {
      return <strong key={key}>{node.text}</strong>;
    }
    if (node.kind === 'code') {
      return (
        <code key={key} className="update-modal-notes-code">
          {node.text}
        </code>
      );
    }
    if (node.kind === 'link') {
      return (
        <button
          key={key}
          type="button"
          className="update-modal-notes-link"
          onClick={() => onOpenLink(node.url)}
        >
          {node.text}
        </button>
      );
    }
    return <Fragment key={key}>{node.text}</Fragment>;
  });
}

/** 发布说明渲染：标题、列表与段落按结构排版，链接走宿主外部浏览器打开。 */
export function ReleaseNotes({ markdown, onOpenLink }: ReleaseNotesProps) {
  const blocks = useMemo(() => parseReleaseNotes(markdown), [markdown]);

  return (
    <div className="update-modal-notes-body">
      {blocks.map((block, blockIndex) => {
        if (block.kind === 'heading') {
          return (
            <div
              key={`h-${blockIndex}`}
              className="update-modal-notes-heading"
              role="heading"
              aria-level={Math.min(block.level + 1, 5)}
            >
              {renderInline(block.inline, `h${blockIndex}`, onOpenLink)}
            </div>
          );
        }
        if (block.kind === 'list') {
          const items = block.items.map((item, itemIndex) => (
            <li key={`i-${blockIndex}-${itemIndex}`}>
              {renderInline(item, `i${blockIndex}-${itemIndex}`, onOpenLink)}
            </li>
          ));
          return block.ordered ? (
            <ol key={`l-${blockIndex}`} className="update-modal-notes-list">
              {items}
            </ol>
          ) : (
            <ul key={`l-${blockIndex}`} className="update-modal-notes-list">
              {items}
            </ul>
          );
        }
        return (
          <p key={`p-${blockIndex}`} className="update-modal-notes-paragraph">
            {renderInline(block.inline, `p${blockIndex}`, onOpenLink)}
          </p>
        );
      })}
    </div>
  );
}
