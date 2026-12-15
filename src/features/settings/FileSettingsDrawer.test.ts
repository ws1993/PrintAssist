// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { FileSettingsDrawer, formatPageNumbersToRanges } from './FileSettingsDrawer';
import { createDefaultGlobalSettings } from '../../domain/printSettings';
import type { QueueItem } from '../../domain/queueTypes';

afterEach(cleanup);

function makeItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id: 'item-txt',
    path: 'C:\\docs\\notes.txt',
    fileName: 'notes.txt',
    kind: 'text',
    pageCount: 5,
    status: 'ready',
    override: {},
    addedAt: 1,
    modifiedAt: null,
    createdAt: null,
    ...overrides,
  };
}

describe('FileSettingsDrawer 拆分后回归验证', () => {
  it('保留 formatPageNumbersToRanges 导出', () => {
    expect(formatPageNumbersToRanges([1, 2, 3, 5])).toBe('1-3, 5');
  });

  it('打开抽屉展示元信息、页码区与打印覆盖区，修改份数并保存返回对应 override', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    render(
      createElement(
        AntdApp,
        null,
        createElement(FileSettingsDrawer, {
          open: true,
          item: makeItem(),
          globalSettings: createDefaultGlobalSettings('测试打印机'),
          colorEnabled: true,
          duplexEnabled: true,
          onClose,
          onSave,
        }),
      ),
    );

    expect(screen.getByText('notes.txt')).toBeTruthy();
    expect(screen.getByText('共 5 页')).toBeTruthy();
    expect(screen.getByText('打印参数覆盖')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '增加份数' }));
    fireEvent.click(screen.getByRole('button', { name: /保存设置/ }));

    expect(onSave).toHaveBeenCalledWith({ copies: 2 }, undefined);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
