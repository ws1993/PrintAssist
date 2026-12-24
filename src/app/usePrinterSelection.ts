import { App as AntdApp } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { listSystemPrinters } from '../api/nativeBridge';
import { logError } from './logger';
import {
  evaluateSettingAvailability,
  sanitizeSettingsForPrinter,
  type PrintSettings,
} from '../domain/printSettings';
import type { SystemPrinter } from '../shared/contracts/printer';

export interface RefreshPrintersOptions {
  /** 手动点击刷新时给出结果提示，并让加载旋转态至少可见一小段。 */
  notify?: boolean;
}

/** 手动刷新时旋转动画的最短可见时长，避免瞬间完成时用户看不到反馈。 */
const MANUAL_REFRESH_MIN_VISIBLE_MS = 800;

export interface UsePrinterSelectionOptions {
  globalSettings: PrintSettings;
  setGlobalSettings: Dispatch<SetStateAction<PrintSettings>>;
}

export function usePrinterSelection({
  globalSettings,
  setGlobalSettings,
}: UsePrinterSelectionOptions) {
  const { message } = AntdApp.useApp();
  const [printers, setPrinters] = useState<SystemPrinter[]>([]);
  const [loadingPrinters, setLoadingPrinters] = useState(true);

  const selectedPrinter = useMemo(
    () => printers.find((printer) => printer.name === globalSettings.printerName),
    [printers, globalSettings.printerName],
  );

  const availability = evaluateSettingAvailability(selectedPrinter);

  // 实际会生效的设置：按当前打印机能力裁剪，仅供显示与下发使用，不回写意图。
  const effectiveGlobalSettings = useMemo(
    () => sanitizeSettingsForPrinter(globalSettings, selectedPrinter),
    [globalSettings, selectedPrinter],
  );

  const refreshPrinters = useCallback(async (options: RefreshPrintersOptions = {}) => {
    const notify = options.notify === true;
    const startedAt = Date.now();
    setLoadingPrinters(true);
    try {
      const nextPrinters = await listSystemPrinters();
      setPrinters(nextPrinters);
      setGlobalSettings((currentSettings) => {
        // 持久化的打印机若已不存在（被删除或改名），才回退到系统默认打印机。
        const storedName = currentSettings.printerName;
        const storedStillExists = nextPrinters.some((printer) => printer.name === storedName);
        if (storedStillExists) return currentSettings;

        const preferredName =
          nextPrinters.find((printer) => printer.isDefault)?.name ||
          nextPrinters[0]?.name ||
          '';
        if (preferredName === storedName) return currentSettings;
        return { ...currentSettings, printerName: preferredName };
      });
      if (notify) {
        const remaining = MANUAL_REFRESH_MIN_VISIBLE_MS - (Date.now() - startedAt);
        if (remaining > 0) {
          await new Promise((resolve) => setTimeout(resolve, remaining));
        }
        message.success(`设备已刷新，共发现 ${nextPrinters.length} 台打印机`);
      }
    } catch (error) {
      logError('printer', '读取系统打印机列表失败', error);
      message.error(error instanceof Error ? error.message : '读取系统打印机失败');
    } finally {
      setLoadingPrinters(false);
    }
  }, [message, setGlobalSettings]);

  useEffect(() => {
    void refreshPrinters();
  }, [refreshPrinters]);

  return {
    printers,
    loadingPrinters,
    selectedPrinter,
    availability,
    effectiveGlobalSettings,
    refreshPrinters,
  };
}
