// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  onChange: (next: PrintSettings) => void = () => {},
) {
  render(
    createElement(GlobalSettingsPanel, {
      printers: [autoPrinter],
      settings,
      effectiveSettings: settings,
      loadingPrinters: false,
      onChange,
      paperSourceLabels: {},
      onPaperSourceLabelChange: () => {},
    }),
  );
  return screen.getByTitle('选择进纸盒');
}

describe('纸张来源下拉', () => {
  it('驱动有自动项时，缺省值（null）落在菜单项上，不留幽灵选中', () => {
    const trigger = renderPanel();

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
