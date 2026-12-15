import { Tag, Typography } from 'antd';
import { FileSpreadsheet } from 'lucide-react';
import type { ExcelOrientation, ExcelScaleMode } from '../../domain/printSettings';

export interface ExcelLayoutSectionProps {
  excelScaleMode: ExcelScaleMode;
  excelOrientation: ExcelOrientation;
  onScaleModeChange: (mode: ExcelScaleMode) => void;
  onOrientationChange: (orientation: ExcelOrientation) => void;
}

export function ExcelLayoutSection({
  excelScaleMode,
  excelOrientation,
  onScaleModeChange,
  onOrientationChange,
}: ExcelLayoutSectionProps) {
  return (
    <div className="drawer-section-box">
      <div className="drawer-field-head">
        <div className="field-title-group">
          <FileSpreadsheet size={15} />
          <Typography.Text strong>Excel 页面排版</Typography.Text>
        </div>
        <Tag color="green" style={{ marginInlineEnd: 0 }}>
          仅影响打印与预览，不改原文件
        </Tag>
      </div>

      <div className="drawer-sub-row">
        <span className="drawer-sub-label">表格缩放</span>
        <div className="setting-segmented four-cols drawer-segmented">
          {(
            [
              { label: '保持原样', value: 'original' },
              { label: '所有列一页', value: 'fitAllColumns' },
              { label: '整表一页', value: 'fitSheet' },
              { label: '所有行一页', value: 'fitAllRows' },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              className={`seg-btn ${excelScaleMode === option.value ? 'active' : ''}`}
              onClick={() => onScaleModeChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="drawer-sub-row">
        <span className="drawer-sub-label">纸张方向</span>
        <div className="setting-segmented three-cols drawer-segmented">
          {(
            [
              { label: '保持原样', value: 'original' },
              { label: '横向', value: 'landscape' },
              { label: '纵向', value: 'portrait' },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              className={`seg-btn ${excelOrientation === option.value ? 'active' : ''}`}
              onClick={() => onOrientationChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <Typography.Text type="secondary" className="drawer-note-text">
        切换后下方页面预览与总页数会自动重新分页，避免宽表被拆到多页。
      </Typography.Text>
    </div>
  );
}
