import { App as AntdApp } from 'antd';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch } from 'react';
import {
  cancelPrintBatch,
  pausePrintBatch,
  pdfErrorMessage,
  resumePrintBatch,
  runPrintBatch,
  subscribePrintBatchProgress,
  toErrorMessage,
} from '../api/nativeBridge';
import { parsePageRangeExpression } from '../domain/pageRange';
import { logError, logInfo, logWarn } from './logger';
import { selectPrintableItems, selectSucceededItems } from '../domain/printBatch';
import {
  effectiveSidesMode,
  mergePrintSettings,
  resolveDuplexAvailability,
  resolvePageScaleAvailability,
  resolvePaperSourceAvailability,
  sanitizeSettingsForPrinter,
  supportsExcelPageOptions,
  supportsPptLayout,
  type FileSettingsOverride,
  type PptLayout,
  type PrintSettings,
  type SettingAvailability,
} from '../domain/printSettings';
import type { QueueItem, QueueState } from '../domain/queueTypes';
import { createPrintSummary, type QueueAction } from '../features/queue/queueReducer';
import type { SystemPrinter } from '../shared/contracts/printer';
import type { PrintQueueItemPayload } from '../shared/contracts/printJob';

type BatchSelection = 'printable' | 'failed' | 'succeeded';

const REPRINT_CONFIRM_NAME_LIMIT = 8;

export interface UsePrintExecutionOptions {
  queueState: QueueState;
  dispatch: Dispatch<QueueAction>;
  globalSettings: PrintSettings;
  selectedPrinter?: SystemPrinter;
  availability: SettingAvailability;
  onCloseSettingsDrawer: () => void;
}

export function usePrintExecution({
  queueState,
  dispatch,
  globalSettings,
  selectedPrinter,
  availability,
  onCloseSettingsDrawer,
}: UsePrintExecutionOptions) {
  const { message, modal } = AntdApp.useApp();
  const printStartLockRef = useRef(false);
  const [allowAssociationFallback, setAllowAssociationFallback] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ completed: number; total: number } | null>(
    null,
  );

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
          logWarn(
            'print',
            `单份打印超时（${progress.timeoutSecs ?? 180} 秒无响应），已暂停整批`,
            progress.queueItemId ? `queueItemId=${progress.queueItemId}` : undefined,
          );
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
  }, [dispatch, message]);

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
    // 只下发真实可达成的能力：打印机不支持双面，或文件类型无法下发双面时，按单面提交。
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
      // 加密 PDF 的打开密码随请求下发；未加密文件保持 undefined（序列化时省略）。
      password: item.pdfPassword ?? undefined,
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

  const buildBatchPayload = (
    selection: BatchSelection = 'printable',
  ): PrintQueueItemPayload[] | null => {
    if (!ensurePrintDestination()) return null;

    const results = queueState.lastSummary?.results ?? [];
    let sourceItems: QueueItem[];
    if (selection === 'failed') {
      const failedResultIds = new Set(
        results.filter((result) => result.status === 'failed').map((result) => result.queueItemId),
      );
      sourceItems = selectPrintableItems(queueState.items, {
        onlyFailed: true,
        failedIds: failedResultIds,
      });
    } else if (selection === 'succeeded') {
      const succeededResultIds = new Set(
        results
          .filter((result) => result.status === 'succeeded')
          .map((result) => result.queueItemId),
      );
      sourceItems = selectSucceededItems(queueState.items, succeededResultIds);
    } else {
      // 下发顺序 = 队列显示顺序（拖拽后的人工顺序），选择器只筛选不改顺序。
      sourceItems = selectPrintableItems(queueState.items, {
        onlyFailed: false,
        failedIds: new Set<string>(),
      });
    }
    if (sourceItems.length === 0) {
      if (selection === 'succeeded') {
        message.warning('当前批次没有可重新打印的已成功文件');
        return null;
      }
      const allSucceeded =
        queueState.items.length > 0 &&
        queueState.items.every(
          (item) => item.status === 'succeeded' || item.kind === 'unknown',
        ) &&
        queueState.items.some((item) => item.status === 'succeeded');
      if (allSucceeded) {
        const hasReprintEntry = results.some((result) => result.status === 'succeeded');
        message.info(
          hasReprintEntry
            ? '当前批次文件均已打印成功，可重新打印已成功项或清空后添加新文件'
            : '当前批次文件均已打印成功，可清空后继续添加新文件',
        );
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

  const confirmOfficePrinting = async (payloads: PrintQueueItemPayload[]): Promise<boolean> => {
    const hasOffice = payloads.some((item) => /\.(doc|docx|xls|xlsx|et|ppt|pptx)$/i.test(item.path));
    if (hasOffice && !allowAssociationFallback) {
      const confirmed = await new Promise<boolean>((resolve) => {
        modal.confirm({
          title: 'Office 文档打印说明',
          content:
            'Office 文档将通过本机已安装的 Word / Excel / PowerPoint 转为 PDF 后按所选参数打印，以保证颜色、双面、纸盒与版面精确生效；若缺少对应 Office 组件将明确报错。是否继续？',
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

  /** 二次确认：重复打印已成功项会再次出纸，先列明数量与文件名。 */
  const confirmReprintSucceeded = async (
    targets: Array<{ fileName: string }>,
  ): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const names = targets.map((target) => target.fileName);
      const listed =
        names.length > REPRINT_CONFIRM_NAME_LIMIT
          ? `${names.slice(0, REPRINT_CONFIRM_NAME_LIMIT).join('、')} 等`
          : names.join('、');
      modal.confirm({
        title: '重新打印已成功项',
        content: `将再次打印 ${names.length} 个已成功文件，可能重复消耗纸张。文件：${listed}`,
        okText: '继续打印',
        cancelText: '取消',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });

  const executePayloads = async (
    payloads: PrintQueueItemPayload[],
    options: { offerQueueClear: boolean },
  ) => {
    logInfo(
      'print',
      `开始打印：${payloads.length} 个文件，打印机：${globalSettings.printerName || '未选择'}`,
      payloads.map((item) => item.fileName).join('、'),
    );
    setBatchProgress({ completed: 0, total: payloads.length });
    dispatch({
      type: 'begin_print',
      ids: payloads.map((item) => item.queueItemId),
    });
    try {
      const batchResult = await runPrintBatch({
        items: payloads.map((item) => ({ ...item, allowAssociationFallback: true })),
      });
      // 后端密码错误带内部标记，展示给用户前去掉标记只留可读文案。
      const results = batchResult.results.map((result) =>
        result.message ? { ...result, message: pdfErrorMessage(result.message) } : result,
      );
      for (const result of results) {
        if (result.status === 'failed') {
          logError('print', `打印失败：${result.fileName}：${result.message ?? '未知原因'}`);
        }
      }
      logInfo(
        'print',
        `打印完成：成功 ${batchResult.succeeded}，失败 ${batchResult.failed}，跳过 ${batchResult.skipped}`,
      );
      dispatch({ type: 'finish_print', summary: createPrintSummary(results) });
      // 批次完成结果已由队列内联结果条（PrintSummary）统一承载，这里不再叠加重复 Toast；
      // 单文件快捷打印保留轻提示以便抽屉关闭后即时感知。
      if (!options.offerQueueClear && batchResult.failed === 0) {
        message.success(`${payloads[0]?.fileName ?? '当前文件'}：打印完成`);
      }
    } catch (error) {
      const failureMessage = pdfErrorMessage(toErrorMessage(error)) || '打印执行失败';
      dispatch({
        type: 'finish_print',
        summary: createPrintSummary(
          payloads.map((item) => ({
            queueItemId: item.queueItemId,
            path: item.path,
            fileName: item.fileName,
            status: 'failed' as const,
            message: failureMessage,
          })),
        ),
      });
      logError('print', '打印批次执行失败', error);
      message.error(failureMessage);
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
    const payloads = buildBatchPayload(onlyFailed ? 'failed' : 'printable');
    if (!payloads || !(await confirmOfficePrinting(payloads))) {
      printStartLockRef.current = false;
      return;
    }
    await executePayloads(payloads, { offerQueueClear: true });
  };

  const executeReprintSucceeded = async () => {
    if (!acquirePrintStartLock()) return;
    const payloads = buildBatchPayload('succeeded');
    if (!payloads || !(await confirmOfficePrinting(payloads))) {
      printStartLockRef.current = false;
      return;
    }
    if (!(await confirmReprintSucceeded(payloads))) {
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

    // 已成功项再次单文件打印属于重复出纸，先让用户明确确认。
    if (item.status === 'succeeded') {
      const confirmed = await confirmReprintSucceeded([item]);
      if (!confirmed) {
        printStartLockRef.current = false;
        return;
      }
    }

    dispatch({ type: 'update_override', id: item.id, override });
    onCloseSettingsDrawer();
    await executePayloads([payload], { offerQueueClear: false });
  };

  return {
    batchProgress,
    handlePausePrint,
    handleResumePrint,
    handleCancelPrint,
    executePrint,
    executeReprintSucceeded,
    executeSinglePrint,
  };
}
