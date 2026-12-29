import { App as AntdApp, Button, Modal, Popover } from 'antd';
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  HardDrive,
  Info,
  Loader2,
  MessageSquareWarning,
  Play,
  Plug,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  Square,
  Tag,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  exportLogBundle,
  getLogStatus,
  getMcpStatus,
  openExternalUrl,
  setLogRetentionDays,
  setMcpPort,
  startMcpServer,
  stopMcpServer,
  toErrorMessage,
  type LogStatus,
  type McpStatus,
} from '../../api/nativeBridge';
import { AppLogo } from '../../components/AppLogo';
import {
  ABOUT_LINKS,
  LICENSE_SUMMARY,
  buildDiagnosticsText,
  describeRuntime,
} from '../../domain/about';
import {
  DEFAULT_LOG_RETENTION_DAYS,
  LOG_MAX_TOTAL_BYTES,
  LOG_RETENTION_OPTIONS,
  describeLogRetention,
  formatLogBytes,
  normalizeLogRetentionDays,
} from '../../domain/logSettings';
import {
  MCP_DEFAULT_PORT,
  MCP_MAX_PORT,
  MCP_MIN_PORT,
  formatMcpUptime,
  formatUsagePercent,
  resolveMcpViewState,
  validateMcpPortInput,
  type McpViewState,
} from '../../domain/mcpSettings';

export type AboutSectionKey = 'about' | 'mcp' | 'logs';

export interface AboutModalProps {
  open: boolean;
  onClose: () => void;
  onCheckUpdate: () => void;
  selectedPrinterName?: string | null;
  initialSection?: AboutSectionKey;
}

const LINK_TILES = [
  {
    key: 'repository',
    label: 'GitHub 仓库',
    description: '源码与使用文档',
    url: ABOUT_LINKS.repository,
    Icon: BookOpen,
  },
  {
    key: 'issues',
    label: '问题反馈',
    description: '查看已有 Issue',
    url: ABOUT_LINKS.issues,
    Icon: MessageSquareWarning,
  },
  {
    key: 'releases',
    label: '版本发布',
    description: '历史版本安装包',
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

interface HelpPopoverProps {
  ariaLabel: string;
  title: string;
  items: string[];
  placement?: 'top' | 'topLeft' | 'topRight' | 'bottom' | 'bottomLeft' | 'bottomRight';
  children?: ReactNode;
}

function HelpPopover({
  ariaLabel,
  title,
  items,
  placement = 'bottomLeft',
  children,
}: HelpPopoverProps) {
  const content = (
    <div className="about-help-popover">
      <div className="about-help-popover-title">{title}</div>
      <ul className="about-help-popover-list">
        {items.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );

  return (
    <Popover
      content={content}
      trigger={['hover', 'focus', 'click']}
      placement={placement}
      overlayClassName="about-help-popover-overlay"
    >
      {children ?? (
        <button type="button" className="about-info-btn" aria-label={ariaLabel}>
          <Info size={14} />
        </button>
      )}
    </Popover>
  );
}

interface McpStatusDisplay {
  toneClass: string;
  dotClass: string;
  badgeLabel: string;
  metaText: string;
  actionLabel: string;
  actionKind: 'start' | 'stop' | 'retry' | 'disabled';
}

function describeMcpDisplay(
  viewState: McpViewState,
  status: McpStatus | null | undefined,
  busyAction: 'starting' | 'stopping' | 'port' | null,
): McpStatusDisplay {
  const port = status?.port ?? MCP_DEFAULT_PORT;
  switch (viewState) {
    case 'running': {
      const uptime = formatMcpUptime(status?.startedAt);
      return {
        toneClass: 'is-running',
        dotClass: 'is-running',
        badgeLabel: '运行中',
        metaText: uptime ? `监听 127.0.0.1:${port} · ${uptime}` : `监听 127.0.0.1:${port}`,
        actionLabel: '停止服务',
        actionKind: 'stop',
      };
    }
    case 'stopped':
      return {
        toneClass: 'is-stopped',
        dotClass: 'is-stopped',
        badgeLabel: '已停止',
        metaText: '服务已手动关闭，本机 AI 助手当前无法接入',
        actionLabel: '启动服务',
        actionKind: 'start',
      };
    case 'busy':
      return {
        toneClass: 'is-busy',
        dotClass: 'is-busy',
        badgeLabel: busyAction === 'stopping' ? '停止中' : '启动中',
        metaText:
          busyAction === 'stopping'
            ? `正在停止 127.0.0.1:${port}…`
            : `正在绑定 127.0.0.1:${port}…`,
        actionLabel: '处理中…',
        actionKind: 'disabled',
      };
    case 'error':
      return {
        toneClass: 'is-error',
        dotClass: 'is-error',
        badgeLabel: '启动失败',
        metaText: status?.lastError ?? `端口 ${port} 启动失败，请更换端口后重试`,
        actionLabel: '重试启动',
        actionKind: 'retry',
      };
    case 'loading':
      return {
        toneClass: 'is-stopped',
        dotClass: 'is-stopped',
        badgeLabel: '读取中',
        metaText: '正在读取本机 MCP 服务状态…',
        actionLabel: '读取中…',
        actionKind: 'disabled',
      };
    case 'unavailable':
    default:
      return {
        toneClass: 'is-stopped',
        dotClass: 'is-stopped',
        badgeLabel: '不可用',
        metaText: '当前不在桌面运行时中，无法管理本机 MCP 服务',
        actionLabel: '暂不可用',
        actionKind: 'disabled',
      };
  }
}

export function AboutModal({
  open,
  onClose,
  onCheckUpdate,
  selectedPrinterName,
  initialSection = 'about',
}: AboutModalProps) {
  const { message } = AntdApp.useApp();
  const [activeSection, setActiveSection] = useState<AboutSectionKey>(initialSection);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  const [logStatus, setLogStatus] = useState<LogStatus | null>(null);
  const [logBusy, setLogBusy] = useState(false);
  const [exportingLogs, setExportingLogs] = useState(false);

  const [mcpStatus, setMcpStatus] = useState<McpStatus | null | undefined>(undefined);
  const [mcpBusyAction, setMcpBusyAction] = useState<'starting' | 'stopping' | 'port' | null>(null);
  const [portDraft, setPortDraft] = useState(String(MCP_DEFAULT_PORT));

  useEffect(() => {
    if (!open) {
      setCopiedDiag(false);
      setCopiedEndpoint(false);
      return;
    }
    setActiveSection(initialSection);
  }, [open, initialSection]);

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

  // 每次打开弹窗都重新读取内置 MCP 服务状态（端口占用、启停状态等可能变化）。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setMcpStatus(undefined);
    void getMcpStatus()
      .then((status) => {
        if (cancelled) return;
        setMcpStatus(status);
        if (status) {
          setPortDraft(String(status.port));
        }
      })
      .catch(() => {
        if (!cancelled) setMcpStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const mcpBusy = mcpBusyAction !== null;
  const mcpViewState = resolveMcpViewState(mcpStatus, mcpBusy);
  const mcpDisplay = useMemo(
    () => describeMcpDisplay(mcpViewState, mcpStatus, mcpBusyAction),
    [mcpViewState, mcpStatus, mcpBusyAction],
  );

  const portValidation = useMemo(() => validateMcpPortInput(portDraft), [portDraft]);
  const currentPort = mcpStatus?.port ?? MCP_DEFAULT_PORT;
  const defaultPort = mcpStatus?.defaultPort ?? MCP_DEFAULT_PORT;
  const portOverriddenByEnv = Boolean(mcpStatus?.portOverriddenByEnv);
  const portDirty = portDraft.trim() !== String(currentPort);
  const canEditPort = Boolean(mcpStatus) && !portOverriddenByEnv && !mcpBusy;
  const canApplyPort = canEditPort && portDirty && portValidation.valid;

  const runtimeSummary = useMemo(() => {
    const runtime = describeRuntime(typeof navigator === 'undefined' ? '' : navigator.userAgent);
    const printer = selectedPrinterName?.trim() || '未选择打印机';
    return `${printer} · ${runtime.system}`;
  }, [selectedPrinterName]);

  const handleOpenLink = useCallback(
    async (url: string) => {
      try {
        await openExternalUrl(url);
      } catch (error) {
        message.error(toErrorMessage(error) || '打开链接失败');
      }
    },
    [message],
  );

  const handleToggleMcp = useCallback(async () => {
    if (mcpBusy || !mcpStatus) return;
    const isStopping = mcpStatus.running;
    setMcpBusyAction(isStopping ? 'stopping' : 'starting');
    try {
      const next = isStopping ? await stopMcpServer() : await startMcpServer();
      setMcpStatus(next);
      setPortDraft(String(next.port));
      if (isStopping) {
        message.success('MCP 服务已停止');
      } else if (next.running) {
        message.success(`MCP 服务已在 127.0.0.1:${next.port} 启动`);
      } else if (next.lastError) {
        message.error(next.lastError);
      }
    } catch (error) {
      message.error(toErrorMessage(error) || (isStopping ? '停止 MCP 服务失败' : '启动 MCP 服务失败'));
    } finally {
      setMcpBusyAction(null);
    }
  }, [mcpBusy, mcpStatus, message]);

  const handleApplyPort = useCallback(async () => {
    if (!canApplyPort || portValidation.port === null) return;
    setMcpBusyAction('port');
    try {
      const next = await setMcpPort(portValidation.port);
      setMcpStatus(next);
      setPortDraft(String(next.port));
      if (next.running) {
        message.success(`MCP 端口已更新为 ${next.port} 并重启服务`);
      } else if (next.lastError) {
        message.error(next.lastError);
      } else {
        message.success(`MCP 端口已保存为 ${next.port}`);
      }
    } catch (error) {
      message.error(toErrorMessage(error) || '修改 MCP 端口失败');
    } finally {
      setMcpBusyAction(null);
    }
  }, [canApplyPort, portValidation.port, message]);

  const handleCopyEndpoint = useCallback(async () => {
    const endpoint = mcpStatus?.endpoint ?? `http://127.0.0.1:${currentPort}/mcp`;
    try {
      await copyToClipboard(endpoint);
      setCopiedEndpoint(true);
      message.success(`已复制服务地址：${endpoint}`);
      window.setTimeout(() => setCopiedEndpoint(false), 1800);
    } catch {
      message.error('复制失败，请检查系统剪贴板权限后重试');
    }
  }, [currentPort, mcpStatus?.endpoint, message]);

  const handleSelectLogRetention = useCallback(
    async (days: number) => {
      if (!logStatus || logStatus.retentionDays === days || logBusy) return;
      setLogBusy(true);
      try {
        const next = await setLogRetentionDays(days);
        setLogStatus(next);
        message.success(`日志保留时长已设为 ${describeLogRetention(days)}`);
      } catch (error) {
        message.error(toErrorMessage(error) || '设置日志保留时长失败');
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
      if (!path) return;
      message.success(`日志包已导出：${path}`);
      const status = await getLogStatus().catch(() => null);
      if (status) setLogStatus(status);
    } catch (error) {
      message.error(toErrorMessage(error) || '导出日志包失败');
    } finally {
      setExportingLogs(false);
    }
  }, [exportingLogs, message]);

  const handleCopyDiagnostics = useCallback(async () => {
    const text = buildDiagnosticsText({
      appVersion: __APP_VERSION__,
      userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
      selectedPrinterName,
      mcpEndpoint: mcpStatus?.running ? mcpStatus.endpoint : undefined,
    });
    try {
      await copyToClipboard(text);
      setCopiedDiag(true);
      message.success('诊断信息已复制，可直接粘贴到 Issue');
    } catch {
      message.error('复制失败，请检查系统剪贴板权限后重试');
    }
  }, [mcpStatus?.endpoint, mcpStatus?.running, message, selectedPrinterName]);

  const logRetentionDays = normalizeLogRetentionDays(
    logStatus?.retentionDays ?? DEFAULT_LOG_RETENTION_DAYS,
  );
  const logMaxBytes = logStatus?.maxTotalBytes ?? LOG_MAX_TOTAL_BYTES;
  const logUsagePercent = formatUsagePercent(logStatus?.totalBytes ?? 0, logMaxBytes);
  const mcpEndpointText = mcpStatus?.endpoint ?? `http://127.0.0.1:${currentPort}/mcp`;

  const sectionHeader =
    activeSection === 'about'
      ? { title: '关于打印助手', help: null }
      : activeSection === 'mcp'
        ? {
            title: '自动化接口（MCP）',
            help: (
              <HelpPopover
                ariaLabel="查看 MCP 服务说明"
                title="内置 MCP 服务说明"
                items={[
                  '仅监听本机回环 127.0.0.1，不对外网或局域网暴露。',
                  '供本机 AI 助手探查打印能力、生成打印预览并在你明确确认后执行打印。',
                  '关闭主窗口后应用会隐藏到系统托盘继续运行；彻底退出请从托盘菜单选择「退出 PrintAssist」。',
                ]}
              />
            ),
          }
        : {
            title: '日志与反馈',
            help: (
              <HelpPopover
                ariaLabel="查看本地日志说明"
                title="本地日志与隐私说明"
                items={[
                  '仅记录打印失败、文档解析异常、更新检查等关键节点，方便定位问题。',
                  '日志只保存在本机、绝不上传；不包含文档正文内容，仅含文件名与错误信息。',
                  `超过保留时长或日志总量达到 ${formatLogBytes(logMaxBytes)} 时，自动清理最旧记录。`,
                ]}
              />
            ),
          };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={740}
      centered
      className="about-modal"
      destroyOnHidden
    >
      <div className="about-shell">
        <aside className="about-sidebar" aria-label="关于与系统设置导航">
          <div className="about-sidebar-top">
            <div className="about-sidebar-brand">
              <div className="about-sidebar-logo">
                <AppLogo size={34} />
              </div>
              <div className="about-sidebar-brand-text">
                <div className="about-sidebar-name">打印助手</div>
                <div className="about-sidebar-version">v{__APP_VERSION__}</div>
              </div>
            </div>

            <nav className="about-nav" role="tablist" aria-orientation="vertical">
              <button
                type="button"
                role="tab"
                aria-selected={activeSection === 'about'}
                className={`about-nav-item ${activeSection === 'about' ? 'active' : ''}`}
                onClick={() => setActiveSection('about')}
              >
                <span className="about-nav-item-label">
                  <Info size={15} />
                  <span>概览与关于</span>
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeSection === 'mcp'}
                className={`about-nav-item ${activeSection === 'mcp' ? 'active' : ''}`}
                onClick={() => setActiveSection('mcp')}
              >
                <span className="about-nav-item-label">
                  <Plug size={15} />
                  <span>MCP 服务</span>
                </span>
                <span
                  className={`about-status-dot ${mcpDisplay.dotClass}`}
                  title={`MCP 状态：${mcpDisplay.badgeLabel}`}
                  aria-label={`MCP 状态：${mcpDisplay.badgeLabel}`}
                />
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeSection === 'logs'}
                className={`about-nav-item ${activeSection === 'logs' ? 'active' : ''}`}
                onClick={() => setActiveSection('logs')}
              >
                <span className="about-nav-item-label">
                  <FileText size={15} />
                  <span>日志与反馈</span>
                </span>
              </button>
            </nav>
          </div>

          <div className="about-sidebar-footer">
            <Button block icon={<RefreshCw size={13} />} onClick={onCheckUpdate}>
              检查更新
            </Button>
          </div>
        </aside>

        <div className="about-main">
          <header className="about-main-header">
            <div className="about-main-title-group">
              <h2 className="about-main-title">{sectionHeader.title}</h2>
              {sectionHeader.help}
            </div>
            <button
              type="button"
              className="about-close-btn"
              aria-label="关闭关于窗口"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </header>

          <div className="about-main-body" role="tabpanel">
            {activeSection === 'about' && (
              <>
                <section className="about-summary-strip" aria-label="版本与运行环境">
                  <div className="about-summary-text">
                    <div className="about-summary-headline">
                      <span>Windows 批量文件打印控制中心</span>
                      <span className="about-version-badge">v{__APP_VERSION__}</span>
                    </div>
                    <div className="about-summary-sub" title={runtimeSummary}>
                      {runtimeSummary}
                    </div>
                  </div>
                  <Button
                    size="small"
                    icon={<ExternalLink size={13} />}
                    onClick={() => void handleOpenLink(ABOUT_LINKS.changelog)}
                  >
                    更新日志
                  </Button>
                </section>

                <section className="about-tile-grid" aria-label="项目与反馈链接">
                  {LINK_TILES.map(({ key, label, description, url, Icon }) => (
                    <button
                      key={key}
                      type="button"
                      className="about-link-tile"
                      onClick={() => void handleOpenLink(url)}
                    >
                      <div className="about-link-tile-top">
                        <Icon size={15} />
                        <ExternalLink size={12} className="about-link-arrow" />
                      </div>
                      <span className="about-link-label">{label}</span>
                      <span className="about-link-desc">{description}</span>
                    </button>
                  ))}
                </section>

                <section className="about-kv-card" aria-label="隐私与许可">
                  <div className="about-kv-row">
                    <div className="about-kv-label-group">
                      <div className="about-kv-label">
                        <ShieldCheck size={14} />
                        <span>本地与联网</span>
                        <HelpPopover
                          ariaLabel="查看本地与联网详情"
                          title="本地运行与联网边界"
                          placement="topLeft"
                          items={[
                            '不采集遥测与使用统计；打印队列仅驻留内存，应用退出即清空。',
                            '本地运行日志仅保存在本机，可在「日志与反馈」中调整保留时长或导出。',
                            '唯一联网行为是检查更新与下载安装包（可在顶栏「代理设置」中配置代理），不影响本地打印。',
                          ]}
                        />
                      </div>
                      <div className="about-kv-sub">零遥测、队列仅存内存；仅检查更新时联网</div>
                    </div>
                  </div>

                  <div className="about-kv-row">
                    <div className="about-kv-label-group">
                      <div className="about-kv-label">
                        <Scale size={14} />
                        <span>非商业使用许可（PolyForm 1.0.0）</span>
                        <HelpPopover
                          ariaLabel="查看许可与第三方组件详情"
                          title="许可与致谢"
                          placement="topLeft"
                          items={[
                            `${LICENSE_SUMMARY}。`,
                            '允许个人学习、研究、技术验证与非营利使用；商业使用需取得仓库所有者书面授权。',
                            '基于 React、Ant Design、lucide-react、Tauri、Rsbuild 与 Rust 生态构建。',
                          ]}
                        />
                      </div>
                      <div className="about-kv-sub">
                        个人学习与非营利可用；商业使用需书面授权
                      </div>
                    </div>
                    <div className="about-kv-control about-inline-links">
                      <button
                        type="button"
                        className="about-text-link"
                        onClick={() => void handleOpenLink(ABOUT_LINKS.license)}
                      >
                        LICENSE <ExternalLink size={12} />
                      </button>
                      <button
                        type="button"
                        className="about-text-link"
                        onClick={() => void handleOpenLink(ABOUT_LINKS.polyformLicense)}
                      >
                        PolyForm 1.0 <ExternalLink size={12} />
                      </button>
                      <button
                        type="button"
                        className="about-text-link"
                        onClick={() => void handleOpenLink(ABOUT_LINKS.thirdPartyNotices)}
                      >
                        第三方声明 <ExternalLink size={12} />
                      </button>
                    </div>
                  </div>
                </section>
              </>
            )}

            {activeSection === 'mcp' && (
              <>
                <section
                  className={`about-mcp-banner ${mcpDisplay.toneClass}`}
                  aria-label="MCP 服务运行状态"
                >
                  <div className="about-mcp-banner-left">
                    <div className="about-mcp-banner-icon">
                      {mcpViewState === 'busy' || mcpViewState === 'loading' ? (
                        <Loader2 size={16} className="spin" />
                      ) : mcpViewState === 'error' ? (
                        <AlertCircle size={16} />
                      ) : (
                        <Plug size={16} />
                      )}
                    </div>
                    <div className="about-mcp-banner-text">
                      <div className="about-mcp-banner-title">
                        <span>本机 MCP 服务</span>
                        <span className={`about-mcp-badge ${mcpDisplay.toneClass}`}>
                          {mcpViewState === 'busy' || mcpViewState === 'loading' ? (
                            <Loader2 size={12} className="spin" />
                          ) : mcpViewState === 'error' ? (
                            <AlertCircle size={12} />
                          ) : (
                            <span className={`about-status-dot ${mcpDisplay.dotClass}`} />
                          )}
                          <span>{mcpDisplay.badgeLabel}</span>
                        </span>
                      </div>
                      <div className="about-mcp-banner-meta">{mcpDisplay.metaText}</div>
                    </div>
                  </div>

                  {mcpDisplay.actionKind === 'stop' ? (
                    <Button
                      danger
                      size="small"
                      icon={<Square size={12} />}
                      onClick={() => void handleToggleMcp()}
                    >
                      {mcpDisplay.actionLabel}
                    </Button>
                  ) : (
                    <Button
                      type="primary"
                      size="small"
                      disabled={mcpDisplay.actionKind === 'disabled'}
                      icon={
                        mcpDisplay.actionKind === 'retry' ? (
                          <RotateCcw size={12} />
                        ) : mcpDisplay.actionKind === 'start' ? (
                          <Play size={12} />
                        ) : (
                          <Loader2 size={12} className="spin" />
                        )
                      }
                      onClick={() => void handleToggleMcp()}
                    >
                      {mcpDisplay.actionLabel}
                    </Button>
                  )}
                </section>

                <section className="about-kv-card" aria-label="MCP 端口与端点配置">
                  <div className="about-kv-row">
                    <div className="about-kv-label-group">
                      <div className="about-kv-label">监听端口</div>
                      <div className="about-kv-sub">
                        {portOverriddenByEnv
                          ? '已由环境变量 PRINTASSIST_MCP_PORT 接管'
                          : `范围 ${MCP_MIN_PORT}–${MCP_MAX_PORT}，默认 ${defaultPort}`}
                      </div>
                      {!portOverriddenByEnv && !portValidation.valid && portValidation.error ? (
                        <div className="about-field-error" role="alert">
                          {portValidation.error}
                        </div>
                      ) : null}
                    </div>
                    <div className="about-kv-control">
                      {canEditPort && portDraft.trim() !== String(defaultPort) ? (
                        <button
                          type="button"
                          className="about-text-link"
                          onClick={() => setPortDraft(String(defaultPort))}
                        >
                          恢复默认
                        </button>
                      ) : null}
                      <input
                        type="text"
                        inputMode="numeric"
                        aria-label="MCP 监听端口"
                        className={`about-mcp-port-input ${
                          (!portValidation.valid && !portOverriddenByEnv) || mcpViewState === 'error'
                            ? 'is-error'
                            : ''
                        }`}
                        value={portDraft}
                        disabled={!canEditPort}
                        onChange={(event) => {
                          const digits = event.target.value.replace(/[^\d]/g, '').slice(0, 5);
                          setPortDraft(digits);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && canApplyPort) {
                            void handleApplyPort();
                          }
                        }}
                      />
                      <Button
                        size="small"
                        type={canApplyPort ? 'primary' : 'default'}
                        disabled={!canApplyPort}
                        onClick={() => void handleApplyPort()}
                      >
                        {mcpStatus?.running ? '应用并重启' : '保存端口'}
                      </Button>
                    </div>
                  </div>

                  <div className="about-kv-row">
                    <div className="about-kv-label-group">
                      <div className="about-kv-label">服务地址</div>
                      <div className="about-kv-sub">Streamable HTTP（JSON-RPC 2.0）</div>
                    </div>
                    <div className="about-kv-control">
                      <span
                        className={`about-endpoint-pill ${
                          mcpViewState !== 'running' ? 'is-muted' : ''
                        }`}
                        title={mcpEndpointText}
                      >
                        {mcpEndpointText}
                      </span>
                      <Button
                        size="small"
                        aria-label="复制 MCP 服务地址"
                        icon={copiedEndpoint ? <Check size={13} /> : <Copy size={13} />}
                        onClick={() => void handleCopyEndpoint()}
                      />
                    </div>
                  </div>
                </section>

                <div className="about-fact-chips" aria-label="MCP 安全与运行特性">
                  <HelpPopover
                    ariaLabel="查看仅本机回环说明"
                    title="仅本机回环 127.0.0.1"
                    placement="topLeft"
                    items={[
                      '服务仅绑定 127.0.0.1，不对局域网或公网暴露。',
                      '本机 AI 助手可直接通过 POST /mcp 调用，健康检查地址为 GET /health。',
                    ]}
                  >
                    <button type="button" className="about-fact-chip">
                      <ShieldCheck size={13} />
                      <span>仅本机回环 127.0.0.1</span>
                    </button>
                  </HelpPopover>

                  <HelpPopover
                    ariaLabel="查看关闭窗口驻留托盘说明"
                    title="系统托盘后台常驻"
                    placement="top"
                    items={[
                      '关闭主窗口后应用会隐藏到系统托盘，保持 MCP 服务在线。',
                      '可随时在上方点击「停止服务」关闭接口，或从托盘菜单退出整个应用。',
                    ]}
                  >
                    <button type="button" className="about-fact-chip">
                      <Info size={13} />
                      <span>关闭窗口驻留托盘</span>
                    </button>
                  </HelpPopover>

                  <HelpPopover
                    ariaLabel="查看打印前二次确认说明"
                    title="预览优先与二次确认"
                    placement="topRight"
                    items={[
                      'AI 仅可先调用 prepare_print 生成打印预览（顺序、页数、参数与风险项）。',
                      '必须经你明确确认并传回确认码后，execute_print 才会真正下发打印。',
                    ]}
                  >
                    <button type="button" className="about-fact-chip">
                      <Check size={13} />
                      <span>打印前二次确认</span>
                    </button>
                  </HelpPopover>
                </div>
              </>
            )}

            {activeSection === 'logs' && (
              <>
                <section className="about-kv-card" aria-label="本地日志管理">
                  <div className="about-kv-row">
                    <div className="about-kv-label-group">
                      <div className="about-kv-label">日志保留时长</div>
                      <div className="about-kv-sub">
                        超期或总量达 {formatLogBytes(logMaxBytes)} 时自动清理最旧记录
                      </div>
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

                  <div className="about-kv-row about-kv-row-stack">
                    <div className="about-log-usage-head">
                      <span className="about-log-usage-main">
                        <HardDrive size={14} />
                        <span>
                          已占用{' '}
                          <strong className="about-mono-num">
                            {formatLogBytes(logStatus?.totalBytes ?? 0)} /{' '}
                            {formatLogBytes(logMaxBytes)}
                          </strong>{' '}
                          · {logStatus?.fileCount ?? 0} 个文件
                        </span>
                      </span>
                      <div className="about-kv-control">
                        <HelpPopover
                          ariaLabel="查看日志包内容说明"
                          title="导出日志包（.zip）"
                          placement="topRight"
                          items={[
                            '包含本机运行日志文件与版本、环境诊断信息，可直接作为附件提交到 Issue。',
                            '不含文档正文内容，仅保留文件名与错误摘要。',
                          ]}
                        />
                        <Button
                          size="small"
                          icon={<Download size={13} />}
                          loading={exportingLogs}
                          disabled={!logStatus}
                          onClick={() => void handleExportLogs()}
                        >
                          导出日志包
                        </Button>
                      </div>
                    </div>
                    <div className="about-usage-track" aria-hidden="true">
                      <div
                        className="about-usage-fill"
                        style={{ width: `${logUsagePercent}%` }}
                      />
                    </div>
                    {logStatus?.directory ? (
                      <div className="about-log-path" title={logStatus.directory}>
                        {logStatus.directory}
                      </div>
                    ) : null}
                  </div>
                </section>

                <section className="about-kv-card" aria-label="问题反馈与诊断">
                  <div className="about-kv-row">
                    <div className="about-kv-label-group">
                      <div className="about-kv-label">问题反馈与诊断</div>
                      <div className="about-kv-sub">
                        一键附带应用版本、系统环境、当前打印机与 MCP 端点
                      </div>
                    </div>
                    <div className="about-kv-control">
                      <Button
                        size="small"
                        icon={copiedDiag ? <Check size={13} /> : <Copy size={13} />}
                        onClick={() => void handleCopyDiagnostics()}
                      >
                        {copiedDiag ? '已复制诊断信息' : '复制诊断信息'}
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        icon={<MessageSquareWarning size={13} />}
                        onClick={() => void handleOpenLink(ABOUT_LINKS.newIssue)}
                      >
                        新建 Issue
                      </Button>
                    </div>
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
