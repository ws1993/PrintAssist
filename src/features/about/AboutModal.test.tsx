// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App as AntdApp } from 'antd';
import { AboutModal, type AboutSectionKey } from './AboutModal';
import { ABOUT_LINKS, LICENSE_SUMMARY } from '../../domain/about';
import type { McpStatus } from '../../api/nativeBridge';

const sampleLogStatus = {
  retentionDays: 30,
  retentionOptions: [14, 30, 90, 180],
  totalBytes: 2 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
  maxFileBytes: 4 * 1024 * 1024,
  fileCount: 3,
  directory: 'C:\\Users\\demo\\AppData\\Local\\com.ws1993.printassist\\logs',
};

const sampleRunningMcp: McpStatus = {
  running: true,
  enabled: true,
  port: 38471,
  defaultPort: 38471,
  portOverriddenByEnv: false,
  endpoint: 'http://127.0.0.1:38471/mcp',
  healthEndpoint: 'http://127.0.0.1:38471/health',
  startedAt: Date.now() - 10 * 60_000,
};

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async (_url: string) => undefined),
  getLogStatus: vi.fn(async (): Promise<typeof sampleLogStatus | null> => null),
  setLogRetentionDays: vi.fn(
    async (_days: number): Promise<typeof sampleLogStatus> => sampleLogStatus,
  ),
  exportLogBundle: vi.fn(async (): Promise<string | null> => null),
  getMcpStatus: vi.fn(async (): Promise<McpStatus | null> => null),
  startMcpServer: vi.fn(async (): Promise<McpStatus> => sampleRunningMcp),
  stopMcpServer: vi.fn(
    async (): Promise<McpStatus> => ({
      ...sampleRunningMcp,
      running: false,
      enabled: false,
      startedAt: null,
    }),
  ),
  setMcpPort: vi.fn(
    async (port: number): Promise<McpStatus> => ({
      ...sampleRunningMcp,
      port,
      endpoint: `http://127.0.0.1:${port}/mcp`,
      healthEndpoint: `http://127.0.0.1:${port}/health`,
    }),
  ),
}));

vi.mock('../../api/nativeBridge', () => ({
  openExternalUrl: mocks.openExternalUrl,
  getLogStatus: mocks.getLogStatus,
  setLogRetentionDays: mocks.setLogRetentionDays,
  exportLogBundle: mocks.exportLogBundle,
  getMcpStatus: mocks.getMcpStatus,
  startMcpServer: mocks.startMcpServer,
  stopMcpServer: mocks.stopMcpServer,
  setMcpPort: mocks.setMcpPort,
  toErrorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

const writeText = vi.fn(async (_text: string) => undefined);

async function renderModal(options?: {
  onCheckUpdate?: () => void;
  initialSection?: AboutSectionKey;
}) {
  await act(async () => {
    render(
      createElement(
        AntdApp,
        null,
        createElement(AboutModal, {
          open: true,
          onClose: () => undefined,
          onCheckUpdate: options?.onCheckUpdate ?? (() => undefined),
          selectedPrinterName: 'HP LaserJet M1005',
          initialSection: options?.initialSection,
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
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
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
  mocks.getMcpStatus.mockReset();
  mocks.getMcpStatus.mockResolvedValue(sampleRunningMcp);
  mocks.startMcpServer.mockReset();
  mocks.startMcpServer.mockResolvedValue(sampleRunningMcp);
  mocks.stopMcpServer.mockReset();
  mocks.stopMcpServer.mockResolvedValue({
    ...sampleRunningMcp,
    running: false,
    enabled: false,
    startedAt: null,
  });
  mocks.setMcpPort.mockReset();
  mocks.setMcpPort.mockImplementation(async (port: number) => ({
    ...sampleRunningMcp,
    port,
    endpoint: `http://127.0.0.1:${port}/mcp`,
    healthEndpoint: `http://127.0.0.1:${port}/health`,
  }));
});

afterEach(() => {
  cleanup();
});

describe('关于弹窗（左侧导航设置中心）', () => {
  it('默认展示概览与关于：版本号、许可摘要与项目链接', async () => {
    await renderModal();
    expect(screen.getAllByText('v1.0.16').length).toBeGreaterThan(0);
    expect(screen.getByText(new RegExp(LICENSE_SUMMARY.slice(0, 6)))).toBeTruthy();
    expect(screen.getByRole('button', { name: /GitHub 仓库/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /问题反馈/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /MCP 服务/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /日志与反馈/ })).toBeTruthy();
  });

  it('点击仓库卡片时用白名单链接打开外部浏览器', async () => {
    await renderModal();
    fireEvent.click(screen.getByRole('button', { name: /GitHub 仓库/ }));
    await waitFor(() => {
      expect(mocks.openExternalUrl).toHaveBeenCalledWith(ABOUT_LINKS.repository);
    });
  });

  it('点击侧栏检查更新时回调宿主而不是自己实现更新逻辑', async () => {
    const onCheckUpdate = vi.fn();
    await renderModal({ onCheckUpdate });
    fireEvent.click(screen.getByRole('button', { name: /检查更新/ }));
    expect(onCheckUpdate).toHaveBeenCalledTimes(1);
  });

  it('切换到日志与反馈页：展示保留时长、占用、导出及诊断反馈动作', async () => {
    await renderModal();
    fireEvent.click(screen.getByRole('tab', { name: /日志与反馈/ }));
    await waitFor(() => {
      expect(mocks.getLogStatus).toHaveBeenCalled();
    });
    for (const days of [14, 30, 90, 180]) {
      expect(screen.getByRole('button', { name: `${days} 天` })).toBeTruthy();
    }
    expect(screen.getByText(/2\.0 MB \/ 50 MB/)).toBeTruthy();
    expect(screen.getByText(/3 个文件/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /新建 Issue/ }));
    await waitFor(() => {
      expect(mocks.openExternalUrl).toHaveBeenCalledWith(ABOUT_LINKS.newIssue);
    });

    fireEvent.click(screen.getByRole('button', { name: /复制诊断信息/ }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const copiedText = writeText.mock.calls[0][0];
    expect(copiedText).toContain('应用版本：v1.0.16');
    expect(copiedText).toContain('当前打印机：HP LaserJet M1005');
    expect(copiedText).toContain('内置 MCP：http://127.0.0.1:38471/mcp');
  });

  it('切换日志保留时长与导出日志包行为正确', async () => {
    await renderModal({ initialSection: 'logs' });
    await waitFor(() => {
      expect(mocks.getLogStatus).toHaveBeenCalled();
    });
    mocks.setLogRetentionDays.mockResolvedValue({ ...sampleLogStatus, retentionDays: 90 });
    fireEvent.click(screen.getByRole('button', { name: '90 天' }));
    await waitFor(() => {
      expect(mocks.setLogRetentionDays).toHaveBeenCalledWith(90);
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '90 天' }).getAttribute('aria-pressed')).toBe(
        'true',
      );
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

  it('MCP 服务页支持停止与重新启动并正确切换状态徽章', async () => {
    await renderModal({ initialSection: 'mcp' });
    await waitFor(() => {
      expect(screen.getByText('运行中')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /停止服务/ }));
    await waitFor(() => {
      expect(mocks.stopMcpServer).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText('已停止')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /启动服务/ }));
    await waitFor(() => {
      expect(mocks.startMcpServer).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText('运行中')).toBeTruthy();
    });
  });

  it('MCP 端口支持校验、修改应用并更新服务地址', async () => {
    await renderModal({ initialSection: 'mcp' });
    await waitFor(() => {
      expect(screen.getByText('运行中')).toBeTruthy();
    });

    const portInput = screen.getByLabelText('MCP 监听端口') as HTMLInputElement;
    fireEvent.change(portInput, { target: { value: '80' } });
    expect(screen.getByRole('alert').textContent).toContain('1024–65535');
    expect((screen.getByRole('button', { name: /应用并重启/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.change(portInput, { target: { value: '39000' } });
    const applyBtn = screen.getByRole('button', { name: /应用并重启/ }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(mocks.setMcpPort).toHaveBeenCalledWith(39000);
    });
    await waitFor(() => {
      expect(screen.getByText('http://127.0.0.1:39000/mcp')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '复制 MCP 服务地址' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('http://127.0.0.1:39000/mcp');
    });
  });

  it('MCP 异常态展示失败原因并提供重试启动入口，环境变量接管时禁用端口编辑', async () => {
    mocks.getMcpStatus.mockResolvedValue({
      ...sampleRunningMcp,
      running: false,
      portOverriddenByEnv: true,
      startedAt: null,
      lastError: '端口 38471 已被其他程序占用，请更换端口后重试',
    });

    await renderModal({ initialSection: 'mcp' });
    await waitFor(() => {
      expect(screen.getByText('启动失败')).toBeTruthy();
    });
    expect(screen.getByText(/端口 38471 已被其他程序占用/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /重试启动/ })).toBeTruthy();
    expect((screen.getByLabelText('MCP 监听端口') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/PRINTASSIST_MCP_PORT/)).toBeTruthy();
  });
});
