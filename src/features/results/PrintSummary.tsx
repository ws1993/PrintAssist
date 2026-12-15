import { Alert, Button, List, Space, Typography } from 'antd';
import { RotateCw, Trash2 } from 'lucide-react';
import type { PrintJobSummary } from '../../domain/queueTypes';

interface PrintSummaryProps {
  summary: PrintJobSummary | null;
  onRetryFailed: () => void;
  onClearCompleted?: () => void;
}

export function PrintSummary({ summary, onRetryFailed, onClearCompleted }: PrintSummaryProps) {
  if (!summary) {
    return null;
  }

  const failedItems = summary.results.filter((resultItem) => resultItem.status === 'failed');

  return (
    <div className="summary-panel">
      <Alert
        type={summary.failed > 0 ? 'warning' : 'success'}
        showIcon
        message={`打印完成：成功 ${summary.succeeded}，失败 ${summary.failed}，跳过 ${summary.skipped}`}
        description={
          summary.failed > 0
            ? '单项失败不会阻断整批任务，可修正异常原因后仅重试失败项。'
            : '当前批次已全部打印完成。如需开始下一批任务，可一键清空当前列表。'
        }
        action={
          summary.failed > 0 ? (
            <Button
              size="small"
              type="primary"
              icon={<RotateCw size={13} />}
              onClick={onRetryFailed}
            >
              仅重试失败项
            </Button>
          ) : onClearCompleted ? (
            <Button
              size="small"
              icon={<Trash2 size={13} />}
              onClick={onClearCompleted}
            >
              清空已完成列表
            </Button>
          ) : undefined
        }
      />

      {failedItems.length > 0 && (
        <List
          size="small"
          header={<Typography.Text strong>失败明细</Typography.Text>}
          dataSource={failedItems}
          renderItem={(item) => (
            <List.Item>
              <Space direction="vertical" size={0}>
                <Typography.Text>{item.fileName}</Typography.Text>
                <Typography.Text type="secondary">{item.message ?? '未知错误'}</Typography.Text>
              </Space>
            </List.Item>
          )}
        />
      )}
    </div>
  );
}
