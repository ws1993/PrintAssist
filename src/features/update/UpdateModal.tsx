import { App as AntdApp, Button, Modal, Progress, Typography } from 'antd';
import {
  AlertCircle,
  ArrowDownToLine,
  Download,
  ExternalLink,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  downloadAndInstallUpdate,
  openExternalUrl,
  openReleasePage,
  subscribeUpdateDownloadProgress,
  type ProxyConfigPayload,
  type UpdateDownloadProgress,
} from '../../api/nativeBridge';
import { logError } from '../../app/logger';
import { ReleaseNotes } from './ReleaseNotes';

const { Text } = Typography;

export interface UpdateInfo {
  available: boolean;
  version?: string;
  body?: string;
  downloadUrl?: string;
  downloadSize?: number;
}

type DownloadState = 'idle' | 'downloading' | 'error';

interface UpdateModalProps {
  open: boolean;
  updateInfo: UpdateInfo | null;
  proxyConfig: ProxyConfigPayload;
  onClose: () => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UpdateModal({ open, updateInfo, proxyConfig, onClose }: UpdateModalProps) {
  const { message } = AntdApp.useApp();
  const [downloadState, setDownloadState] = useState<DownloadState>('idle');
  const [progress, setProgress] = useState<UpdateDownloadProgress>({ percent: 0, downloaded: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setDownloadState('idle');
      setProgress({ percent: 0, downloaded: 0, total: 0 });
      setErrorMessage('');
    }
  }, [open]);
  const handleOpenLink = useCallback(
    async (url: string) => {
      try {
        await openExternalUrl(url);
      } catch (error) {
        message.error(error instanceof Error ? error.message : '打开链接失败');
      }
    },
    [message],
  );
  const handleDownload = useCallback(async () => {
    if (!updateInfo?.downloadUrl) {
      setErrorMessage('未找到下载链接');
      setDownloadState('error');
      return;
    }

    setDownloadState('downloading');
    setProgress({ percent: 0, downloaded: 0, total: 0 });
    setErrorMessage('');

    const unsubscribe = subscribeUpdateDownloadProgress((p) => {
      if (mountedRef.current) {
        setProgress(p);
      }
    });

    try {
      await downloadAndInstallUpdate(updateInfo.downloadUrl, proxyConfig);
    } catch (error) {
      logError('update', '下载更新失败', error);
      if (mountedRef.current) {
        setDownloadState('error');
        setErrorMessage(error instanceof Error ? error.message : '下载更新失败');
      }
    } finally {
      unsubscribe();
    }
  }, [updateInfo, proxyConfig]);

  const handleOpenBrowser = async () => {
    await openReleasePage();
  };

  const handleClose = () => {
    if (downloadState !== 'downloading') {
      onClose();
    }
  };

  const isDownloading = downloadState === 'downloading';
  const hasError = downloadState === 'error';
  const hasDownloadUrl = Boolean(updateInfo?.downloadUrl);

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      closable={!isDownloading}
      closeIcon={<X size={16} />}
      footer={null}
      width={440}
      centered
      maskClosable={!isDownloading}
      keyboard={!isDownloading}
      className="update-modal"
      destroyOnHidden
    >
      <div className="update-modal-content">
        <div className="update-modal-header">
          <div className={`update-modal-icon ${hasError ? 'error' : ''}`}>
            {hasError ? <AlertCircle size={22} /> : <Download size={22} />}
          </div>
          <div className="update-modal-title-group">
            <Text strong className="update-modal-title">
              {hasError ? '更新失败' : '发现新版本'}
            </Text>
            {updateInfo?.version && (
              <span className="update-modal-version-badge">v{updateInfo.version}</span>
            )}
            {typeof updateInfo?.downloadSize === 'number' && updateInfo.downloadSize > 0 && (
              <span className="update-modal-size-badge">
                {formatFileSize(updateInfo.downloadSize)}
              </span>
            )}
          </div>
        </div>

        {!hasError && !isDownloading && updateInfo?.body && updateInfo.body.trim() && (
          <div className="update-modal-notes" aria-label="版本更新说明">
            <div className="update-modal-notes-title">本次更新内容</div>
            <ReleaseNotes markdown={updateInfo.body.trim()} onOpenLink={(url) => void handleOpenLink(url)} />
          </div>
        )}

        {hasError && (
          <div className="update-modal-error">
            <Text className="update-modal-error-message">{errorMessage}</Text>
            <Text className="update-modal-error-hint">
              您可以尝试从浏览器手动下载安装
            </Text>
          </div>
        )}

        {isDownloading && (
          <div className="update-modal-progress">
            <Progress
              percent={progress.percent}
              status="active"
              strokeColor="var(--primary)"
              trailColor="var(--border-light)"
              showInfo={false}
            />
            <div className="update-modal-progress-info">
              <Text className="update-modal-progress-text">
                正在下载更新...
              </Text>
              <Text className="update-modal-progress-size">
                {progress.total > 0
                  ? `${formatFileSize(progress.downloaded)} / ${formatFileSize(progress.total)}`
                  : formatFileSize(progress.downloaded)}
              </Text>
            </div>
          </div>
        )}

        <div className="update-modal-actions">
          <Button
            size="large"
            disabled={isDownloading}
            onClick={handleClose}
            className="update-modal-btn-secondary"
          >
            {hasError ? '取消' : '稍后再说'}
          </Button>
          {hasError ? (
            <Button
              type="primary"
              size="large"
              onClick={() => void handleOpenBrowser()}
              icon={<ExternalLink size={15} />}
              className="update-modal-btn-primary"
            >
              从浏览器下载
            </Button>
          ) : isDownloading ? (
            <Button
              type="primary"
              size="large"
              loading
              className="update-modal-btn-primary"
            >
              下载中...
            </Button>
          ) : hasDownloadUrl ? (
            <Button
              type="primary"
              size="large"
              onClick={() => void handleDownload()}
              icon={<ArrowDownToLine size={15} />}
              className="update-modal-btn-primary"
            >
              下载并安装
            </Button>
          ) : (
            <Button
              type="primary"
              size="large"
              onClick={() => void handleOpenBrowser()}
              icon={<ExternalLink size={15} />}
              className="update-modal-btn-primary"
            >
              前往下载
            </Button>
          )}
        </div>

        {!hasError && (
          <Text className="update-modal-hint">
            {isDownloading
              ? '下载完成后将退出应用并打开安装程序'
              : '安装前会自动退出应用，随后弹出安装向导'}
          </Text>
        )}
      </div>
    </Modal>
  );
}
