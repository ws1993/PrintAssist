import { Button, Modal, Spin, Typography } from 'antd';
import { ImageOff, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { previewUnsupportedReason } from '../../domain/previewSupport';
import type { QueueItem } from '../../domain/queueTypes';
import { PagePreviewModal } from './PagePreviewModal';
import { usePreparedPreview } from './usePreparedPreview';

export interface QuickPreviewModalProps {
  /** 要预览的文件；null 表示入口关闭。只看不选，不修改任何打印设置。 */
  item: QueueItem | null;
  onClose: () => void;
  /** 用户在预览前输入了 PDF 打开密码：回写队列条目，供逐页渲染与打印复用。 */
  onPasswordResolved?: (password: string) => void;
}

function itemKindLabel(item: QueueItem): string {
  return item.kind.toUpperCase();
}

/**
 * 列表页/工具栏的一键预览入口。
 *
 * 只做「查看」：不勾选页面、不改覆盖参数，避免用户在只想看一眼时被迫
 * 走完 单文件设置抽屉 → 等待转换 → 点缩略图 这条深路径。
 */
export function QuickPreviewModal({
  item,
  onClose,
  onPasswordResolved,
}: QuickPreviewModalProps) {
  const open = item !== null;
  const excelScaleMode = item?.kind === 'excel' ? item.override.excelScaleMode : undefined;
  const excelOrientation = item?.kind === 'excel' ? item.override.excelOrientation : undefined;
  const { state, prepared, retry } = usePreparedPreview({
    enabled: open,
    item,
    excelScaleMode,
    excelOrientation,
    onPasswordResolved,
  });
  const [pageNumber, setPageNumber] = useState(1);

  // 换文件、重开或 Excel 排版变化都回到第 1 页。
  useEffect(() => {
    setPageNumber(1);
  }, [item?.id, excelScaleMode, excelOrientation]);

  if (!item) return null;

  if (prepared) {
    return (
      <PagePreviewModal
        pdfPath={prepared.pdfPath}
        password={prepared.password}
        pageCount={prepared.pageCount}
        pageNumber={pageNumber}
        title={`预览 · ${item.fileName}`}
        onClose={onClose}
        onPageChange={setPageNumber}
      />
    );
  }

  const unsupportedReason = previewUnsupportedReason(item.kind);

  return (
    <Modal
      className="quick-preview-modal"
      title={`预览 · ${item.fileName}`}
      open
      onCancel={onClose}
      width={640}
      destroyOnHidden
      footer={
        <div className="quick-preview-footer">
          <Typography.Text type="secondary" className="quick-preview-footer-hint">
            {itemKindLabel(item)} · {item.path}
          </Typography.Text>
          <Button onClick={onClose}>关闭</Button>
        </div>
      }
    >
      {unsupportedReason ? (
        <div className="quick-preview-placeholder quick-preview-unsupported">
          <ImageOff size={34} />
          <Typography.Text strong>当前格式不支持页面预览</Typography.Text>
          <Typography.Text type="secondary" className="quick-preview-detail">
            {unsupportedReason}
          </Typography.Text>
        </div>
      ) : state.status === 'error' ? (
        <div className="quick-preview-placeholder quick-preview-error">
          <ImageOff size={34} />
          <Typography.Text type="danger">预览准备失败</Typography.Text>
          <Typography.Text type="secondary" className="quick-preview-detail">
            {state.message}
          </Typography.Text>
          <Button icon={<RotateCw size={14} />} onClick={retry}>
            重试
          </Button>
        </div>
      ) : (
        <div className="quick-preview-placeholder" aria-live="polite">
          <Spin />
          <Typography.Text type="secondary">
            {item.kind === 'pdf'
              ? '正在准备页面预览'
              : item.kind === 'markdown'
                ? '正在排版 Markdown 并生成分页 PDF'
                : '正在转换预览 PDF'}
          </Typography.Text>
        </div>
      )}
    </Modal>
  );
}