import { App as AntdApp } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, DragEvent } from 'react';
import {
  expandFilePaths,
  isTauriRuntime,
  pdfErrorMessage,
  pdfPasswordErrorKind,
  pickFiles,
  pickFolderFiles,
  probeDocumentInfo,
  probeFileTimes,
  subscribeIncomingFiles,
  subscribeNativeDragDrop,
  toErrorMessage,
} from '../api/nativeBridge';
import type { QueueItem } from '../domain/queueTypes';
import type { QueueAction } from '../features/queue/queueReducer';
import { usePdfPasswordPrompt } from '../features/settings/PdfPasswordPrompt';
import { PageRenderScheduler } from '../features/settings/pageRenderScheduler';
import { logError, logInfo, logWarn } from './logger';

export interface UseQueueIngestOptions {
  items: QueueItem[];
  dispatch: Dispatch<QueueAction>;
}

export function useQueueIngest({ items, dispatch }: UseQueueIngestOptions) {
  const { message } = AntdApp.useApp();
  const requestPdfPassword = usePdfPasswordPrompt();
  const [isDragOver, setIsDragOver] = useState(false);
  const probedItemIdsRef = useRef<Set<string>>(new Set());
  const probeSchedulerRef = useRef<PageRenderScheduler | null>(null);
  if (probeSchedulerRef.current === null) {
    probeSchedulerRef.current = new PageRenderScheduler(4);
  }

  const appendPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      // 先取文件时间再入队：时间排序一次到位，不会先入队再跳动。
      const times = await probeFileTimes(paths);
      dispatch({ type: 'append_files', paths, times });
      logInfo('queue', `添加 ${paths.length} 个文件到队列`);
      message.success(`已追加 ${paths.length} 个文件`);
    },
    [dispatch, message],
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
            logError('queue', '处理拖放文件失败', error);
            message.error(error instanceof Error ? error.message : '处理拖放文件失败');
          }
        })();
      },
    });
  }, [appendPaths, message]);

  useEffect(() => {
    const activeIds = new Set(items.map((item) => item.id));
    for (const recordedId of probedItemIdsRef.current) {
      if (!activeIds.has(recordedId)) {
        probedItemIdsRef.current.delete(recordedId);
      }
    }

    // PDF 与纯文本可在轻量探测阶段直接给出页数（图片入队即为 1 页）。
    // Markdown 与 Office 一样必须先把文档排成分页 PDF，页数才真实，因此不在这一层探测。
    // 记录已调度 ID 并走 4 并发限流，避免单个探测返回刷新 items 时触发 O(N²) 重复探测风暴。
    const unprobed = items.filter(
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
          let password = item.pdfPassword ?? undefined;
          // 加密 PDF 会返回「需要密码 / 密码错误」，弹框收集密码后重试直到成功或用户取消。
          for (;;) {
            try {
              const { pageCount, pageRangeSupported } = await probeDocumentInfo(
                item.path,
                password,
              );
              if (pageCount !== null && pageCount > 0) {
                if (password) {
                  dispatch({ type: 'set_item_pdf_password', id: item.id, password });
                }
                dispatch({
                  type: 'set_item_page_count',
                  id: item.id,
                  pageCount,
                  pageRangeSupported,
                });
              }
              return;
            } catch (error) {
              const errorMessage = toErrorMessage(error);
              const kind = pdfPasswordErrorKind(errorMessage);
              if (!kind) throw error;
              const entered = await requestPdfPassword({
                fileName: item.fileName,
                kind,
                reason: pdfErrorMessage(errorMessage),
              });
              if (entered === null) {
                logInfo('probe', `已取消输入 PDF 打开密码：${item.fileName}`);
                return;
              }
              password = entered;
            }
          }
        } catch (error) {
          logWarn('probe', `文档信息探测失败：${item.fileName}`, error);
        }
      }).promise;
    }
  }, [dispatch, items, requestPdfPassword]);

  const handlePickFiles = async () => {
    try {
      await appendPaths(await pickFiles());
    } catch (error) {
      logError('queue', '选择文件失败', error);
      message.error(error instanceof Error ? error.message : '选择文件失败');
    }
  };

  const handlePickFolder = async () => {
    try {
      await appendPaths(await pickFolderFiles());
    } catch (error) {
      logError('queue', '选择文件夹失败', error);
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

  return {
    isDragOver,
    setIsDragOver,
    handlePickFiles,
    handlePickFolder,
    handleDrop,
  };
}
