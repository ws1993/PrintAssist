// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { AboutModal } from './AboutModal';
import { ABOUT_LINKS, LICENSE_SUMMARY } from '../../domain/about';

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async (_url: string) => undefined),
}));

vi.mock('../../api/nativeBridge', () => ({
  openExternalUrl: mocks.openExternalUrl,
}));

const writeText = vi.fn(async (_text: string) => undefined);

async function renderModal(onCheckUpdate: () => void = () => undefined) {
  await act(async () => {
    render(
      createElement(
        AntdApp,
        null,
        createElement(AboutModal, {
          open: true,
          onClose: () => undefined,
          onCheckUpdate,
          selectedPrinterName: 'HP LaserJet M1005',
        }),
      ),
    );
  });
}

beforeEach(() => {
  (globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = '1.0.16';
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  mocks.openExternalUrl.mockClear();
  writeText.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('关于弹窗', () => {
  it('展示版本号、许可摘要与反馈入口', async () => {
    await renderModal();
    expect(screen.getByText('v1.0.16')).toBeTruthy();
    expect(screen.getByText(new RegExp(LICENSE_SUMMARY.slice(0, 6)))).toBeTruthy();
    expect(screen.getByRole('button', { name: /GitHub 仓库/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /问题反馈/ })).toBeTruthy();
  });

  it('点击仓库行时用白名单链接打开外部浏览器', async () => {
    await renderModal();
    fireEvent.click(screen.getByRole('button', { name: /GitHub 仓库/ }));
    await waitFor(() => {
      expect(mocks.openExternalUrl).toHaveBeenCalledWith(ABOUT_LINKS.repository);
    });
  });

  it('新建 Issue 打开模板选择页', async () => {
    await renderModal();
    fireEvent.click(screen.getByRole('button', { name: /新建 Issue/ }));
    await waitFor(() => {
      expect(mocks.openExternalUrl).toHaveBeenCalledWith(ABOUT_LINKS.newIssue);
    });
  });

  it('复制诊断信息包含版本、系统与当前打印机', async () => {
    await renderModal();
    fireEvent.click(screen.getByRole('button', { name: /复制诊断信息/ }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const copiedText = writeText.mock.calls[0][0];
    expect(copiedText).toContain('应用版本：v1.0.16');
    expect(copiedText).toContain('当前打印机：HP LaserJet M1005');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /已复制诊断信息/ })).toBeTruthy();
    });
  });

  it('点击检查更新时回调宿主而不是自己实现更新逻辑', async () => {
    const onCheckUpdate = vi.fn();
    await renderModal(onCheckUpdate);
    fireEvent.click(screen.getByRole('button', { name: /检查更新/ }));
    expect(onCheckUpdate).toHaveBeenCalledTimes(1);
  });
});
