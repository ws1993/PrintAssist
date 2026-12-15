import { FilePlus2, FolderPlus, UploadCloud } from 'lucide-react';
import type { DragEvent } from 'react';
import type { PaperSourceLabelMap } from '../domain/paperSourceLabels';
import type { PrintSettings } from '../domain/printSettings';
import { GlobalSettingsPanel } from '../features/settings/GlobalSettingsPanel';
import type { SystemPrinter } from '../shared/contracts/printer';

export interface ControlRailProps {
  isDragOver: boolean;
  isPrinting: boolean;
  printers: SystemPrinter[];
  globalSettings: PrintSettings;
  effectiveGlobalSettings: PrintSettings;
  loadingPrinters: boolean;
  onRefreshPrinters: () => void;
  paperSourceLabels: PaperSourceLabelMap;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
  onPickFiles: () => void;
  onPickFolder: () => void;
  onGlobalSettingsChange: (next: PrintSettings) => void;
  onPaperSourceLabelChange: (code: number, label: string) => void;
}

export function ControlRail({
  isDragOver,
  isPrinting,
  printers,
  globalSettings,
  effectiveGlobalSettings,
  loadingPrinters,
  onRefreshPrinters,
  paperSourceLabels,
  onDragOver,
  onDragLeave,
  onDrop,
  onPickFiles,
  onPickFolder,
  onGlobalSettingsChange,
  onPaperSourceLabelChange,
}: ControlRailProps) {
  return (
    <aside className="control-rail">
      {/* 01 / 文件入口 */}
      <div className="rail-section">
        <div className="section-header">
          <span className="section-title">
            <FilePlus2 size={14} /> 01 / 文件入口
          </span>
          <span className="section-badge">支持追加</span>
        </div>

        <div
          className={`drop-card ${isDragOver ? 'drag-over' : ''}`}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          onClick={onPickFiles}
        >
          <div className="drop-icon-wrap">
            <UploadCloud size={20} />
          </div>
          <div className="drop-main-text">拖放文件或文件夹到这里</div>
          <div className="drop-sub-text">右键“发送到”与追加模式已启用</div>
          <div className="format-chips">
            <span className="fmt-chip fmt-pdf">PDF</span>
            <span className="fmt-chip fmt-xls">Excel</span>
            <span className="fmt-chip fmt-doc">Word</span>
            <span className="fmt-chip fmt-ppt">PPT</span>
            <span className="fmt-chip fmt-img">JPG/PNG</span>
          </div>
        </div>

        <div className="entry-btn-grid">
          <button
            type="button"
            className="btn-secondary"
            disabled={isPrinting}
            onClick={onPickFiles}
          >
            <FilePlus2 size={14} /> 选择文件
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={isPrinting}
            onClick={onPickFolder}
          >
            <FolderPlus size={14} /> 选择文件夹
          </button>
        </div>
      </div>

      {/* 02 打印机 & 03 公共设置 */}
      <GlobalSettingsPanel
        printers={printers}
        settings={globalSettings}
        effectiveSettings={effectiveGlobalSettings}
        loadingPrinters={loadingPrinters}
        onRefreshPrinters={onRefreshPrinters}
        onChange={onGlobalSettingsChange}
        paperSourceLabels={paperSourceLabels}
        onPaperSourceLabelChange={onPaperSourceLabelChange}
      />
    </aside>
  );
}
