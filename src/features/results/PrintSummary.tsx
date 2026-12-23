import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Printer,
  RotateCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PrintJobSummary } from '../../domain/queueTypes';

export interface PrintSummaryProps {
  summary: PrintJobSummary | null;
  onRetryFailed: () => void;
  onReprintSucceeded?: () => void;
  onClearCompleted?: () => void;
  onDismiss?: () => void;
}

type SummaryTone = 'success' | 'warning' | 'danger' | 'neutral';

function resolveTone(summary: PrintJobSummary): SummaryTone {
  if (summary.failed > 0) {
    return summary.succeeded > 0 ? 'warning' : 'danger';
  }
  if (summary.succeeded > 0) {
    return 'success';
  }
  return 'neutral';
}

function buildSummaryCopy(summary: PrintJobSummary): { title: string; metrics: string } {
  const { succeeded, failed, skipped } = summary;
  if (failed > 0) {
    const parts = [`成功 ${succeeded} 份`, `失败 ${failed} 份`];
    if (skipped > 0) {
      parts.push(`跳过 ${skipped} 份`);
    }
    return { title: '打印结束', metrics: parts.join('，') };
  }
  if (succeeded > 0) {
    if (skipped > 0) {
      return {
        title: '本批打印完成',
        metrics: `成功 ${succeeded} 份，跳过 ${skipped} 份`,
      };
    }
    return {
      title: '本批打印完成',
      metrics: `共 ${succeeded} 份全部成功`,
    };
  }
  return {
    title: '本批打印已停止',
    metrics: skipped > 0 ? `跳过 ${skipped} 份` : '未提交任何文件',
  };
}

export function PrintSummary({
  summary,
  onRetryFailed,
  onReprintSucceeded,
  onClearCompleted,
  onDismiss,
}: PrintSummaryProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  // 新批次结果到达时默认收起失败明细，避免直接把下方队列挤出视口。
  useEffect(() => {
    setDetailsOpen(false);
  }, [summary]);

  if (!summary) {
    return null;
  }

  const tone = resolveTone(summary);
  const { title, metrics } = buildSummaryCopy(summary);
  const failedItems = summary.results.filter((resultItem) => resultItem.status === 'failed');

  const renderIcon = () => {
    switch (tone) {
      case 'success':
        return <CheckCircle2 size={16} />;
      case 'warning':
        return <AlertTriangle size={16} />;
      case 'danger':
        return <XCircle size={16} />;
      default:
        return <Info size={16} />;
    }
  };

  return (
    <div
      className={`summary-bar-wrap is-${tone}`}
      role={summary.failed > 0 ? 'alert' : 'status'}
      aria-live="polite"
    >
      <div className="summary-bar-main">
        <div className="summary-bar-info">
          <span className="summary-bar-icon" aria-hidden="true">
            {renderIcon()}
          </span>
          <span className="summary-bar-title">{title}</span>
          <span className="summary-bar-sep" aria-hidden="true">
            ·
          </span>
          <span className="summary-bar-metrics">{metrics}</span>
        </div>

        <div className="summary-bar-actions">
          {failedItems.length > 0 && (
            <button
              type="button"
              className="summary-btn-subtle"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((prev) => !prev)}
            >
              <span>查看失败原因 ({failedItems.length})</span>
              {detailsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          )}

          {summary.succeeded > 0 && onReprintSucceeded && (
            <button
              type="button"
              className="summary-btn-subtle"
              title="再次打印本批已成功的文件，点击后弹出确认"
              onClick={onReprintSucceeded}
            >
              <Printer size={13} />
              <span>重新打印已成功项</span>
            </button>
          )}
          {summary.failed > 0 ? (
            <button type="button" className="summary-btn-primary" onClick={onRetryFailed}>
              <RotateCw size={13} />
              <span>仅重试失败项</span>
            </button>
          ) : (
            onClearCompleted && (
              <button type="button" className="summary-btn-subtle" onClick={onClearCompleted}>
                <Trash2 size={13} />
                <span>清空列表</span>
              </button>
            )
          )}

          {onDismiss && (
            <button
              type="button"
              className="summary-btn-close"
              aria-label="关闭结果提示"
              title="关闭"
              onClick={onDismiss}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {detailsOpen && failedItems.length > 0 && (
        <div className="summary-failure-list" role="region" aria-label="失败文件明细">
          {failedItems.map((item) => (
            <div key={item.queueItemId} className="summary-failure-row">
              <span className="summary-failure-name" title={item.fileName}>
                {item.fileName}
              </span>
              <span className="summary-failure-reason" title={item.message ?? '未知错误'}>
                {item.message ?? '未知错误'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
