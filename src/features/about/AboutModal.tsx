import { App as AntdApp, Button, Modal } from 'antd';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  HardDrive,
  Lock,
  MessageSquareWarning,
  Package,
  RefreshCw,
  Scale,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  exportLogBundle,
  getLogStatus,
  openExternalUrl,
  setLogRetentionDays,
  type LogStatus,
} from '../../api/nativeBridge';
import { AppLogo } from '../../components/AppLogo';
import { ABOUT_LINKS, LICENSE_SUMMARY, buildDiagnosticsText } from '../../domain/about';
import {
  DEFAULT_LOG_RETENTION_DAYS,
  LOG_MAX_TOTAL_BYTES,
  LOG_RETENTION_OPTIONS,
  describeLogRetention,
  formatLogBytes,
  normalizeLogRetentionDays,
} from '../../domain/logSettings';

export interface AboutModalProps {
  open: boolean;
  onClose: () => void;
  onCheckUpdate: () => void;
  selectedPrinterName?: string | null;
}

const LINK_ROWS = [
  {
    key: 'repository',
    label: 'GitHub 仓库',
    description: '源码、说明文档与完整提交记录',
    url: ABOUT_LINKS.repository,
    Icon: BookOpen,
  },
  {
    key: 'issues',
    label: '问题反馈',
    description: '查看已有 Issue，确认是否有人遇到同样的问题',
    url: ABOUT_LINKS.issues,
    Icon: MessageSquareWarning,
  },
  {
    key: 'releases',
    label: '版本发布',
    description: '历史版本说明与安装包下载',
    url: ABOUT_LINKS.releases,
    Icon: Tag,
  },
] as const;

/** 优先用 Clipboard API，失败时退回临时文本框（Tauri 自定义协议下仍可用）。 */
async function copyToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const helper = document.createElement('textarea');
  helper.value = text;
  helper.setAttribute('readonly', 'true');
  helper.className = 'about-clipboard-helper';
  document.body.appendChild(helper);
  helper.select();
  const succeeded = document.execCommand('copy');
  document.body.removeChild(helper);
  if (!succeeded) {
    throw new Error('复制失败');
  }
}

export function AboutModal({
  open,
  onClose,
  onCheckUpdate,
  selectedPrinterName,
}: AboutModalProps) {
  const { message } = AntdApp.useApp();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);

  const [logStatus, setLogStatus] = useState<LogStatus | null>(null);
  const [logBusy, setLogBusy] = useState(false);
  const [exportingLogs, setExportingLogs] = useState(false);

  // 每次打开弹窗都重新读取日志状态（占用与文件数可能随清理或写入变化）。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getLogStatus()
      .then((status) => {
        if (!cancelled) setLogStatus(status);
      })
      .catch(() => {
        if (!cancelled) setLogStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleSelectLogRetention = useCallback(
    async (days: number) => {
      if (!logStatus || logStatus.retentionDays === days || logBusy) return;
      setLogBusy(true);
      try {
        const next = await setLogRetentionDays(days);
        setLogStatus(next);
        message.success(`日志保留时长已设为 ${describeLogRetention(days)}`);
      } catch (error) {
        message.error(error instanceof Error ? error.message : '设置日志保留时长失败');
      } finally {
        setLogBusy(false);
      }
    },
    [logStatus, logBusy, message],
  );

  const handleExportLogs = useCallback(async () => {
    if (exportingLogs) return;
    setExportingLogs(true);
    try {
      const path = await exportLogBundle();
      if (!path) return; // 用户在保存对话框取消
      message.success(`日志包已导出：${path}`);
      const status = await getLogStatus().catch(() => null);
      if (status) setLogStatus(status);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '导出日志包失败');
    } finally {
      setExportingLogs(false);
    }
  }, [exportingLogs, message]);

  const logRetentionDays = normalizeLogRetentionDays(
    logStatus?.retentionDays ?? DEFAULT_LOG_RETENTION_DAYS,
  );
  const logMaxBytes = logStatus?.maxTotalBytes ?? LOG_MAX_TOTAL_BYTES;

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

  const handleCopyDiagnostics = useCallback(async () => {
    const text = buildDiagnosticsText({
      appVersion: __APP_VERSION__,
      userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
      selectedPrinterName,
    });
    try {
      await copyToClipboard(text);
      setCopied(true);
      message.success('诊断信息已复制，可直接粘贴到 Issue');
    } catch {
      message.error('复制失败，请检查系统剪贴板权限后重试');
    }
  }, [message, selectedPrinterName]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable
      width={600}
      centered
      closeIcon={<X size={16} />}
      className="about-modal"
      destroyOnHidden
    >
      <div className="about-modal-content">
        <div className="about-hero">
          <div className="about-hero-logo">
            <AppLogo size={46} />
          </div>
          <div className="about-hero-titles">
            <div className="about-hero-name">
              打印助手 <span className="about-version-badge">v{__APP_VERSION__}</span>
            </div>
            <div className="about-hero-meta">Windows 批量文件打印控制中心</div>
          </div>
          <div className="about-hero-actions">
            <Button size="small" icon={<RefreshCw size={13} />} onClick={onCheckUpdate}>
              检查更新
            </Button>
            <Button
              size="small"
              icon={<ExternalLink size={13} />}
              onClick={() => void handleOpenLink(ABOUT_LINKS.changelog)}
            >
              更新日志
            </Button>
          </div>
        </div>
        <div className="about-modal-body">

        <section className="about-section" aria-label="项目与反馈">
          <div className="about-section-title">项目与反馈</div>
          <div className="about-link-list">
            {LINK_ROWS.map(({ key, label, description, url, Icon }) => (
              <button
                key={key}
                type="button"
                className="about-link-row"
                onClick={() => void handleOpenLink(url)}
              >
                <span className="about-link-icon">
                  <Icon size={16} />
                </span>
                <span className="about-link-text">
                  <span className="about-link-label">{label}</span>
                  <span className="about-link-desc">{description}</span>
                </span>
                <ExternalLink size={14} className="about-link-arrow" />
              </button>
            ))}
          </div>
          <div className="about-feedback-actions">
            <Button
              type="primary"
              icon={<MessageSquareWarning size={14} />}
              onClick={() => void handleOpenLink(ABOUT_LINKS.newIssue)}
            >
              新建 Issue
            </Button>
            <Button
              icon={copied ? <Check size={14} /> : <Copy size={14} />}
              onClick={() => void handleCopyDiagnostics()}
            >
              {copied ? '已复制诊断信息' : '复制诊断信息'}
            </Button>
          </div>
        </section>

        <section className="about-section" aria-label="日志与反馈">
          <div className="about-section-title">日志与反馈</div>
          <p className="about-log-desc">
            本地日志记录打印失败、文档解析异常、更新检查等关键节点，方便在无法提供测试文件时定位问题。日志只保存在本机、不会上传；不包含文档内容，但会记录文件名与错误信息。
          </p>
          <div className="about-log-field">
            <div className="about-log-field-head">
              <span className="about-log-label">保留时长</span>
              <span className="about-log-hint">
                超过保留时长或日志总量达到 {formatLogBytes(logMaxBytes)} 时，自动清理最旧的记录
              </span>
            </div>
            <div
              className="setting-segmented four-cols about-log-segmented"
              role="group"
              aria-label="日志保留时长"
            >
              {(logStatus?.retentionOptions ?? [...LOG_RETENTION_OPTIONS]).map((days) => (
                <button
                  key={days}
                  type="button"
                  className={`seg-btn ${logRetentionDays === days ? 'active' : ''}`}
                  disabled={!logStatus || logBusy}
                  aria-pressed={logRetentionDays === days}
                  onClick={() => void handleSelectLogRetention(days)}
                >
                  {describeLogRetention(days)}
                </button>
              ))}
            </div>
          </div>
          <div className="about-log-usage">
            <span className="about-log-usage-main">
              <HardDrive size={13} />
              已占用 {formatLogBytes(logStatus?.totalBytes ?? 0)} / {formatLogBytes(logMaxBytes)} ·{' '}
              {logStatus?.fileCount ?? 0} 个文件
            </span>
            {logStatus?.directory ? (
              <span className="about-log-path" title={logStatus.directory}>
                {logStatus.directory}
              </span>
            ) : null}
          </div>
          <div className="about-feedback-actions">
            <Button
              icon={<Download size={14} />}
              loading={exportingLogs}
              disabled={!logStatus}
              onClick={() => void handleExportLogs()}
            >
              导出日志包
            </Button>
            <span className="about-log-export-hint">
              导出为 zip：日志文件 + 版本与环境诊断信息，可直接作为附件提交到 Issue
            </span>
          </div>
        </section>

        <section className="about-section" aria-label="本地与联网">
          <div className="about-section-title">本地与联网</div>
          <ul className="about-fact-list">
            <li>
              <Lock size={14} />
              <span>不采集遥测与使用统计；打印队列只驻留内存，应用退出即清空。本地运行日志仅保存在本机，可在上方「日志与反馈」中查看占用、调整保留时长或导出。</span>
            </li>
            <li>
              <ShieldCheck size={14} />
              <span>
                唯一联网行为是检查更新与下载安装包（可在顶栏「代理设置」中配置代理），不影响本地打印。
              </span>
            </li>
          </ul>
        </section>

        <section className="about-section" aria-label="许可与版权">
          <div className="about-section-title">许可与版权</div>
          <div className="about-license">
            <div className="about-license-name">
              <Scale size={14} /> {LICENSE_SUMMARY}
            </div>
            <p className="about-license-desc">
              允许个人学习、研究、技术验证与非营利使用；商业使用需取得仓库所有者书面授权。版权归仓库所有者所有。
            </p>
            <div className="about-inline-links">
              <button
                type="button"
                className="about-text-link"
                onClick={() => void handleOpenLink(ABOUT_LINKS.license)}
              >
                LICENSE 全文 <ExternalLink size={12} />
              </button>
              <button
                type="button"
                className="about-text-link"
                onClick={() => void handleOpenLink(ABOUT_LINKS.polyformLicense)}
              >
                PolyForm Noncommercial 1.0.0 <ExternalLink size={12} />
              </button>
            </div>
          </div>
        </section>

        <section className="about-section" aria-label="第三方组件与致谢">
          <div className="about-section-title">第三方组件与致谢</div>
          <p className="about-third-party">
            基于 React、Ant Design、lucide-react、Tauri、Rsbuild 与 Rust 生态构建，完整清单见仓库中的第三方组件声明。
          </p>
          <div className="about-inline-links">
            <button
              type="button"
              className="about-text-link"
              onClick={() => void handleOpenLink(ABOUT_LINKS.thirdPartyNotices)}
            >
              <Package size={12} /> 第三方组件声明 <ExternalLink size={12} />
            </button>
          </div>
        </section>
        </div>
      </div>
    </Modal>
  );
}
