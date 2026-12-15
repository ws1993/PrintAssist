import { App as AntdApp, Button, Modal } from 'antd';
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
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
import { openExternalUrl } from '../../api/nativeBridge';
import { AppLogo } from '../../components/AppLogo';
import { ABOUT_LINKS, LICENSE_SUMMARY, buildDiagnosticsText } from '../../domain/about';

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

        <section className="about-section" aria-label="本地与联网">
          <div className="about-section-title">本地与联网</div>
          <ul className="about-fact-list">
            <li>
              <Lock size={14} />
              <span>不采集遥测与使用统计；打印队列只驻留内存，应用退出即清空。</span>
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
