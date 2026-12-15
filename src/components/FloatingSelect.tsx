import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * 系统内统一的浮层下拉：触发器 + 挂到 body 的 listbox 菜单。
 *
 * 排序字段下拉、系统打印机选择器等所有下拉都走这一份实现，
 * 定位、翻转、点外关闭、Esc 关闭、键盘导航与 a11y 语义只有一处 owner。
 */

export interface FloatingSelectOption {
  value: string;
  /** 无障碍名称，也是缺省显示文本。 */
  label: string;
  /** 自定义显示内容（如打印机名 + 状态行），缺省用 label。 */
  content?: ReactNode;
}

export interface FloatingMenuPosition {
  /** 向下展开时的菜单上沿；向上翻转时仅表示满高时的上沿，实际定位用 bottom。 */
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
  /**
   * 向上翻转时的贴底锚定值（菜单下沿距视口底部的距离），向下展开时为 null。
   * 菜单实际高度由内容决定、通常小于 maxHeight，用 top 定位会与触发器脱节，
   * 因此向上翻转必须改用 bottom 锚定，让菜单始终紧贴触发器。
   */
  bottom: number | null;
}

export interface TriggerRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

const MENU_GAP_PX = 6;
const MENU_VIEWPORT_PADDING_PX = 8;
const MENU_PREFERRED_MAX_HEIGHT_PX = 280;
const MENU_MIN_AVAILABLE_HEIGHT_PX = 120;

/**
 * 计算浮层菜单位置：默认贴触发器下方，空间不足则翻到上方，并夹在视口内。
 * 纯函数，便于单测。
 */
export function computeFloatingMenuPosition(
  triggerRect: TriggerRect,
  viewport: ViewportSize,
  minWidth = 0,
): FloatingMenuPosition {
  const spaceBelow =
    viewport.height - triggerRect.bottom - MENU_GAP_PX - MENU_VIEWPORT_PADDING_PX;
  const spaceAbove = triggerRect.top - MENU_GAP_PX - MENU_VIEWPORT_PADDING_PX;
  const preferBottom =
    spaceBelow >= Math.min(MENU_PREFERRED_MAX_HEIGHT_PX, 160) || spaceBelow >= spaceAbove;
  const availableHeight = Math.max(
    MENU_MIN_AVAILABLE_HEIGHT_PX,
    preferBottom ? spaceBelow : spaceAbove,
  );
  const maxHeight = Math.min(MENU_PREFERRED_MAX_HEIGHT_PX, availableHeight);
  const width = Math.min(
    Math.max(triggerRect.width, minWidth),
    viewport.width - MENU_VIEWPORT_PADDING_PX * 2,
  );
  const left = Math.min(
    Math.max(MENU_VIEWPORT_PADDING_PX, triggerRect.left),
    viewport.width - width - MENU_VIEWPORT_PADDING_PX,
  );
  const top = preferBottom
    ? triggerRect.bottom + MENU_GAP_PX
    : Math.max(MENU_VIEWPORT_PADDING_PX, triggerRect.top - MENU_GAP_PX - maxHeight);
  // 向上翻转时以「菜单下沿贴触发器上沿」为锚点：菜单内容高度通常小于 maxHeight，
  // 若用 top 定位，菜单底部会与触发器之间留出一条空档（视觉上脱节）。
  const bottom = preferBottom
    ? null
    : Math.max(
        MENU_VIEWPORT_PADDING_PX,
        viewport.height - (triggerRect.top - MENU_GAP_PX),
      );

  return {
    top,
    left,
    width,
    maxHeight,
    placement: preferBottom ? 'bottom' : 'top',
    bottom,
  };
}

interface FloatingSelectProps {
  value: string;
  options: FloatingSelectOption[];
  onSelect: (value: string) => void;
  /** 菜单的 listbox 无障碍名称。 */
  ariaLabel: string;
  /** 触发器样式类名（打开时自动追加 is-open）。 */
  triggerClassName: string;
  /** 触发器内容。 */
  triggerContent: ReactNode;
  triggerTitle?: string;
  /** 追加到菜单根节点的类名。 */
  menuClassName?: string;
  /** 追加到每个选项的类名。 */
  optionClassName?: string;
  /** 菜单最小宽度，缺省等于触发器宽度。 */
  minMenuWidth?: number;
  disabled?: boolean;
  /** 受控开合；传入时由外部控制，不传则内部自管。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function FloatingSelect({
  value,
  options,
  onSelect,
  ariaLabel,
  triggerClassName,
  triggerContent,
  triggerTitle,
  menuClassName,
  optionClassName,
  minMenuWidth = 0,
  disabled = false,
  open: openProp,
  onOpenChange,
}: FloatingSelectProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = openProp !== undefined;
  const open = isControlled ? openProp : uncontrolledOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );
  const [position, setPosition] = useState<FloatingMenuPosition | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();
  const optionIdAt = (index: number) => `${listboxId}-option-${index}`;

  const selectedIndex = options.findIndex((option) => option.value === value);
  const activeOption = activeIndex >= 0 && activeIndex < options.length ? options[activeIndex] : null;

  const updatePosition = useCallback(() => {
    const triggerElement = triggerRef.current;
    if (!triggerElement) return;
    setPosition(
      computeFloatingMenuPosition(
        triggerElement.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight },
        minMenuWidth,
      ),
    );
  }, [minMenuWidth]);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    updatePosition();
  }, [open, options.length, updatePosition]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
  }, [setOpen]);

  const openMenu = useCallback(() => {
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }, [selectedIndex, setOpen]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDownOutside = (event: MouseEvent) => {
      const targetNode = event.target;
      if (!(targetNode instanceof Node)) return;
      const clickedInsideTrigger = triggerRef.current?.contains(targetNode);
      const clickedInsideMenu = menuRef.current?.contains(targetNode);
      if (!clickedInsideTrigger && !clickedInsideMenu) {
        closeMenu();
      }
    };

    // 焦点可能在菜单外（如 Tab 移走），Esc 用文档级监听兜底。
    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
      }
    };

    const handleViewportChange = () => {
      updatePosition();
    };

    document.addEventListener('mousedown', handlePointerDownOutside);
    document.addEventListener('keydown', handleEscapeKey);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDownOutside);
      document.removeEventListener('keydown', handleEscapeKey);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open, closeMenu, updatePosition]);

  // 选中项滚进可视区，避免长列表键盘导航时高亮跑出菜单。
  useEffect(() => {
    if (!open) return;
    const activeElement = menuRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeElement?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const selectOption = useCallback(
    (nextValue: string) => {
      onSelect(nextValue);
      closeMenu();
      triggerRef.current?.focus();
    },
    [onSelect, closeMenu],
  );

  const toggleMenu = () => {
    if (disabled) return;
    if (open) {
      closeMenu();
      return;
    }
    openMenu();
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((previous) => {
        const startIndex = previous < 0 ? (selectedIndex >= 0 ? selectedIndex : 0) : previous + delta;
        return Math.max(0, Math.min(options.length - 1, startIndex));
      });
      return;
    }

    if (open && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      setActiveIndex(event.key === 'Home' ? 0 : options.length - 1);
      return;
    }

    if (open && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (activeOption) {
        selectOption(activeOption.value);
      } else {
        closeMenu();
      }
      return;
    }

    if (open && event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
    }
  };

  const menu =
    open && position
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            className={['floating-select-menu', menuClassName].filter(Boolean).join(' ')}
            style={{
              position: 'fixed',
              left: `${position.left}px`,
              width: `${position.width}px`,
              maxHeight: `${position.maxHeight}px`,
              // 向上翻转时用 bottom 锚定，菜单始终紧贴触发器；向下展开时用 top 锚定。
              ...(position.placement === 'top'
                ? { bottom: `${position.bottom ?? MENU_VIEWPORT_PADDING_PX}px` }
                : { top: `${position.top}px` }),
            }}
          >
            {options.map((option, index) => {
              const isSelected = option.value === value;
              const isActive = index === activeIndex;
              return (
                <button
                  key={option.value}
                  id={optionIdAt(index)}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-active={isActive ? 'true' : undefined}
                  className={[
                    'floating-select-option',
                    isActive ? 'is-active' : '',
                    isSelected ? 'is-selected' : '',
                    optionClassName ?? '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => selectOption(option.value)}
                >
                  {option.content ?? option.label}
                </button>
              );
            })}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${triggerClassName}${open ? ' is-open' : ''}`}
        disabled={disabled}
        title={triggerTitle}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? optionIdAt(activeIndex) : undefined}
        onClick={toggleMenu}
        onKeyDown={handleTriggerKeyDown}
      >
        {triggerContent}
      </button>
      {menu}
    </>
  );
}
