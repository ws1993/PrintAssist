// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReleaseNotes } from './ReleaseNotes';

afterEach(cleanup);

describe('发布说明渲染', () => {
  it('分类标题与条目按结构渲染，不再露出 Markdown 符号', () => {
    const { container } = render(
      <ReleaseNotes
        markdown={'### 新增\n\n- 顶栏新增「关于」入口\n\n### 修复\n\n- 修复弹窗说明'}
        onOpenLink={() => undefined}
      />,
    );
    const headings = container.querySelectorAll('.update-modal-notes-heading');
    expect(Array.from(headings).map((node) => node.textContent)).toEqual(['新增', '修复']);
    const items = container.querySelectorAll('.update-modal-notes-list li');
    expect(Array.from(items).map((node) => node.textContent)).toEqual([
      '顶栏新增「关于」入口',
      '修复弹窗说明',
    ]);
    expect(container.textContent).not.toContain('###');
    expect(container.textContent).not.toContain('- 顶栏');
  });

  it('链接渲染为按钮，点击回调携带原始地址', () => {
    const onOpenLink = vi.fn();
    render(<ReleaseNotes markdown={'详见 [发布页](https://example.com/releases)'} onOpenLink={onOpenLink} />);
    fireEvent.click(screen.getByRole('button', { name: '发布页' }));
    expect(onOpenLink).toHaveBeenCalledWith('https://example.com/releases');
  });
});
