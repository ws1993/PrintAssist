import { useMemo, useRef, useState } from 'react';
import type { QueueItem } from '../../domain/queueTypes';

export function useQueueSelection(items: QueueItem[]) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIndexRef = useRef<number | null>(null);

  // Clean up selected IDs that don't exist anymore
  const validSelectedIds = useMemo(() => {
    const valid = new Set<string>();
    for (const item of items) {
      if (selectedIds.has(item.id)) {
        valid.add(item.id);
      }
    }
    return valid;
  }, [selectedIds, items]);

  const isAllSelected = items.length > 0 && validSelectedIds.size === items.length;
  const isIndeterminate = validSelectedIds.size > 0 && !isAllSelected;
  const hasSelection = validSelectedIds.size > 0;

  // 批量操作严格作用于勾选项：未勾选时批量设置/批量删除均不可用
  const targetIds = useMemo(() => Array.from(validSelectedIds), [validSelectedIds]);
  const selectedItems = useMemo(
    () => items.filter((item) => validSelectedIds.has(item.id)),
    [items, validSelectedIds],
  );
  const targetLabel = `已选 ${validSelectedIds.size} 项`;

  const handleToggleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(items.map((item) => item.id)));
    } else {
      setSelectedIds(new Set());
    }
  };

  const handleToggleItem = (index: number, id: string, checked: boolean, shiftKey = false) => {
    const next = new Set(validSelectedIds);
    if (shiftKey && lastClickedIndexRef.current !== null && lastClickedIndexRef.current !== index) {
      const start = Math.min(lastClickedIndexRef.current, index);
      const end = Math.max(lastClickedIndexRef.current, index);
      for (let i = start; i <= end; i += 1) {
        const rowId = items[i]?.id;
        if (!rowId) continue;
        if (checked) next.add(rowId);
        else next.delete(rowId);
      }
    } else if (checked) {
      next.add(id);
    } else {
      next.delete(id);
    }
    lastClickedIndexRef.current = index;
    setSelectedIds(next);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  return {
    validSelectedIds,
    isAllSelected,
    isIndeterminate,
    hasSelection,
    targetIds,
    selectedItems,
    targetLabel,
    handleToggleSelectAll,
    handleToggleItem,
    clearSelection,
  };
}
