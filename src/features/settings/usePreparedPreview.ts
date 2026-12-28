import { useCallback, useEffect, useRef, useState } from 'react';
import {
  pdfErrorMessage,
  pdfPasswordErrorKind,
  prepareDocumentPreview,
  toErrorMessage,
} from '../../api/nativeBridge';
import type { ExcelOrientation, ExcelScaleMode } from '../../domain/printSettings';
import { isPreviewableKind, type PreviewableKind } from '../../domain/previewSupport';
import type { QueueItem } from '../../domain/queueTypes';
import { usePdfPasswordPrompt } from './PdfPasswordPrompt';

/** 预览就绪结果：加密 PDF 额外带回解锁所用的密码，供逐页渲染复用。 */
export interface PreparedPdfPreview {
  pdfPath: string;
  pageCount: number;
  /** 打开加密 PDF 所需的密码；未加密时为 undefined。 */
  password?: string;
}

export type PreparedPreviewState =
  | { status: 'idle' }
  | { status: 'loading'; itemId: string; optionKey: string; kind: PreviewableKind }
  | ({ status: 'ready'; itemId: string; optionKey: string } & PreparedPdfPreview)
  | { status: 'error'; itemId: string; optionKey: string; message: string };

export interface PreparedPreviewSession {
  /** 最近一次准备请求的状态，可用于渲染加载/错误占位。 */
  state: PreparedPreviewState;
  /** 只保留与当前文件及当前排版选项匹配的就绪结果；切换后立即为 null。 */
  prepared: PreparedPdfPreview | null;
  /** 失败后重试同一文件。 */
  retry: () => void;
}

/**
 * 把文件准备成可逐页渲染的 PDF（PDF 直用源文件、Office 走本地转换缓存）。
 *
 * 抽屉与列表页快捷预览共用这一份逻辑：判定交给 `isPreviewableKind`，
 * 与原生 `prepare_document_preview` 的分支保持一致，避免出现
 * 「前端允许打开、后端必然报错」的入口。
 *
 * 加密 PDF 会自动弹出密码框；用户输入的密码通过 `onPasswordResolved`
 * 回写队列条目，后续逐页渲染与打印都复用同一个密码。
 */
export function usePreparedPreview(options: {
  enabled: boolean;
  item: QueueItem | null;
  excelScaleMode?: ExcelScaleMode;
  excelOrientation?: ExcelOrientation;
  onPasswordResolved?: (password: string) => void;
}): PreparedPreviewSession {
  const { enabled, item } = options;
  const requestPdfPassword = usePdfPasswordPrompt();
  const onPasswordResolvedRef = useRef(options.onPasswordResolved);
  onPasswordResolvedRef.current = options.onPasswordResolved;
  const effectiveExcelScale: ExcelScaleMode =
    item?.kind === 'excel' ? (options.excelScaleMode ?? 'original') : 'original';
  const effectiveExcelOrientation: ExcelOrientation =
    item?.kind === 'excel' ? (options.excelOrientation ?? 'original') : 'original';
  const optionKey = `${effectiveExcelScale}:${effectiveExcelOrientation}`;

  const [state, setState] = useState<PreparedPreviewState>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const generationRef = useRef(0);

  useEffect(() => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;

    if (!enabled || !item || !isPreviewableKind(item.kind)) {
      setState({ status: 'idle' });
      return;
    }

    let cancelled = false;
    const itemId = item.id;
    const fileName = item.fileName;
    const kind = item.kind;
    setState({ status: 'loading', itemId, optionKey, kind });

    const excelOptions =
      kind === 'excel'
        ? { scaleMode: effectiveExcelScale, orientation: effectiveExcelOrientation }
        : undefined;

    void (async () => {
      let password = item.pdfPassword ?? undefined;
      try {
        for (;;) {
          try {
            const result = await prepareDocumentPreview(item.path, excelOptions, password);
            if (cancelled || generation !== generationRef.current) return;
            if (!Number.isInteger(result.pageCount) || result.pageCount < 1) {
              throw new Error('预览返回的页数无效');
            }
            setState({
              status: 'ready',
              itemId,
              optionKey,
              pdfPath: result.pdfPath,
              pageCount: result.pageCount,
              password,
            });
            return;
          } catch (error) {
            const errorMessage = toErrorMessage(error);
            const passwordKind = pdfPasswordErrorKind(errorMessage);
            if (!passwordKind) throw error;
            const entered = await requestPdfPassword({
              fileName,
              kind: passwordKind,
              reason: pdfErrorMessage(errorMessage),
            });
            if (cancelled || generation !== generationRef.current) return;
            if (entered === null) {
              throw new Error('该 PDF 受打开密码保护，已取消输入密码，无法预览');
            }
            password = entered;
            onPasswordResolvedRef.current?.(entered);
          }
        }
      } catch (error) {
        if (cancelled || generation !== generationRef.current) return;
        setState({ status: 'error', itemId, optionKey, message: toErrorMessage(error) });
      }
    })();

    return () => {
      cancelled = true;
    };
    // item.path 与 kind 在 id 不变时视为同一文档；Excel 缩放/方向与重试均触发重新准备。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, item?.id, optionKey, attempt]);

  const retry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  const prepared =
    state.status === 'ready' && state.itemId === item?.id && state.optionKey === optionKey
      ? { pdfPath: state.pdfPath, pageCount: state.pageCount, password: state.password }
      : null;

  return { state, prepared, retry };
}
