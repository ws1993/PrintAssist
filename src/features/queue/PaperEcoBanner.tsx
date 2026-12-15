import { BookOpen, Files, Leaf } from 'lucide-react';
import type { BatchMetrics } from '../../domain/printSettings';

export interface PaperEcoBannerProps {
  metrics: BatchMetrics;
}

export function PaperEcoBanner({ metrics }: PaperEcoBannerProps) {
  const pagesSummaryLabel =
    metrics.unknownPageFilesCount > 0
      ? metrics.totalPages > 0
        ? `${metrics.totalPages}+ 页内容`
        : `${metrics.unknownPageFilesCount} 份页数待测`
      : `${metrics.totalPages} 页内容`;

  return (
    <div className="paper-calculator-bar">
      <div className="eco-stat">
        <Files size={14} />
        <span>{metrics.totalFiles} 个文件</span>
      </div>
      <span className="eco-stat-divider">•</span>
      <div
        className="eco-stat"
        title={
          metrics.unknownPageFilesCount > 0
            ? `其中 ${metrics.unknownPageFilesCount} 个 Office 文档将在预览或打印转换后精确统计页数`
            : undefined
        }
      >
        <BookOpen size={14} />
        <span>{pagesSummaryLabel}</span>
      </div>
      {metrics.savedSheets > 0 && (
        <>
          <span className="eco-stat-divider">•</span>
          <div className="eco-stat eco-stat-highlight">
            <Leaf size={14} />
            <span>
              节约 {metrics.savedSheets} 张纸 ({metrics.savingPercentage}%)
            </span>
          </div>
        </>
      )}
    </div>
  );
}
