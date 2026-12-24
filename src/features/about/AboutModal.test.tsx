// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { AboutModal } from './AboutModal';
import { ABOUT_LINKS, LICENSE_SUMMARY } from '../../domain/about';

const sampleLogStatus = {
  retentionDays: 30,
  retentionOptions: [14, 30, 90, 180],
  totalBytes: 2 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
  maxFileBytes: 4 * 1024 * 1024,
  fileCount: 3,
  directory: 'C:\\Users\\demo\\AppData\\Local\\com.ws1993.printassist\\logs',
};

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async (_url: string) => undefined),
  getLogStatus: vi.fn(async (): Promise<typeof sampleLogStatus | null> => null),
  setLogRetentionDays: vi.fn(
    async (_days: number): Promise<typeof sampleLogStatus> => sampleLogStatus,
  ),
  exportLogBundle: vi.fn(async (): Promise<string | null> => null),
}));

vi.mock('../../api/nativeBridge', () => ({
  openExternalUrl: mocks.openExternalUrl,
  getLogStatus: mocks.getLogStatus,
  setLogRetentionDays: mocks.setLogRetentionDays,
  exportLogBundle: mocks.exportLogBundle,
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
  mocks.getLogStatus.mockReset();
  mocks.getLogStatus.mockResolvedValue(sampleLogStatus);
  mocks.setLogRetentionDays.mockReset();
  mocks.setLogRetentionDays.mockResolvedValue(sampleLogStatus);
  mocks.exportLogBundle.mockReset();
  mocks.exportLogBundle.mockResolvedValue(null);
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

  it('日志与反馈区展示保留时长四档与当前占用', async () => {
    await renderModal();
    await waitFor(() => {
      expect(mocks.getLogStatus).toHaveBeenCalled();
    });
    for (const days of [14, 30, 90, 180]) {
      expect(screen.getByRole('button', { name: `${days} 天` })).toBeTruthy();
    }
    await waitFor(() => {
      expect(screen.getByText(/已占用 2\.0 MB \/ 50 MB/)).toBeTruthy();
    });
    expect(screen.getByText(/3 个文件/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /导出日志包/ })).toBeTruthy();
  });

  it('切换日志保留时长会调用后端并回显新选中项', async () => {
    await renderModal();
    await waitFor(() => {
      expect(mocks.getLogStatus).toHaveBeenCalled();
    });
    mocks.setLogRetentionDays.mockResolvedValue({ ...sampleLogStatus, retentionDays: 90 });
    fireEvent.click(screen.getByRole('button', { name: '90 天' }));
    await waitFor(() => {
      expect(mocks.setLogRetentionDays).toHaveBeenCalledWith(90);
    });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '90 天' }).getAttribute('aria-pressed'),
      ).toBe('true');
    });
  });

  it('导出日志包调用后端并反馈导出路径', async () => {
    await renderModal();
    await waitFor(() => {
      expect(mocks.getLogStatus).toHaveBeenCalled();
    });
    mocks.exportLogBundle.mockResolvedValue('D:\\logs\\PrintAssist-logs.zip');
    fireEvent.click(screen.getByRole('button', { name: /导出日志包/ }));
    await waitFor(() => {
      expect(mocks.exportLogBundle).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText(/日志包已导出/)).toBeTruthy();
    });
  });

  it('用户在保存对话框取消导出时不报错', async () => {
    await renderModal();
    await waitFor(() => {
      expect(mocks.getLogStatus).toHaveBeenCalled();
    });
    mocks.exportLogBundle.mockResolvedValue(null);
    fireEvent.click(screen.getByRole('button', { name: /导出日志包/ }));
    await waitFor(() => {
      expect(mocks.exportLogBundle).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText(/日志包已导出/)).toBeNull();
  });
});
