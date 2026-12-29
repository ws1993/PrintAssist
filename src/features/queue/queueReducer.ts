import type {
  PrintJobResultItem,
  PrintJobSummary,
  QueueItem,
  QueueState,
  SupportedDocumentKind,
} from '../../domain/queueTypes';
import { createEmptyQueueState } from '../../domain/queueTypes';
import { sortQueueItems, type QueueSortRule } from '../../domain/queueSort';
import type { FileSettingsOverride } from '../../domain/printSettings';

export interface QueueItemTimeStamp {
  modifiedAt: number | null;
  createdAt: number | null;
}

export type QueueAction =
  | { type: 'append_files'; paths: string[]; times?: Record<string, QueueItemTimeStamp> }
  | { type: 'remove_item'; id: string }
  | { type: 'batch_remove'; ids: string[] }
  | { type: 'clear_queue' }
  | { type: 'update_override'; id: string; override: FileSettingsOverride }
  | { type: 'batch_update_page_ranges'; updates: Array<{ id: string; pageRange: FileSettingsOverride['pageRange'] }> }
  | { type: 'batch_update_override'; ids: string[]; overridePatch: Partial<FileSettingsOverride> }
  | { type: 'set_item_status'; id: string; status: QueueItem['status']; errorMessage?: string }
  | {
      type: 'set_item_page_count';
      id: string;
      pageCount: number | null;
      pageRangeSupported?: boolean | null;
    }
  | { type: 'set_item_pdf_password'; id: string; password: string | null }
  | { type: 'apply_sort'; rule: QueueSortRule }
  | { type: 'reorder_item'; id: string; toIndex: number }
  | { type: 'begin_print'; ids: string[] }
  | { type: 'finish_print'; summary: PrintJobSummary }
  | { type: 'pause_print' }
  | { type: 'resume_print' }
  | { type: 'retry_failed'; ids: string[] }
  | { type: 'dismiss_summary' }



const SUPPORTED_EXTENSIONS: Record<string, SupportedDocumentKind> = {
  pdf: 'pdf',
  // 位图 / 常见照片
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  jpe: 'image',
  jfif: 'image',
  bmp: 'image',
  dib: 'image',
  tif: 'image',
  tiff: 'image',
  gif: 'image',
  webp: 'image',
  ico: 'image',
  // 现代/移动端格式（依赖系统编解码与关联程序）
  heic: 'image',
  heif: 'image',
  avif: 'image',
  // Windows 图元文件
  emf: 'image',
  wmf: 'image',
  txt: 'text',
  log: 'text',
  md: 'markdown',
  doc: 'word',
  docx: 'word',
  xls: 'excel',
  xlsx: 'excel',
  et: 'excel',
  ppt: 'powerpoint',
  pptx: 'powerpoint',
};

export function detectDocumentKind(filePath: string): SupportedDocumentKind {
  const extension = filePath.split('.').pop()?.toLowerCase() ?? '';
  return SUPPORTED_EXTENSIONS[extension] ?? 'unknown';
}

export function extractFileName(filePath: string): string {
  const normalizedPath = filePath.replace(/\//g, '\\');
  const segments = normalizedPath.split('\\');
  return segments[segments.length - 1] || filePath;
}

function createQueueItem(filePath: string, timestamp?: QueueItemTimeStamp): QueueItem {
  const kind = detectDocumentKind(filePath);
  return {
    id: `${filePath}::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`,
    path: filePath,
    fileName: extractFileName(filePath),
    kind,
    pageCount: kind === 'image' ? 1 : null,
    status: kind === 'unknown' ? 'failed' : 'ready',
    override: {},
    errorMessage: kind === 'unknown' ? '不支持的文件类型' : undefined,
    addedAt: Date.now(),
    modifiedAt: timestamp?.modifiedAt ?? null,
    createdAt: timestamp?.createdAt ?? null,
  };
}

function normalizePathKey(filePath: string): string {
  return filePath.replace(/\//g, '\\').toLowerCase();
}

export function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case 'append_files': {
      const existingPathKeys = new Set(state.items.map((item) => normalizePathKey(item.path)));
      const nextItems = [...state.items];

      for (const filePath of action.paths) {
        const pathKey = normalizePathKey(filePath);
        if (existingPathKeys.has(pathKey)) {
          continue;
        }
        existingPathKeys.add(pathKey);
        nextItems.push(createQueueItem(filePath, action.times?.[filePath]));
      }

      // 已有生效排序规则且用户没有手动调整过时，新追加的文件也归入规则顺序。
      const orderedItems =
        state.sortRule && !state.manualOrder
          ? sortQueueItems(nextItems, state.sortRule)
          : nextItems;

      return {
        ...state,
        items: orderedItems,
        lastSummary: null,
      };
    }

    case 'remove_item':
      return {
        ...state,
        items: state.items.filter((item) => item.id !== action.id),
      };

    case 'batch_remove': {
      const removeSet = new Set(action.ids);
      return {
        ...state,
        items: state.items.filter((item) => !removeSet.has(item.id)),
      };
    }

    case 'clear_queue': {
      // 保留排序偏好：用户选过「拖入顺序」，清空队列后不该退回默认。
      // 队列为空即没有人工顺序，manualOrder 回到 false 让新文件按规则归位。
      return { ...createEmptyQueueState(), sortRule: state.sortRule };
    }

    case 'update_override':
      return {
        ...state,
        items: state.items.map((item) => {
          if (item.id !== action.id) return item;
          const excelLayoutChanged =
            item.kind === 'excel' &&
            ((item.override.excelScaleMode ?? 'original') !==
              (action.override.excelScaleMode ?? 'original') ||
              (item.override.excelOrientation ?? 'original') !==
                (action.override.excelOrientation ?? 'original'));
          return {
            ...item,
            override: action.override,
            pageCount: excelLayoutChanged ? null : item.pageCount,
          };
        }),
      };

    case 'batch_update_override': {
      const targetSet = new Set(action.ids);
      return {
        ...state,
        items: state.items.map((item) => {
          if (!targetSet.has(item.id)) return item;
          const nextOverride = {
            ...item.override,
            ...action.overridePatch,
          };
          const excelLayoutChanged =
            item.kind === 'excel' &&
            ((item.override.excelScaleMode ?? 'original') !==
              (nextOverride.excelScaleMode ?? 'original') ||
              (item.override.excelOrientation ?? 'original') !==
                (nextOverride.excelOrientation ?? 'original'));
          return {
            ...item,
            override: nextOverride,
            pageCount: excelLayoutChanged ? null : item.pageCount,
          };
        }),
      };
    }

    case 'batch_update_page_ranges': {
      const rangeById = new Map(action.updates.map(({ id, pageRange }) => [id, pageRange]));
      return {
        ...state,
        items: state.items.map((item) => {
          const pageRange = rangeById.get(item.id);
          return pageRange
            ? { ...item, override: { ...item.override, pageRange } }
            : item;
        }),
      };
    }

    case 'set_item_page_count': {
      const target = state.items.find((item) => item.id === action.id);
      if (!target) return state;
      const nextRangeSupported = action.pageRangeSupported ?? target.pageRangeSupported ?? null;
      if (
        target.pageCount === action.pageCount &&
        (target.pageRangeSupported ?? null) === nextRangeSupported
      ) {
        return state;
      }
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.id
            ? {
                ...item,
                pageCount: action.pageCount,
                pageRangeSupported: nextRangeSupported,
              }
            : item,
        ),
      };
    }

    case 'set_item_pdf_password':
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.id && (item.pdfPassword ?? null) !== action.password
            ? { ...item, pdfPassword: action.password }
            : item,
        ),
      };

    case 'set_item_status':

      return {
        ...state,
        items: state.items.map((item) =>
          item.id === action.id
            ? {
                ...item,
                status: action.status,
                errorMessage: action.errorMessage,
              }
            : item,
        ),
      };

    case 'pause_print':
      return { ...state, isPaused: true };

    case 'resume_print':
      return { ...state, isPaused: false };

    case 'begin_print': {
      const targetIds = new Set(action.ids);
      return {
        ...state,
        isPrinting: true,
        isPaused: false,
        lastSummary: null,
        items: state.items.map((item) => {
          if (!targetIds.has(item.id)) return item;
          // 成功项重新打印时也要回到待打印，避免整段重打期间仍显示「打印成功」。
          return item.status === 'failed' || item.status === 'skipped'
            ? item
            : { ...item, status: 'pending', errorMessage: undefined };
        }),
      };
    }

    case 'finish_print': {
      const resultById = new Map(
        action.summary.results.map((resultItem) => [resultItem.queueItemId, resultItem]),
      );

      return {
        ...state,
        isPrinting: false,
        isPaused: false,
        lastSummary: action.summary,
        items: state.items.map((item) => {
          const resultItem = resultById.get(item.id);
          if (!resultItem) {
            return item;
          }
          return {
            ...item,
            status: resultItem.status,
            errorMessage: resultItem.message,
          };
        }),
      };
    }

    case 'retry_failed': {
      const retryIds = new Set(action.ids);
      return {
        ...state,
        lastSummary: null,
        items: state.items.map((item) =>
          retryIds.has(item.id) && item.status === 'failed'
            ? {
                ...item,
                status: 'ready',
                errorMessage: undefined,
              }
            : item,
        ),
      };
    }

    case 'dismiss_summary':
      return {
        ...state,
        lastSummary: null,
      };

    case 'apply_sort': {
      // 按规则重排强制覆盖此前的人工调整。
      return {
        ...state,
        items: sortQueueItems(state.items, action.rule),
        sortRule: action.rule,
        manualOrder: false,
      };
    }

    case 'reorder_item': {
      const currentIndex = state.items.findIndex((item) => item.id === action.id);
      if (currentIndex < 0) {
        return state;
      }
      const targetIndex = Math.max(0, Math.min(action.toIndex, state.items.length - 1));
      if (targetIndex === currentIndex) {
        return state;
      }

      const nextItems = [...state.items];
      const [movedItem] = nextItems.splice(currentIndex, 1);
      nextItems.splice(targetIndex, 0, movedItem);
      return {
        ...state,
        items: nextItems,
        manualOrder: true,
      };
    }

    default:
      return state;
  }
}

export function createPrintSummary(results: PrintJobResultItem[]): PrintJobSummary {
  return {
    succeeded: results.filter((resultItem) => resultItem.status === 'succeeded').length,
    failed: results.filter((resultItem) => resultItem.status === 'failed').length,
    skipped: results.filter((resultItem) => resultItem.status === 'skipped').length,
    results,
  };
}
