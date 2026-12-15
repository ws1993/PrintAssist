// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { GlobalSettingsPanel } from './GlobalSettingsPanel';
import { createDefaultGlobalSettings, type PrintSettings } from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';

/** 驱动上报了「自动选择」的打印机（多数 Windows 驱动都会上报）。 */
const autoPrinter: SystemPrinter = {
  name: '测试打印机',
  portName: 'USB001',
  isDefault: true,
  state: 'ready',
  statusCode: 0,
  color: { support: 'supported', source: 'driver' },
  duplex: { support: 'supported', source: 'driver' },
  paperSources: [
    { code: 15, name: '自动选择' },
    { code: 258, name: '纸盘1' },
    { code: 259, name: '纸盘2' },
  ],
};

afterEach(cleanup);

function renderPanel(
  settings = createDefaultGlobalSettings(autoPrinter.name),
  onChange: (next: PrintSettings) => void = () => { },
  loadingPrinters = false,
  onRefreshPrinters: () => void = () => { },
) {
  render(
    createElement(GlobalSettingsPanel, {
      printers: [autoPrinter],
      settings,
      effectiveSettings: settings,
      loadingPrinters,
      onRefreshPrinters,
      onChange,
      paperSourceLabels: {},
      onPaperSourceLabelChange: () => { },
    }),
  );
}

function expandMoreSettings() {
  const toggle = screen.getByRole('button', { name: /更多设置/ });
  if (toggle.getAttribute('aria-expanded') !== 'true') {
    fireEvent.click(toggle);
  }
  return toggle;
}

describe('公共设置一级与二级折叠', () => {
  it('默认仅展开色彩模式、单双面与装订、打印份数，收起纸张来源与页面缩放', () => {
    renderPanel();

    expect(screen.getByText('色彩模式')).toBeTruthy();
    expect(screen.getByText('单双面与装订')).toBeTruthy();
    expect(screen.getByText('打印份数')).toBeTruthy();

    const toggle = screen.getByRole('button', { name: /更多设置/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('纸盒 · 缩放');
    expect(screen.queryByTitle('选择进纸盒')).toBeNull();
    expect(screen.queryByRole('button', { name: '适合页面' })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTitle('选择进纸盒')).toBeTruthy();
    expect(screen.getByRole('button', { name: '适合页面' })).toBeTruthy();
  });

  it('二级项包含非默认值时，收起态显示摘要提示', () => {
    const customSettings: PrintSettings = {
      ...createDefaultGlobalSettings(autoPrinter.name),
      paperSource: 258,
      pageScaleMode: 'actual',
    };
    renderPanel(customSettings);

    const toggle = screen.getByRole('button', { name: /更多设置/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('纸盘1 · 实际大小');
    expect(toggle.textContent).not.toContain('纸盒 · 缩放');
  });
});

describe('纸张来源下拉', () => {
  it('驱动有自动项时，缺省值（null）落在菜单项上，不留幽灵选中', () => {
    renderPanel();
    expandMoreSettings();
    const trigger = screen.getByTitle('选择进纸盒');

    // 触发器文案必须就是菜单里那项的文案。
    expect(trigger.textContent).toBe('自动选择');

    fireEvent.click(trigger);
    const options = Array.from(document.querySelectorAll('[role="option"]')).map(
      (option) => option.textContent,
    );
    expect(options).toEqual(['自动选择', '纸盘1', '纸盘2']);

    const selected = document.querySelector('[role="option"][aria-selected="true"]');
    expect(selected?.textContent).toBe('自动选择');
    // 「跟随打印机默认」不再是菜单外的隐藏值。
    expect(document.body.textContent).not.toContain('跟随打印机默认');
  });
});

describe('页面缩放公共设置', () => {
  it('默认选中适合页面，点击实际大小与仅缩小会更新 pageScaleMode', () => {
    const onChange = vi.fn();
    renderPanel(createDefaultGlobalSettings(autoPrinter.name), onChange);
    expandMoreSettings();

    const fitButton = screen.getByRole('button', { name: '适合页面' });
    const actualButton = screen.getByRole('button', { name: '实际大小' });
    const shrinkButton = screen.getByRole('button', { name: '仅缩小' });

    expect(fitButton.className).toContain('active');

    fireEvent.click(actualButton);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ pageScaleMode: 'actual' }),
    );

    fireEvent.click(shrinkButton);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ pageScaleMode: 'shrink' }),
    );
  });
});

describe('打印设备刷新按钮', () => {
  it('刷新按钮位于 02 / 打印设备 标题旁，点击后触发刷新并播放单次旋转交互', () => {
    vi.useFakeTimers();
    try {
      const onRefreshPrinters = vi.fn();
      renderPanel(
        createDefaultGlobalSettings(autoPrinter.name),
        () => { },
        false,
        onRefreshPrinters,
      );

      const refreshButton = screen.getByRole('button', { name: '刷新设备' });
      expect(refreshButton.title).toBe('刷新设备');
      expect(refreshButton.closest('.section-header')?.textContent).toContain('02 / 打印设备');
      expect(refreshButton.closest('.printer-widget')).toBeNull();
      expect(refreshButton.querySelector('svg')?.classList.contains('spin-once')).toBe(false);

      fireEvent.click(refreshButton);
      expect(onRefreshPrinters).toHaveBeenCalledTimes(1);
      expect(refreshButton.querySelector('svg')?.classList.contains('spin-once')).toBe(true);

      act(() => {
        vi.advanceTimersByTime(550);
      });
      expect(refreshButton.querySelector('svg')?.classList.contains('spin-once')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('刷新加载中按钮禁用且图标持续旋转', () => {
    renderPanel(
      createDefaultGlobalSettings(autoPrinter.name),
      () => { },
      true,
      () => { },
    );

    const refreshButton = screen.getByRole('button', { name: '刷新设备' }) as HTMLButtonElement;
    expect(refreshButton.disabled).toBe(true);
    expect(refreshButton.querySelector('svg')?.classList.contains('spin')).toBe(true);
  });
});
