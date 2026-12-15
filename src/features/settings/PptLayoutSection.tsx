import { Tag, Typography } from 'antd';
import { Presentation } from 'lucide-react';
import type { PptLayout } from '../../domain/printSettings';

export interface PptLayoutSectionProps {
  pptLayout: PptLayout;
  isHandoutLayout: boolean;
  onPptLayoutChange: (layout: PptLayout) => void;
}

export function PptLayoutSection({
  pptLayout,
  isHandoutLayout,
  onPptLayoutChange,
}: PptLayoutSectionProps) {
  return (
    <div className="drawer-section-box">
      <div className="drawer-field-head">
        <div className="field-title-group">
          <Presentation size={15} />
          <Typography.Text strong>幻灯片版面</Typography.Text>
        </div>
        <Tag color="green" style={{ marginInlineEnd: 0 }}>
          仅影响打印排布，不改原文件
        </Tag>
      </div>

      <div className="drawer-sub-row">
        <span className="drawer-sub-label">每张纸</span>
        <div className="setting-segmented drawer-segmented">
          {(
            [
              { label: '1 张幻灯片', value: 'slides' },
              { label: '2 张幻灯片', value: 'twoPerPage' },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              className={`seg-btn ${pptLayout === option.value ? 'active' : ''}`}
              onClick={() => onPptLayoutChange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <Typography.Text type="secondary" className="drawer-note-text">
        {isHandoutLayout
          ? '两页并排输出、张数减半；预览仍按单张幻灯片显示，页面缩放固定为「适合页面」。'
          : '按幻灯片原本的方式一页一张输出。'}
      </Typography.Text>
    </div>
  );
}
