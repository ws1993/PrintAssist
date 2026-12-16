import type { SupportedDocumentKind } from './queueTypes';

/**
 * 能逐页预览的文件类型。
 *
 * 预览链路是「先把文档准备成 PDF，再由 WinRT `PdfDocument` 按页渲染成 PNG」，
 * 因此只有原本就是 PDF 的文档，以及能被 Office COM 转成 PDF 的文档能预览。
 * 判定必须与原生侧 `src-tauri/src/documents/preview.rs`
 * （`prepare_document_preview_blocking` 的分支）保持一致：前端不允许比后端乐观，
 * 否则会把用户送进一个必然报错的弹窗。
 */
export type PreviewableKind = 'pdf' | 'word' | 'excel' | 'powerpoint' | 'markdown';

const PREVIEWABLE_KINDS: readonly SupportedDocumentKind[] = [
  'pdf',
  'word',
  'excel',
  'powerpoint',
  'markdown',
];

export function isPreviewableKind(
  kind: SupportedDocumentKind | undefined,
): kind is PreviewableKind {
  return kind !== undefined && PREVIEWABLE_KINDS.includes(kind);
}

/**
 * 不可预览时的用户可读原因；可预览返回 null。
 * 文案里点明「为什么不能」而不是笼统的「不支持」，避免用户反复点按钮。
 */
export function previewUnsupportedReason(
  kind: SupportedDocumentKind | undefined,
): string | null {
  if (isPreviewableKind(kind)) return null;

  switch (kind) {
    case 'image':
      return '图片暂不支持页面预览：预览渲染通道只接收 PDF，图片打印走原生 GDI 位图路径，不产出可预览的分页结果。';
    case 'text':
      return '文本暂不支持页面预览：文本交给系统关联程序排版打印，客户端无法预知真实分页，预览会与实际打印不一致。';
    default:
      return '该文件类型无法识别，暂不支持页面预览。';
  }
}
