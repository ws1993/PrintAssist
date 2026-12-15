import {
  App as AntdApp,
  Button,
  ConfigProvider,
  Modal,
} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {
  FilePlus2,
  FolderPlus,
  Keyboard,
  RefreshCw,
  Settings,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import { AppLogo } from './components/AppLogo';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import {
  cancelPrintBatch,
  checkForAppUpdate,
  expandFilePaths,
  isTauriRuntime,
  listSystemPrinters,
  pausePrintBatch,
  pickFiles,
  pickFolderFiles,
  prepareDocumentPreview,
  probeDocumentInfo,
  probeFileTimes,
  resumePrintBatch,
  runPrintBatch,
  subscribeIncomingFiles,
  subscribeNativeDragDrop,
  subscribePrintBatchProgress,
} from './api/nativeBridge';

import {
  createDefaultGlobalSettings,
  effectiveSidesMode,
  evaluateSettingAvailability,
  GLOBAL_SETTINGS_STORAGE_KEY,
  mergePrintSettings,
  parseStoredGlobalSettings,
  resolveDuplexAvailability,
  resolvePageScaleAvailability,
  resolvePaperSourceAvailability,
  sanitizeSettingsForPrinter,
  supportsExcelPageOptions,
  supportsPptLayout,
  type FileSettingsOverride,
  type PptLayout,
  type PrintSettings,
} from './domain/printSettings';
import {
  labelsForPrinter,
  PAPER_SOURCE_LABELS_STORAGE_KEY,
  parsePaperSourceLabelStore,
  setPaperSourceLabel,
  type PaperSourceLabelStore,
} from './domain/paperSourceLabels';
import { createEmptyQueueState, type QueueItem } from './domain/queueTypes';
import { selectPrintableItems } from './domain/printBatch';
import { SORT_FIELD_LABELS } from './domain/queueSort';
import {
  parseStoredQueueSortRule,
  QUEUE_SORT_STORAGE_KEY,
  serializeQueueSortRule,
} from './domain/queueSortPrefs';
import {
  parsePageRangeExpression,
  resolveBatchPageRange,
  type BatchPageRangeRequest,
} from './domain/pageRange';

import { PrintQueue } from './features/queue/PrintQueue';
import { createPrintSummary, queueReducer } from './features/queue/queueReducer';
import { PrintSummary } from './features/results/PrintSummary';
import { FileSettingsDrawer } from './features/settings/FileSettingsDrawer';
import { GlobalSettingsPanel } from './features/settings/GlobalSettingsPanel';
import { QuickPreviewModal } from './features/settings/QuickPreviewModal';
import { ProxySettingsPanel } from './features/settings/ProxySettingsPanel';
import { UpdateModal, type UpdateInfo } from './features/update/UpdateModal';
import { PageRenderScheduler } from './features/settings/pageRenderScheduler';
import {
  createDefaultProxySettings,
  getProxyConfig,
  type ProxySettings,
} from './domain/proxySettings';
import type { SystemPrinter } from './shared/contracts/printer';
import type { PrintQueueItemPayload } from './shared/contracts/printJob';

/** 启动时接回上次选择的排序字段；读取失败退回默认规则。 */
function createInitialQueueState() {
  const fallback = createEmptyQueueState();
  try {
    const stored = parseStoredQueueSortRule(localStorage.getItem(QUEUE_SORT_STORAGE_KEY));
    return stored ? { ...fallback, sortRule: stored } : fallback;
  } catch {
    return fallback;
  }
}

export function App() {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#1e5eff',
          colorText: '#0f172a',
          colorBorder: '#e2e8f0',
          colorBorderSecondary: '#f1f5f9',
          colorBgContainer: '#ffffff',
          colorBgLayout: '#f4f6fa',
          borderRadius: 10,
          borderRadiusLG: 14,
          borderRadiusSM: 6,
          borderRadiusXS: 4,
          controlHeight: 34,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei UI", sans-serif',
          boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04), 0 1px 2px rgba(15, 23, 42, 0.02)',
        },
      }}
    >
      <AntdApp>
        <PrintAssistWorkbench />
      </AntdApp>
    </ConfigProvider>
  );
}

function PrintAssistWorkbench() {
  const { message, modal } = AntdApp.useApp();
  const [queueState, dispatch] = useReducer(queueReducer, undefined, createInitialQueueState);
  const [printers, setPrinters] = useState<SystemPrinter[]>([]);
  const [loadingPrinters, setLoadingPrinters] = useState(true);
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
      return parsePaperSourceLabelStore(
        localStorage.getItem(PAPER_SOURCE_LABELS_STORAGE_KEY),
      );
    } catch {
      return {};
    }
  });
  const [settingsItemId, setSettingsItemId] = useState<string | null>(null);
  const [previewItemId, setPreviewItemId] = useState<string | null>(null);
  const printStartLockRef = useRef(false);
  const probedItemIdsRef = useRef<Set<string>>(new Set());
  const probeSchedulerRef = useRef<PageRenderScheduler | null>(null);
  if (probeSchedulerRef.current === null) {
    probeSchedulerRef.current = new PageRenderScheduler(4);
  }
  const [proxyModalOpen, setProxyModalOpen] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [allowAssociationFallback, setAllowAssociationFallback] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [pendingUpdateInfo, setPendingUpdateInfo] = useState<UpdateInfo | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ completed: number; total: number } | null>(
    null,
  );
  const [batchRangeProgressText, setBatchRangeProgressText] = useState<string | null>(null);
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
      const serialized = serializeQueueSortRule(queueState.sortRule);
      if (serialized) {
        localStorage.setItem(QUEUE_SORT_STORAGE_KEY, serialized);
      }
    } catch {
      // 存储不可用时仅不持久化，不影响队列操作
    }
  }, [queueState.sortRule]);

  useEffect(() => {
    try {
      localStorage.setItem(
        PAPER_SOURCE_LABELS_STORAGE_KEY,
        JSON.stringify(paperSourceLabels),
      );
    } catch {
      // 存储不可用时仅不持久化，不影响打印流程
    }
  }, [paperSourceLabels]);

  const selectedPrinter = useMemo(
    () => printers.find((printer) => printer.name === globalSettings.printerName),
    [printers, globalSettings.printerName],
  );

  // 纸盒纸型标注按打印机隔离：用户用到哪台就标哪台，换设备不会串。
  const currentPaperSourceLabels = labelsForPrinter(
    paperSourceLabels,
    globalSettings.printerName,
  );
  const handlePaperSourceLabelChange = (code: number, label: string) => {
    setPaperSourceLabels((previous) =>
      setPaperSourceLabel(previous, globalSettings.printerName, code, label),
    );
  };
  const availability = evaluateSettingAvailability(selectedPrinter);
  // 实际会生效的设置：按当前打印机能力裁剪，仅供显示与下发使用，不回写意图。
  const effectiveGlobalSettings = useMemo(
    () => sanitizeSettingsForPrinter(globalSettings, selectedPrinter),
    [globalSettings, selectedPrinter],
  );
  const settingsItem = queueState.items.find((item) => item.id === settingsItemId) ?? null;
  // 快捷预览：文件被移除时预览自动关闭，不会停留在已失效的目标上。
  const previewItem = queueState.items.find((item) => item.id === previewItemId) ?? null;

  const refreshPrinters = useCallback(async () => {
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
    } catch (error) {
      message.error(error instanceof Error ? error.message : '读取系统打印机失败');
    } finally {
      setLoadingPrinters(false);
    }
  }, []);

  useEffect(() => {
    void refreshPrinters();
  }, [refreshPrinters]);

  const appendPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      // 先取文件时间再入队：时间排序一次到位，不会先入队再跳动。
      const times = await probeFileTimes(paths);
      dispatch({ type: 'append_files', paths, times });
      message.success(`已追加 ${paths.length} 个文件`);
    },
    [],
  );

  useEffect(() => {
    return subscribeIncomingFiles((paths) => {
      if (paths.length > 0) {
        void appendPaths(paths);
      }
    });
  }, [appendPaths]);

  useEffect(() => {
    return subscribeNativeDragDrop({
      onHoverChange: setIsDragOver,
      onDrop: (paths) => {
        void (async () => {
          try {
            const expanded = await expandFilePaths(paths);
            if (expanded.length === 0) {
              if (paths.length > 0) {
                message.warning('未找到可打印的文件');
              }
              return;
            }
            await appendPaths(expanded);
          } catch (error) {
            message.error(error instanceof Error ? error.message : '处理拖放文件失败');
          }
        })();
      },
    });
  }, [appendPaths]);

  useEffect(() => {
    const activeIds = new Set(queueState.items.map((item) => item.id));
    for (const recordedId of probedItemIdsRef.current) {
      if (!activeIds.has(recordedId)) {
        probedItemIdsRef.current.delete(recordedId);
      }
    }

    // 仅 PDF 与文本可在轻量探测阶段直接给出页数（图片入队即为 1 页，Office 需转换预览后得知）。
    // 记录已调度 ID 并走 4 并发限流，避免单个探测返回刷新 items 时触发 O(N²) 重复探测风暴。
    const unprobed = queueState.items.filter(
      (item) =>
        item.pageCount === null &&
        (item.kind === 'pdf' || item.kind === 'text') &&
        !probedItemIdsRef.current.has(item.id),
    );
    if (unprobed.length === 0) return;

    const scheduler = probeSchedulerRef.current!;
    for (const item of unprobed) {
      probedItemIdsRef.current.add(item.id);
      void scheduler.schedule(async () => {
        try {
          const { pageCount, pageRangeSupported } = await probeDocumentInfo(item.path);
          if (pageCount !== null && pageCount > 0) {
            dispatch({
              type: 'set_item_page_count',
              id: item.id,
              pageCount,
              pageRangeSupported,
            });
          }
        } catch {
          // ignore
        }
      }).promise;
    }
  }, [queueState.items]);

  // 批次进度事件：逐份更新状态，并把暂停/超时反馈到界面。
  useEffect(() => {
    const mapStatus = (status?: string | null): 'succeeded' | 'failed' | 'skipped' =>
      status === 'succeeded' ? 'succeeded' : status === 'skipped' ? 'skipped' : 'failed';

    return subscribePrintBatchProgress((progress) => {
      switch (progress.kind) {
        case 'paused':
          dispatch({ type: 'pause_print' });
          return;
        case 'resumed':
          dispatch({ type: 'resume_print' });
          return;
        case 'timed_out':
          message.warning(
            `有文件 ${progress.timeoutSecs ?? 180} 秒无响应，已自动暂停整批。该份可能仍在后台打印，重试前请先确认结果；也可继续或停止。`,
          );
          return;
        case 'started':
          if (
            typeof progress.completed === 'number' &&
            typeof progress.total === 'number' &&
            progress.total > 0
          ) {
            setBatchProgress({ completed: progress.completed, total: progress.total });
          }
          if (progress.queueItemId) {
            dispatch({ type: 'set_item_status', id: progress.queueItemId, status: 'printing' });
          }
          return;
        case 'finished':
          if (
            typeof progress.completed === 'number' &&
            typeof progress.total === 'number' &&
            progress.total > 0
          ) {
            setBatchProgress({ completed: progress.completed, total: progress.total });
          }
          if (progress.queueItemId) {
            dispatch({
              type: 'set_item_status',
              id: progress.queueItemId,
              status: mapStatus(progress.status),
              errorMessage: progress.message ?? undefined,
            });
          }
          return;
        default:
          return;
      }
    });
  }, [message]);

  const handlePausePrint = async () => {
    try {
      await pausePrintBatch();
      dispatch({ type: 'pause_print' });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '暂停打印失败');
    }
  };

  const handleResumePrint = async () => {
    try {
      await resumePrintBatch();
      dispatch({ type: 'resume_print' });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '继续打印失败');
    }
  };

  const handleCancelPrint = async () => {
    try {
      await cancelPrintBatch();
      message.info('已请求停止：不再派发后续文件，当前这份可能仍会打印完成');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '停止打印失败');
    }
  };

  const handlePickFiles = async () => {
    try {
      await appendPaths(await pickFiles());
    } catch (error) {
      message.error(error instanceof Error ? error.message : '选择文件失败');
    }
  };

  const handlePickFolder = async () => {
    try {
      await appendPaths(await pickFolderFiles());
    } catch (error) {
      message.error(error instanceof Error ? error.message : '选择文件夹失败');
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(false);
    if (isTauriRuntime()) return;
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => (file as File & { path?: string }).path)
      .filter((path): path is string => Boolean(path));
    if (paths.length === 0) {
      message.warning('浏览器预览无法获取本地路径，请在桌面应用中拖放，或使用选择按钮');
      return;
    }
    void appendPaths(paths);
  };

  const ensurePrintDestination = (): boolean => {
    if (!globalSettings.printerName) {
      message.warning('请先选择打印机');
      return false;
    }
    if (!availability.printEnabled) {
      message.error(availability.reasons.join('；') || '当前打印机不可用');
      return false;
    }
    return true;
  };

  const buildItemPayload = (
    item: QueueItem,
    override: FileSettingsOverride = item.override,
  ): PrintQueueItemPayload | null => {
    // 单文件覆盖优先，再按当前打印机能力裁剪，保证下发值一定可达成。
    const resolved = sanitizeSettingsForPrinter(
      mergePrintSettings(globalSettings, override),
      selectedPrinter,
    );
    // 只下发真实可达成的能力：打印机不支持双面，或文件类型（文本）无法强制双面时，按单面提交。
    const duplexAvailability = resolveDuplexAvailability({
      printerDuplexEnabled: availability.duplexEnabled,
      kind: item.kind,
    });
    const effectiveSides = effectiveSidesMode(resolved.sidesMode, duplexAvailability);
    // 文本/未知类型无法下发纸盒，按「不干预」提交，避免后端直接拒绝。
    const paperSourceAvailability = resolvePaperSourceAvailability({
      printer: selectedPrinter,
      kind: item.kind,
    });
    const effectivePaperSource = paperSourceAvailability.enabled ? resolved.paperSource : null;
    const pageScaleAvailability = resolvePageScaleAvailability(item.kind);
    const isExcel = supportsExcelPageOptions(item.kind);
    const effectiveExcelScaleMode = isExcel ? (override.excelScaleMode ?? 'original') : 'original';
    const effectiveExcelOrientation = isExcel
      ? (override.excelOrientation ?? 'original')
      : 'original';
    const effectivePptLayout: PptLayout = supportsPptLayout(item.kind)
      ? (override.pptLayout ?? 'slides')
      : 'slides';
    // 讲义版面每格固定按「适合页面」排布，因此页面缩放归一为 fit。
    const effectivePageScaleMode =
      pageScaleAvailability.enabled && effectivePptLayout === 'slides'
        ? resolved.pageScaleMode
        : 'fit';
    if (resolved.pageRange.mode === 'custom') {
      const parseResult = parsePageRangeExpression(
        resolved.pageRange.expression,
        item.pageCount ?? undefined,
      );
      if (!parseResult.ok) {
        message.error(`${item.fileName}：${parseResult.message}`);
        return null;
      }
    }
    return {
      queueItemId: item.id,
      path: item.path,
      fileName: item.fileName,
      allowAssociationFallback,
      settings: {
        printerName: resolved.printerName,
        colorMode: resolved.colorMode,
        sidesMode: effectiveSides,
        flipMode: resolved.flipMode,
        copies: resolved.copies,
        pageRangeMode: resolved.pageRange.mode,
        pageRangeExpression: resolved.pageRange.expression,
        paperSource: effectivePaperSource,
        pageScaleMode: effectivePageScaleMode,
        excelScaleMode: effectiveExcelScaleMode,
        excelOrientation: effectiveExcelOrientation,
        pptLayout: effectivePptLayout,
      },
    };
  };

  const buildBatchPayload = (onlyFailed = false): PrintQueueItemPayload[] | null => {
    if (!ensurePrintDestination()) return null;

    const failedResultIds = new Set(
      queueState.lastSummary?.results
        .filter((result) => result.status === 'failed')
        .map((result) => result.queueItemId) ?? [],
    );
    // 下发顺序 = 队列显示顺序（拖拽后的人工顺序），selectPrintableItems 只筛选不改顺序。
    const sourceItems = selectPrintableItems(queueState.items, { onlyFailed, failedIds: failedResultIds });
    if (sourceItems.length === 0) {
      const allSucceeded =
        queueState.items.length > 0 &&
        queueState.items.every(
          (item) => item.status === 'succeeded' || item.kind === 'unknown',
        ) &&
        queueState.items.some((item) => item.status === 'succeeded');
      if (allSucceeded) {
        message.info('当前批次文件均已打印成功，可清空后继续添加新文件');
      } else {
        message.warning('没有可打印的文件');
      }
      return null;
    }

    // 非法页码只隔离该文件本身，不牵连整批：先把非法项挑出来，
    // 合法项照常组成批次下发（对应 Issue #11-4 的「个别非法项让整批中止」）。
    const invalidPageRangeEntries: Array<{ fileName: string; message: string }> = [];
    const dispatchableItems: QueueItem[] = [];
    for (const item of sourceItems) {
      const resolvedForCheck = mergePrintSettings(globalSettings, item.override);
      if (resolvedForCheck.pageRange.mode === 'custom') {
        const parseResult = parsePageRangeExpression(
          resolvedForCheck.pageRange.expression,
          item.pageCount ?? undefined,
        );
        if (!parseResult.ok) {
          invalidPageRangeEntries.push({
            fileName: item.fileName,
            message: parseResult.message,
          });
          continue;
        }
      }
      dispatchableItems.push(item);
    }

    if (dispatchableItems.length === 0) {
      message.error(
        `以下文件页码无效，未进行打印：${invalidPageRangeEntries
          .map((entry) => `${entry.fileName}（${entry.message}）`)
          .join('；')}`,
      );
      return null;
    }

    if (invalidPageRangeEntries.length > 0) {
      message.warning(
        `已跳过 ${invalidPageRangeEntries.length} 个页码无效的文件：${invalidPageRangeEntries
          .map((entry) => `${entry.fileName}（${entry.message}）`)
          .join('；')}`,
      );
    }

    const payloads: PrintQueueItemPayload[] = [];
    for (const item of dispatchableItems) {
      const payload = buildItemPayload(item);
      // 预校验已排除页码问题，走到这里仍为空说明是其它不可下发原因，保持原有拦截。
      if (!payload) return null;
      payloads.push(payload);
    }
    return payloads;
  };

  const handleApplyBatchPageRange = async (ids: string[], request: BatchPageRangeRequest) => {
    const targetItems = queueState.items.filter((item) => ids.includes(item.id));
    const supportedItems = targetItems.filter((item) =>
      ['pdf', 'word', 'excel', 'powerpoint'].includes(item.kind),
    );
    const needsPageCount = request.mode !== 'all';
    const pageCounts = new Map<string, number>();
    const unsupportedRanges = new Set<string>();
    const skippedNames = targetItems
      .filter((item) => !['pdf', 'word', 'excel', 'powerpoint'].includes(item.kind))
      .map((item) => item.fileName);

    try {
      let currentProbeIndex = 0;
      const totalToProbe = supportedItems.filter(
        (entry) => needsPageCount && (!entry.pageCount || entry.pageCount < 1),
      ).length;
      for (const item of supportedItems) {
        if (!needsPageCount) continue;
        let pageCount = item.pageCount;
        let pageRangeSupported = item.pageRangeSupported;
        if (item.kind === 'pdf' && (pageCount === null || pageRangeSupported == null)) {
          const probe = await probeDocumentInfo(item.path);
          pageCount = probe.pageCount ?? pageCount;
          pageRangeSupported = probe.pageRangeSupported ?? pageRangeSupported;
        }
        if (item.kind === 'pdf' && pageRangeSupported === false) {
          unsupportedRanges.add(item.id);
          if (pageCount && pageCount > 0) pageCounts.set(item.id, pageCount);
          continue;
        }
        if (!pageCount || pageCount < 1) {
          currentProbeIndex += 1;
          setBatchRangeProgressText(
            totalToProbe > 1
              ? `正在分析页数 (${currentProbeIndex}/${totalToProbe})…`
              : '正在转换并分析页数…',
          );
          const excelOptions =
            item.kind === 'excel'
              ? {
                  scaleMode: item.override.excelScaleMode ?? 'original',
                  orientation: item.override.excelOrientation ?? 'original',
                }
              : undefined;
          pageCount = (await prepareDocumentPreview(item.path, excelOptions)).pageCount;
          if (pageCount > 0) {
            dispatch({
              type: 'set_item_page_count',
              id: item.id,
              pageCount,
            });
          }
        }
        pageCounts.set(item.id, pageCount);
      }
    } catch (error) {
      const skippedSuffix = skippedNames.length > 0
        ? `；以下非 PDF/Office 文件已跳过：${skippedNames.join('、')}`
        : '';
      message.error(
        `批量页码范围未应用：${error instanceof Error ? error.message : String(error)}${skippedSuffix}`,
      );
      return;
    } finally {
      setBatchRangeProgressText(null);
    }

    const resolution = resolveBatchPageRange(
      targetItems.map((item) => ({
        id: item.id,
        fileName: item.fileName,
        kind: item.kind,
        pageCount: pageCounts.get(item.id) ?? item.pageCount,
        pageRangeSupported: unsupportedRanges.has(item.id) ? false : item.pageRangeSupported,
      })),
      request,
    );
    if (!resolution.ok) {
      const filePrefix = resolution.fileName ? `${resolution.fileName}：` : '';
      const skippedSuffix = resolution.skipped.length > 0
        ? `；以下非 PDF/Office 文件已跳过：${resolution.skipped.join('、')}`
        : '';
      message.error(`批量页码范围未应用。${filePrefix}${resolution.message}${skippedSuffix}`);
      return;
    }

    dispatch({ type: 'batch_update_page_ranges', updates: resolution.updates });
    if (resolution.skipped.length > 0) {
      message.warning(
        `已更新 ${resolution.updates.length} 个 PDF/Office；跳过：${resolution.skipped.join('、')}`,
      );
    } else {
      message.success(`已更新 ${resolution.updates.length} 个 PDF/Office 的页码范围`);
    }
    if (resolution.truncated.length > 0) {
      message.info(
        `前 N 页已按实际页数截断：${resolution.truncated.map((item) => `${item.fileName}（${item.actualCount} 页）`).join('、')}`,
      );
    }
  };

  const confirmOfficePrinting = async (payloads: PrintQueueItemPayload[]): Promise<boolean> => {
    const hasOffice = payloads.some((item) =>
      /\.(doc|docx|xls|xlsx|ppt|pptx)$/i.test(item.path),
    );
    if (hasOffice && !allowAssociationFallback) {
      const confirmed = await new Promise<boolean>((resolve) => {
        modal.confirm({
          title: 'Office 文档打印说明',
          content:
            'Office 文档优先通过本机已安装的 Word / Excel / PowerPoint 处理以保证版面、双面与色彩参数精确生效；若转换不可用且未指定受限参数，才回退系统关联程序。是否继续？',
          okText: '继续打印',
          cancelText: '取消',
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
      });
      if (!confirmed) return false;
      setAllowAssociationFallback(true);
    }
    return true;
  };

  const executePayloads = async (
    payloads: PrintQueueItemPayload[],
    options: { offerQueueClear: boolean },
  ) => {
    setBatchProgress({ completed: 0, total: payloads.length });
    dispatch({
      type: 'begin_print',
      ids: payloads.map((item) => item.queueItemId),
    });
    try {
      const batchResult = await runPrintBatch({
        items: payloads.map((item) => ({ ...item, allowAssociationFallback: true })),
      });
      dispatch({ type: 'finish_print', summary: createPrintSummary(batchResult.results) });
      if (batchResult.failed > 0) {
        message.warning(`打印结束：成功 ${batchResult.succeeded}，失败 ${batchResult.failed}`);
      } else if (!options.offerQueueClear) {
        message.success(`${payloads[0]?.fileName ?? '当前文件'}：打印完成`);
      } else {
        message.success(`整批打印完成：成功 ${batchResult.succeeded} 份`);
      }
    } catch (error) {
      dispatch({
        type: 'finish_print',
        summary: createPrintSummary(
          payloads.map((item) => ({
            queueItemId: item.queueItemId,
            path: item.path,
            fileName: item.fileName,
            status: 'failed' as const,
            message: error instanceof Error ? error.message : '打印执行失败',
          })),
        ),
      });
      message.error(error instanceof Error ? error.message : '打印执行失败');
    } finally {
      setBatchProgress(null);
      printStartLockRef.current = false;
    }
  };

  const acquirePrintStartLock = (): boolean => {
    if (printStartLockRef.current || queueState.isPrinting) {
      message.warning('当前已有打印任务，请完成后再试');
      return false;
    }
    // Set synchronously before the Office confirmation await to prevent double submission.
    printStartLockRef.current = true;
    return true;
  };

  const executePrint = async (onlyFailed = false) => {
    if (!acquirePrintStartLock()) return;
    const payloads = buildBatchPayload(onlyFailed);
    if (!payloads || !(await confirmOfficePrinting(payloads))) {
      printStartLockRef.current = false;
      return;
    }
    await executePayloads(payloads, { offerQueueClear: true });
  };

  const executeSinglePrint = async (item: QueueItem, override: FileSettingsOverride) => {
    if (!acquirePrintStartLock()) return;
    if (!ensurePrintDestination()) {
      printStartLockRef.current = false;
      return;
    }
    const payload = buildItemPayload(item, override);
    if (!payload || !(await confirmOfficePrinting([payload]))) {
      printStartLockRef.current = false;
      return;
    }

    dispatch({ type: 'update_override', id: item.id, override });
    setSettingsItemId(null);
    await executePayloads([payload], { offerQueueClear: false });
  };

  const promptInstallUpdate = (updateInfo: UpdateInfo) => {
    setPendingUpdateInfo(updateInfo);
    setUpdateModalOpen(true);
  };

  const runUpdateCheck = async (options?: { silent?: boolean }) => {
    const silent = options?.silent ?? false;
    try {
      const proxyConfig = getProxyConfig(proxySettings);
      const updateInfo = await checkForAppUpdate({
        useSystemProxy: proxyConfig.useSystemProxy,
        customProxyUrl: proxyConfig.customProxyUrl,
        username: proxyConfig.username,
        password: proxyConfig.password,
      });
      if (!updateInfo.available) {
        if (!silent) message.success('当前已是最新版本');
        return;
      }
      promptInstallUpdate(updateInfo);
    } catch (error) {
      if (!silent) message.error(error instanceof Error ? error.message : '检查更新失败');
    }
  };

  const handleCheckUpdate = async () => {
    await runUpdateCheck({ silent: false });
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const startupCheckTimer = window.setTimeout(() => {
      if (!cancelled) void runUpdateCheck({ silent: true });
    }, 800);
    return () => {
      cancelled = true;
      window.clearTimeout(startupCheckTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleShortcutsHelp = () => {
    modal.info({
      title: '常用操作指南',
      content: (
        <div className="guide-modal-list">
          <p>
            • <strong>多入口追加</strong>：支持拖放文件/文件夹、页面内选择，或在 Windows 资源管理器中右键多选文件/文件夹使用“打印助手”及“发送到”追加到当前批次。
          </p>
          <p>
            • <strong>就地微调与预览</strong>：双击文件行可快速预览；点击行内「黑白/彩色」「单/双面」芯片直接切换，有覆盖时可一键点「恢复默认」回到公共设置。
          </p>
          <p>
            • <strong>先勾选再批量设置</strong>：勾选文件（支持按住 Shift 区间连选）后，顶部「批量设置」与「批量删除」点亮，可一次性套用页码范围、色彩、双面、纸盒、缩放、Excel/PPT 版面与份数。
          </p>
          <p>
            • <strong>装订顺序</strong>：默认按文件名自然排序自动归位；按住行首手柄拖拽可手动定序，手动调整后可点「恢复自动归位」回到规则顺序。
          </p>
        </div>
      ),
      okText: '知道了',
    });
  };

  const headerPulseClass = queueState.isPrinting
    ? queueState.isPaused
      ? 'is-warning'
      : 'is-printing'
    : selectedPrinter && availability.printEnabled
      ? 'is-ready'
      : 'is-warning';

  return (
    <>
      <div className="app-shell-root">
        {/* App Header (2.0 Unified Workbench) */}
        <header className="app-header">
          <div className="brand-section">
            <div className="app-logo">
              <AppLogo size={32} />
            </div>
            <div className="brand-titles">
              <div className="brand-name">
                打印助手 <span className="version-tag">v{__APP_VERSION__}</span>
              </div>
              <div className="brand-meta">Windows 批量文件打印控制中心</div>
            </div>
          </div>

          <div className="header-quick-stats">
            <div className={`status-pulse ${headerPulseClass}`} />
            <span>
              {queueState.isPrinting && batchProgress
                ? `正在打印 ${batchProgress.completed} / ${batchProgress.total}`
                : `${queueState.items.length} 个文件在列`}
            </span>
            <span className="header-stat-sep">|</span>
            <span>
              {selectedPrinter
                ? `${selectedPrinter.name} (${selectedPrinter.state === 'ready' ? '在线' : selectedPrinter.state === 'offline' ? '离线' : '异常'})`
                : loadingPrinters
                  ? '读取设备中...'
                  : '未选择打印机'}
            </span>
          </div>

          <div className="header-actions">
            <button type="button" className="btn-ghost-dark" onClick={handleShortcutsHelp}>
              <Keyboard size={14} /> 操作指南
            </button>
            <button
              type="button"
              className="btn-ghost-dark"
              onClick={() => void refreshPrinters()}
            >
              <RefreshCw size={14} /> 刷新设备
            </button>
            <button
              type="button"
              className="btn-ghost-dark"
              onClick={() => setProxyModalOpen(true)}
            >
              <Settings size={14} /> 代理设置
            </button>
            <button
              type="button"
              className="btn-ghost-dark"
              onClick={() => void handleCheckUpdate()}
            >
              <Sparkles size={14} /> 检查更新
            </button>
          </div>
        </header>

        {/* App Body Grid (100% Prototype Replicated) */}
        <div className="app-body">
          {/* Left Control Rail */}
          <aside className="control-rail">
            {/* 01 / 文件入口 */}
            <div className="rail-section">
              <div className="section-header">
                <span className="section-title">
                  <FilePlus2 size={14} /> 01 / 文件入口
                </span>
                <span className="section-badge">支持追加</span>
              </div>

              <div
                className={`drop-card ${isDragOver ? 'drag-over' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragOver(true);
                }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={handleDrop}
                onClick={() => void handlePickFiles()}
              >
                <div className="drop-icon-wrap">
                  <UploadCloud size={20} />
                </div>
                <div className="drop-main-text">拖放文件或文件夹到这里</div>
                <div className="drop-sub-text">右键“发送到”与追加模式已启用</div>
                <div className="format-chips">
                  <span className="fmt-chip fmt-pdf">PDF</span>
                  <span className="fmt-chip fmt-xls">Excel</span>
                  <span className="fmt-chip fmt-doc">Word</span>
                  <span className="fmt-chip fmt-ppt">PPT</span>
                  <span className="fmt-chip fmt-img">JPG/PNG</span>
                </div>
              </div>

              <div className="entry-btn-grid">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={queueState.isPrinting}
                  onClick={() => void handlePickFiles()}
                >
                  <FilePlus2 size={14} /> 选择文件
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={queueState.isPrinting}
                  onClick={() => void handlePickFolder()}
                >
                  <FolderPlus size={14} /> 选择文件夹
                </button>
              </div>
            </div>

            {/* 02 打印机 & 03 公共设置 */}
            <GlobalSettingsPanel
              printers={printers}
              settings={globalSettings}
              effectiveSettings={effectiveGlobalSettings}
              loadingPrinters={loadingPrinters}
              onChange={setGlobalSettings}
              paperSourceLabels={currentPaperSourceLabels}
              onPaperSourceLabelChange={handlePaperSourceLabelChange}
            />
          </aside>

          {/* Right Main Workspace */}
          <main
            className="main-workspace"
            onDragOver={(event) => {
              event.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setIsDragOver(false);
              }
            }}
            onDrop={handleDrop}
          >
            {isDragOver && (
              <div className="workspace-drop-overlay" aria-hidden="true">
                <div className="workspace-drop-card">
                  <UploadCloud size={28} />
                  <span>松开鼠标，将文件或文件夹追加到当前打印队列</span>
                </div>
              </div>
            )}

            <PrintSummary
              summary={queueState.lastSummary}
              onRetryFailed={() => {
                const failedIds = queueState.lastSummary?.results
                  .filter((result) => result.status === 'failed')
                  .map((result) => result.queueItemId) ?? [];
                dispatch({ type: 'retry_failed', ids: failedIds });
                void executePrint(true);
              }}
              onClearCompleted={() => {
                dispatch({ type: 'clear_queue' });
                message.success('已清空已完成批次');
              }}
            />

            <PrintQueue
              items={queueState.items}
              globalSettings={effectiveGlobalSettings}
              isPrinting={queueState.isPrinting}
              isPaused={queueState.isPaused}
              batchProgress={batchProgress}
              batchRangeProgressText={batchRangeProgressText}
              colorEnabled={availability.colorEnabled}
              duplexEnabled={availability.duplexEnabled}
              printer={selectedPrinter}
              paperSourceLabels={currentPaperSourceLabels}
              printDisabled={!availability.printEnabled}
              onRemove={(id) => dispatch({ type: 'remove_item', id })}
              onBatchRemove={(ids) => {
                dispatch({ type: 'batch_remove', ids });
                message.success(`已批量移除 ${ids.length} 个文件`);
              }}
              onOpenSettings={(id) => setSettingsItemId(id)}
              onPreview={(id) => setPreviewItemId(id)}
              onUpdateOverride={(id, override) =>
                dispatch({ type: 'update_override', id, override })
              }
              onApplyBatchPageRange={handleApplyBatchPageRange}
              onBatchUpdateOverride={(ids, overridePatch) => {
                dispatch({ type: 'batch_update_override', ids, overridePatch });
                message.success(`已批量更新 ${ids.length} 个文件的打印设置`);
              }}
              onClearQueue={() => dispatch({ type: 'clear_queue' })}
              onStartPrint={() => void executePrint(false)}
              onPausePrint={() => void handlePausePrint()}
              onResumePrint={() => void handleResumePrint()}
              onCancelPrint={() => void handleCancelPrint()}
              onPickFiles={() => void handlePickFiles()}
              sortRule={queueState.sortRule}
              manualOrder={queueState.manualOrder}
              onApplySort={(rule) => {
                dispatch({ type: 'apply_sort', rule });
                message.success(`已按${SORT_FIELD_LABELS[rule.field]}${rule.direction === 'asc' ? '正序' : '反序'}重排`);
              }}
              onReorder={(id, toIndex) => dispatch({ type: 'reorder_item', id, toIndex })}
            />

          </main>
        </div>
      </div>

      <FileSettingsDrawer
        open={Boolean(settingsItem)}
        item={settingsItem}
        globalSettings={effectiveGlobalSettings}
        colorEnabled={availability.colorEnabled}
        duplexEnabled={availability.duplexEnabled}
        printer={selectedPrinter}
        paperSourceLabels={currentPaperSourceLabels}
        onClose={() => setSettingsItemId(null)}
        onSave={(override, resolvedPageCount) => {
          if (!settingsItem) return;
          dispatch({ type: 'update_override', id: settingsItem.id, override });
          if (typeof resolvedPageCount === 'number' && resolvedPageCount > 0) {
            dispatch({
              type: 'set_item_page_count',
              id: settingsItem.id,
              pageCount: resolvedPageCount,
            });
          }
          message.success('已保存单文件设置');
        }}
        onPrint={(override) => {
          if (settingsItem) void executeSinglePrint(settingsItem, override);
        }}
      />

      <QuickPreviewModal
        item={previewItem}
        onClose={() => setPreviewItemId(null)}
      />
      <Modal
        title="代理设置"
        open={proxyModalOpen}
        onCancel={() => setProxyModalOpen(false)}
        footer={
          <Button type="primary" onClick={() => setProxyModalOpen(false)}>
            确定
          </Button>
        }
        width={480}
        destroyOnHidden
      >

        <ProxySettingsPanel settings={proxySettings} onChange={setProxySettings} />
      </Modal>

      <UpdateModal
        open={updateModalOpen}
        updateInfo={pendingUpdateInfo}
        proxyConfig={getProxyConfig(proxySettings)}
        onClose={() => {
          setUpdateModalOpen(false);
          setPendingUpdateInfo(null);
        }}
      />
    </>
  );
}
