import { Info, Keyboard, Settings, Sparkles } from 'lucide-react';
import { AppLogo } from './AppLogo';
import type { SystemPrinter } from '../shared/contracts/printer';

export interface AppHeaderProps {
  isPrinting: boolean;
  isPaused: boolean;
  batchProgress: { completed: number; total: number } | null;
  itemCount: number;
  selectedPrinter?: SystemPrinter;
  printEnabled: boolean;
  loadingPrinters: boolean;
  onShortcutsHelp: () => void;
  onOpenProxyModal: () => void;
  onCheckUpdate: () => void;
  onOpenAbout: () => void;
}

export function AppHeader({
  isPrinting,
  isPaused,
  batchProgress,
  itemCount,
  selectedPrinter,
  printEnabled,
  loadingPrinters,
  onShortcutsHelp,
  onOpenProxyModal,
  onCheckUpdate,
  onOpenAbout,
}: AppHeaderProps) {
  const headerPulseClass = isPrinting
    ? isPaused
      ? 'is-warning'
      : 'is-printing'
    : selectedPrinter && printEnabled
      ? 'is-ready'
      : 'is-warning';

  return (
    <header className="app-header">
      <div className="brand-section">
        <div className="app-logo">
          <AppLogo size={32} />
        </div>
        <div className="brand-titles">
          <div className="brand-name">
            打印助手 <span className="version-tag">v{__APP_VERSION__}</span>
          </div>
          <div className="brand-meta">Windows 批量文件打印控制中心</div>
        </div>
      </div>

      <div className="header-quick-stats">
        <div className={`status-pulse ${headerPulseClass}`} />
        <span>
          {isPrinting && batchProgress
            ? `正在打印 ${batchProgress.completed} / ${batchProgress.total}`
            : `${itemCount} 个文件在列`}
        </span>
        <span className="header-stat-sep">|</span>
        <span>
          {selectedPrinter
            ? `${selectedPrinter.name} (${selectedPrinter.state === 'ready' ? '在线' : selectedPrinter.state === 'offline' ? '离线' : '异常'})`
            : loadingPrinters
              ? '读取设备中...'
              : '未选择打印机'}
        </span>
      </div>

      <div className="header-actions">
        <button type="button" className="btn-ghost-dark" onClick={onShortcutsHelp}>
          <Keyboard size={14} /> 操作指南
        </button>
        <button type="button" className="btn-ghost-dark" onClick={onOpenProxyModal}>
          <Settings size={14} /> 代理设置
        </button>
        <button type="button" className="btn-ghost-dark" onClick={onCheckUpdate}>
          <Sparkles size={14} /> 检查更新
        </button>
        <button type="button" className="btn-ghost-dark" onClick={onOpenAbout}>
          <Info size={14} /> 关于
        </button>
      </div>
    </header>
  );
}
