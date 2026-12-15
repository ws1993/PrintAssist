import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { QueueItem } from '../../domain/queueTypes';
import {
  buildDragPreview,
  resolveNearestRowIndex,
  type DragRowMetrics,
} from '../../domain/queueDragPreview';

export interface QueueDragState {
  id: string;
  fromIndex: number;
  overIndex: number;
  pointerStartY: number;
  offsetY: number;
  rowHeight: number;
}

export interface UseQueueDragOptions {
  items: QueueItem[];
  sortDisabled: boolean;
  onReorder: (id: string, toIndex: number) => void;
}

export function useQueueDrag({ items, sortDisabled, onReorder }: UseQueueDragOptions) {
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const dragListRef = useRef<HTMLDivElement | null>(null);
  const dragMetricsRef = useRef<DragRowMetrics[]>([]);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragClientYRef = useRef<number | null>(null);
  const [dragState, setDragState] = useState<QueueDragState | null>(null);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
      }
    };
  }, []);

  const dragPreview = dragState
    ? buildDragPreview(items.length, dragState.fromIndex, dragState.overIndex, dragState.rowHeight)
    : null;

  const readDragRowMetrics = (): DragRowMetrics[] => {
    const list = dragListRef.current;
    const listRect = list?.getBoundingClientRect();
    const scrollTop = list?.scrollTop ?? 0;
    const rowMetrics: DragRowMetrics[] = [];

    items.forEach((item) => {
      const element = rowRefs.current.get(item.id);
      if (!element) return;
      const rect = element.getBoundingClientRect();
      rowMetrics.push({
        top: rect.top - (listRect?.top ?? 0) + scrollTop,
        height: rect.height,
      });
    });

    return rowMetrics;
  };

  const resolveDropIndex = (clientY: number): number | null => {
    const list = dragListRef.current;
    if (!list) return null;
    const listRect = list.getBoundingClientRect();
    const pointerContentY = clientY - listRect.top + list.scrollTop;
    return resolveNearestRowIndex(pointerContentY, dragMetricsRef.current);
  };

  const handleDragStart = (
    event: ReactPointerEvent<HTMLButtonElement>,
    item: QueueItem,
    index: number,
  ) => {
    if (sortDisabled) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragMetricsRef.current = readDragRowMetrics();
    setDragState({
      id: item.id,
      fromIndex: index,
      overIndex: index,
      pointerStartY: event.clientY,
      offsetY: 0,
      rowHeight: dragMetricsRef.current[index]?.height ?? 0,
    });
  };

  const handleDragMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!dragState) return;
    pendingDragClientYRef.current = event.clientY;
    if (dragRafRef.current !== null) return;
    dragRafRef.current = window.requestAnimationFrame(() => {
      dragRafRef.current = null;
      const clientY = pendingDragClientYRef.current;
      if (clientY === null) return;
      setDragState((current) => {
        if (!current) return null;
        const overIndex = resolveDropIndex(clientY) ?? current.overIndex;
        const offsetY = clientY - current.pointerStartY;
        if (overIndex === current.overIndex && offsetY === current.offsetY) return current;
        return { ...current, overIndex, offsetY };
      });
    });
  };

  const handleDragEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const finalClientY = pendingDragClientYRef.current;
    pendingDragClientYRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (dragState) {
      const targetOverIndex =
        (finalClientY !== null ? resolveDropIndex(finalClientY) : null) ?? dragState.overIndex;
      if (targetOverIndex !== dragState.fromIndex) {
        onReorder(dragState.id, targetOverIndex);
      }
    }
    dragMetricsRef.current = [];
    setDragState(null);
  };

  const registerRowRef = (id: string, element: HTMLDivElement | null) => {
    if (element) {
      rowRefs.current.set(id, element);
    } else {
      rowRefs.current.delete(id);
    }
  };

  return {
    dragListRef,
    dragState,
    dragPreview,
    registerRowRef,
    handleDragStart,
    handleDragMove,
    handleDragEnd,
  };
}
