import type { QueueItem } from './queueTypes';

export interface PrintableSelectionOptions {
  /** 只重试上一批失败的项目，用于「重试失败」入口。 */
  onlyFailed: boolean;
  /** onlyFailed 为 true 时要重试的队列项 id；为 false 时忽略。 */
  failedIds: ReadonlySet<string>;
}

/**
 * 选出本次要下发的队列项。
 *
 * 契约：返回值严格保持入参数组顺序。调用方传的是队列显示顺序（即用户拖拽后的
 * 人工顺序），因此返回值顺序就是打印下发顺序。本函数只做筛选，绝不对顺序做二次调整。
 */
export function selectPrintableItems(
  items: QueueItem[],
  options: PrintableSelectionOptions,
): QueueItem[] {
  return items.filter((item) => {
    if (options.onlyFailed) {
      // 只重试上一批失败项，绝不动同批次里其它待打印文件。
      return options.failedIds.has(item.id);
    }
    return item.status !== 'succeeded' && item.kind !== 'unknown';
  });
}

/**
 * 选出上一批已打印成功的队列项，用于「重新打印已成功项」。
 *
 * 契约与 selectPrintableItems 一致：只做筛选，保持队列显示顺序。
 * 仅上一批结果中的成功项会入选，旧批次的成功项不会被顺带重打。
 */
export function selectSucceededItems(
  items: QueueItem[],
  succeededIds: ReadonlySet<string>,
): QueueItem[] {
  return items.filter(
    (item) => item.status === 'succeeded' && succeededIds.has(item.id),
  );
}