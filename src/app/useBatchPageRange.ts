import { App as AntdApp } from 'antd';
import { useState } from 'react';
import type { Dispatch } from 'react';
import {
  pdfErrorMessage,
  prepareDocumentPreview,
  probeDocumentInfo,
  toErrorMessage,
} from '../api/nativeBridge';
import { resolveBatchPageRange, type BatchPageRangeRequest } from '../domain/pageRange';
import type { QueueItem } from '../domain/queueTypes';
import type { QueueAction } from '../features/queue/queueReducer';

export interface UseBatchPageRangeOptions {
  items: QueueItem[];
  dispatch: Dispatch<QueueAction>;
}

export function useBatchPageRange({ items, dispatch }: UseBatchPageRangeOptions) {
  const { message } = AntdApp.useApp();
  const [batchRangeProgressText, setBatchRangeProgressText] = useState<string | null>(null);

  const handleApplyBatchPageRange = async (ids: string[], request: BatchPageRangeRequest) => {
    const targetItems = items.filter((item) => ids.includes(item.id));
    const supportedItems = targetItems.filter((item) =>
      ['pdf', 'word', 'excel', 'powerpoint', 'markdown'].includes(item.kind),
    );
    const needsPageCount = request.mode !== 'all';
    const pageCounts = new Map<string, number>();
    const unsupportedRanges = new Set<string>();
    const skippedNames = targetItems
      .filter((item) => !['pdf', 'word', 'excel', 'powerpoint', 'markdown'].includes(item.kind))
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
          const probe = await probeDocumentInfo(item.path, item.pdfPassword ?? undefined);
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
          pageCount = (
            await prepareDocumentPreview(item.path, excelOptions, item.pdfPassword ?? undefined)
          ).pageCount;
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
      const skippedSuffix =
        skippedNames.length > 0
          ? `；以下非 PDF/Office 文件已跳过：${skippedNames.join('、')}`
          : '';
      message.error(
        `批量页码范围未应用：${pdfErrorMessage(toErrorMessage(error))}${skippedSuffix}`,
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
      const skippedSuffix =
        resolution.skipped.length > 0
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
        `前 N 页已按实际页数截断：${resolution.truncated
          .map((item) => `${item.fileName}（${item.actualCount} 页）`)
          .join('、')}`,
      );
    }
  };

  return {
    batchRangeProgressText,
    handleApplyBatchPageRange,
  };
}
