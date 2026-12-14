import type { QueueItem } from './queueTypes';

/** 可排序字段：文件名、拖入顺序、文件修改时间、文件创建时间。 */
export type QueueSortField = 'name' | 'added' | 'modified' | 'created';

export type QueueSortDirection = 'asc' | 'desc';

export interface QueueSortRule {
  field: QueueSortField;
  direction: QueueSortDirection;
}

const textCollator = new Intl.Collator('zh-CN', { sensitivity: 'base' });
const DIGIT_RUN = /^\d+$/;

/** 把名称切成「数字段 / 文本段」交替的序列，用于自然排序。 */
function splitRuns(value: string): string[] {
  const runs: string[] = [];
  let buffer = '';
  let bufferIsDigit: boolean | null = null;

  for (const char of value) {
    const isDigit = char >= '0' && char <= '9';
    if (bufferIsDigit === null || isDigit === bufferIsDigit) {
      buffer += char;
    } else {
      runs.push(buffer);
      buffer = char;
    }
    bufferIsDigit = isDigit;
  }

  if (buffer !== '') {
    runs.push(buffer);
  }
  return runs;
}

/**
 * 与 Windows 资源管理器一致的自然排序：数字段按数值比较，数值相等时前导零更多者靠前，
 * 文本段按简体中文排序。`Intl.Collator({ numeric: true })` 会把 `1-单页` 排到 `001-封面` 之前，
 * 与资源管理器不符，因此这里自行实现。
 */
export function compareFileNames(left: string, right: string): number {
  if (left === right) return 0;

  const leftRuns = splitRuns(left);
  const rightRuns = splitRuns(right);
  const sharedLength = Math.min(leftRuns.length, rightRuns.length);

  for (let index = 0; index < sharedLength; index += 1) {
    const leftRun = leftRuns[index];
    const rightRun = rightRuns[index];
    if (leftRun === rightRun) continue;

    const leftIsNumber = DIGIT_RUN.test(leftRun);
    const rightIsNumber = DIGIT_RUN.test(rightRun);

    if (leftIsNumber && rightIsNumber) {
      const leftDigits = leftRun.replace(/^0+(?=\d)/, '');
      const rightDigits = rightRun.replace(/^0+(?=\d)/, '');

      if (leftDigits.length !== rightDigits.length) {
        return leftDigits.length < rightDigits.length ? -1 : 1;
      }
      if (leftDigits !== rightDigits) {
        return leftDigits < rightDigits ? -1 : 1;
      }
      // 数值相等：前导零更多者靠前，与资源管理器观察到的顺序一致。
      if (leftRun.length !== rightRun.length) {
        return leftRun.length > rightRun.length ? -1 : 1;
      }
      continue;
    }

    // 数字段排在文本段之前，与 ASCII 码位顺序一致。
    if (leftIsNumber !== rightIsNumber) {
      return leftIsNumber ? -1 : 1;
    }

    const textOrder = textCollator.compare(leftRun, rightRun);
    if (textOrder !== 0) {
      return textOrder;
    }
  }

  if (leftRuns.length !== rightRuns.length) {
    return leftRuns.length < rightRuns.length ? -1 : 1;
  }
  return 0;
}

function itemTimestamp(item: QueueItem, field: 'modified' | 'created'): number | null {
  const value = field === 'modified' ? item.modifiedAt : item.createdAt;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function createQueueItemComparator(
  rule: QueueSortRule,
): (left: QueueItem, right: QueueItem) => number {
  const directionSign = rule.direction === 'asc' ? 1 : -1;

  return (left, right) => {
    if (rule.field === 'name') {
      const nameOrder = compareFileNames(left.fileName, right.fileName);
      if (nameOrder !== 0) return directionSign * nameOrder;
      // 同名文件（来自不同目录）按完整路径定序，保证结果可复现。
      return compareFileNames(left.path, right.path);
    }

    if (rule.field === 'added') {
      // 拖入顺序：先拖入的在前；同一时刻按文件名兜底，保证结果可复现。
      if (left.addedAt !== right.addedAt) {
        return directionSign * (left.addedAt - right.addedAt);
      }
      return compareFileNames(left.fileName, right.fileName);
    }

    const leftTime = itemTimestamp(left, rule.field);
    const rightTime = itemTimestamp(right, rule.field);

    // 时间未知的项目无论正序反序都排在最后，避免方向切换把它们翻到最前。
    if (leftTime === null || rightTime === null) {
      if (leftTime === null && rightTime === null) {
        return compareFileNames(left.fileName, right.fileName);
      }
      return leftTime === null ? 1 : -1;
    }

    if (leftTime !== rightTime) {
      return directionSign * (leftTime - rightTime);
    }
    // 时间相同按文件名正序兜底。
    return compareFileNames(left.fileName, right.fileName);
  };
}

/** 按规则重排整个队列（纯函数，不修改入参）。 */
export function sortQueueItems(items: QueueItem[], rule: QueueSortRule): QueueItem[] {
  return [...items].sort(createQueueItemComparator(rule));
}

export const SORT_FIELD_LABELS: Record<QueueSortField, string> = {
  name: '文件名',
  added: '拖入顺序',
  modified: '修改时间',
  created: '创建时间',
};