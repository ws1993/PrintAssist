import type { FileSettingsOverride } from './printSettings';
import type { QueueSortRule } from './queueSort';

export type QueueItemStatus =
  | 'pending'
  | 'analyzing'
  | 'ready'
  | 'printing'
  | 'succeeded'
  | 'failed'
  | 'skipped';

export type SupportedDocumentKind =
  | 'pdf'
  | 'image'
  | 'text'
  | 'markdown'
  | 'word'
  | 'excel'
  | 'powerpoint'
  | 'unknown';

export interface QueueItem {
  id: string;
  path: string;
  fileName: string;
  kind: SupportedDocumentKind;
  pageCount: number | null;
  /**
   * `false` 表示只有 WinRT 能读出页数（lopdf 解析失败），
   * 无法做页码提取，界面必须禁用自定义页码。
   */
  pageRangeSupported?: boolean | null;
  /** 加密 PDF 的打开密码：只保存在本次会话内存中，不落盘。 */
  pdfPassword?: string | null;
  status: QueueItemStatus;
  override: FileSettingsOverride;
  errorMessage?: string;
  addedAt: number;
  /** 文件系统修改时间（毫秒时间戳），未知时为 null。 */
  modifiedAt?: number | null;
  /** 文件系统创建时间（毫秒时间戳），未知时为 null。 */
  createdAt?: number | null;
}

export interface PrintJobResultItem {
  queueItemId: string;
  path: string;
  fileName: string;
  status: 'succeeded' | 'failed' | 'skipped';
  message?: string;
}

export interface PrintJobSummary {
  succeeded: number;
  failed: number;
  skipped: number;
  results: PrintJobResultItem[];
}

export interface QueueState {
  items: QueueItem[];
  isPrinting: boolean;
  /** 批次被暂停（用户操作或单份超时自动暂停）。 */
  isPaused: boolean;
  lastSummary: PrintJobSummary | null;
  /** 当前生效的排序规则；为 null 表示从未按规则排过。 */
  sortRule: QueueSortRule | null;
  /** 用户是否手动拖拽调整过顺序；为 true 时新追加的文件不再按规则重排。 */
  manualOrder: boolean;
}

/**
 * 默认排序规则：文件名自然排序（与资源管理器一致）。
 * 装订场景里文件名就是装订次序，拖入即归位比按系统拖放顺序排列更符合预期。
 */
export const DEFAULT_QUEUE_SORT_RULE: QueueSortRule = { field: 'name', direction: 'asc' };

export function createEmptyQueueState(): QueueState {
  return {
    items: [],
    isPrinting: false,
    isPaused: false,
    lastSummary: null,
    sortRule: { ...DEFAULT_QUEUE_SORT_RULE },
    manualOrder: false,
  };
}
