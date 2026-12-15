import { useEffect, useState } from 'react';
import {
  createDefaultGlobalSettings,
  GLOBAL_SETTINGS_STORAGE_KEY,
  parseStoredGlobalSettings,
  type PrintSettings,
} from '../domain/printSettings';
import {
  labelsForPrinter,
  PAPER_SOURCE_LABELS_STORAGE_KEY,
  parsePaperSourceLabelStore,
  setPaperSourceLabel,
  type PaperSourceLabelStore,
} from '../domain/paperSourceLabels';
import { createEmptyQueueState } from '../domain/queueTypes';
import type { QueueSortRule } from '../domain/queueSort';
import {
  parseStoredQueueSortRule,
  QUEUE_SORT_STORAGE_KEY,
  serializeQueueSortRule,
} from '../domain/queueSortPrefs';
import { createDefaultProxySettings, type ProxySettings } from '../domain/proxySettings';

/** 启动时接回上次选择的排序字段；读取失败退回默认规则。 */
export function createInitialQueueState() {
  const fallback = createEmptyQueueState();
  try {
    const stored = parseStoredQueueSortRule(localStorage.getItem(QUEUE_SORT_STORAGE_KEY));
    return stored ? { ...fallback, sortRule: stored } : fallback;
  } catch {
    return fallback;
  }
}

export function usePersistedSettings(sortRule: QueueSortRule | null) {
  // globalSettings 保存的是「用户意图」，不掺入按打印机能力的降级结果。
  // 落盘与界面显示共用这份意图；实际生效值由 effectiveGlobalSettings 派生。
  const [globalSettings, setGlobalSettings] = useState<PrintSettings>(() => {
    const fallback = createDefaultGlobalSettings();
    try {
      return parseStoredGlobalSettings(localStorage.getItem(GLOBAL_SETTINGS_STORAGE_KEY), fallback);
    } catch {
      return fallback;
    }
  });

  // 纸盒纸型标注：驱动不提供纸盒与纸型的对应关系，只能由用户按需标注。
  const [paperSourceLabels, setPaperSourceLabels] = useState<PaperSourceLabelStore>(() => {
    try {
      return parsePaperSourceLabelStore(localStorage.getItem(PAPER_SOURCE_LABELS_STORAGE_KEY));
    } catch {
      return {};
    }
  });

  const [proxySettings, setProxySettings] = useState<ProxySettings>(() => {
    try {
      const saved = localStorage.getItem('proxySettings');
      if (saved) {
        return JSON.parse(saved) as ProxySettings;
      }
    } catch {
      // ignore
    }
    return createDefaultProxySettings();
  });

  useEffect(() => {
    localStorage.setItem('proxySettings', JSON.stringify(proxySettings));
  }, [proxySettings]);

  // 只持久化用户意图，重启后即可回到用户自己的选择。
  useEffect(() => {
    try {
      localStorage.setItem(GLOBAL_SETTINGS_STORAGE_KEY, JSON.stringify(globalSettings));
    } catch {
      // 存储不可用时降级为不持久化，不阻断打印流程
    }
  }, [globalSettings]);

  // 记住用户选择的排序字段：装订习惯跨会话保留，不必每次重选。
  useEffect(() => {
    try {
      const serialized = serializeQueueSortRule(sortRule);
      if (serialized) {
        localStorage.setItem(QUEUE_SORT_STORAGE_KEY, serialized);
      }
    } catch {
      // 存储不可用时仅不持久化，不影响队列操作
    }
  }, [sortRule]);

  useEffect(() => {
    try {
      localStorage.setItem(PAPER_SOURCE_LABELS_STORAGE_KEY, JSON.stringify(paperSourceLabels));
    } catch {
      // 存储不可用时仅不持久化，不影响打印流程
    }
  }, [paperSourceLabels]);

  // 纸盒纸型标注按打印机隔离：用户用到哪台就标哪台，换设备不会串。
  const currentPaperSourceLabels = labelsForPrinter(paperSourceLabels, globalSettings.printerName);

  const handlePaperSourceLabelChange = (code: number, label: string) => {
    setPaperSourceLabels((previous) =>
      setPaperSourceLabel(previous, globalSettings.printerName, code, label),
    );
  };

  return {
    globalSettings,
    setGlobalSettings,
    currentPaperSourceLabels,
    handlePaperSourceLabelChange,
    proxySettings,
    setProxySettings,
  };
}
