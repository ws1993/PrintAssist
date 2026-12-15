import { Tag, Tooltip, Typography } from 'antd';
import { FileText } from 'lucide-react';
import type { QueueItem } from '../../domain/queueTypes';

export interface FileMetaCardProps {
  item: QueueItem;
  isPageCountKnown: boolean;
  actualPages: number;
}

export function FileMetaCard({ item, isPageCountKnown, actualPages }: FileMetaCardProps) {
  return (
    <div className="drawer-file-meta-card">
      <div className="drawer-file-header">
        <FileText size={16} className="drawer-file-icon" />
        <div className="drawer-file-info">
          <Tooltip title={item.fileName} placement="bottomLeft">
            <Typography.Text strong className="drawer-file-name">
              {item.fileName}
            </Typography.Text>
          </Tooltip>
          <div className="drawer-file-path" title={item.path}>
            {item.path}
          </div>
        </div>
        <div className="drawer-meta-badges">
          <Tag color="blue">{item.kind.toUpperCase()}</Tag>
          <Tag color="cyan">
            {isPageCountKnown ? `共 ${actualPages} 页` : '页数待探测'}
          </Tag>
        </div>
      </div>
    </div>
  );
}
