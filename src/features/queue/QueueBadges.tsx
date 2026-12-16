import { Check, Loader2, Minus, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Tooltip } from 'antd';
import type { QueueItem } from '../../domain/queueTypes';

export interface QueueCheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: (nextChecked: boolean, shiftKey: boolean) => void;
}

/** 2.0 统一圆角矢量复选框：保留原生无障碍与键盘能力，同时支持全选框半选态。 */
export function QueueCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  ariaLabel,
  onToggle,
}: QueueCheckboxProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const shiftKeyRef = useRef(false);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate && !checked;
    }
  }, [checked, indeterminate]);

  return (
    <label
      className={`ui-checkbox ${checked ? 'is-checked' : ''} ${
        indeterminate && !checked ? 'is-indeterminate' : ''
      } ${disabled ? 'is-disabled' : ''}`}
      onClick={(event: ReactMouseEvent<HTMLLabelElement>) => {
        shiftKeyRef.current = event.shiftKey;
        event.stopPropagation();
      }}
    >
      <input
        ref={inputRef}
        type="checkbox"
        className="ui-checkbox-native"
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          const withShift = shiftKeyRef.current;
          shiftKeyRef.current = false;
          onToggle(event.target.checked, withShift);
        }}
      />
      <span className="ui-checkbox-box" aria-hidden="true">
        {checked ? (
          <Check size={11} strokeWidth={3} />
        ) : indeterminate ? (
          <Minus size={11} strokeWidth={3} />
        ) : null}
      </span>
    </label>
  );
}

export function getKindInfo(kind: QueueItem['kind']) {
  switch (kind) {
    case 'pdf':
      return { className: 'file-type-pdf', text: 'PDF' };
    case 'excel':
      return { className: 'file-type-excel', text: 'XLSX' };
    case 'word':
      return { className: 'file-type-word', text: 'DOC' };
    case 'powerpoint':
      return { className: 'file-type-ppt', text: 'PPT' };
    case 'image':
      return { className: 'file-type-img', text: 'IMG' };
    case 'text':
      return { className: 'file-type-txt', text: 'TXT' };
    // Markdown 与纯文本共用中性徽章配色，只用文案区分类型。
    case 'markdown':
      return { className: 'file-type-txt', text: 'MD' };
    default:
      return { className: 'file-type-txt', text: 'FILE' };
  }
}

export function renderStatusBadge(status: QueueItem['status'], errorMessage?: string) {
  if (status === 'printing') {
    return (
      <span className="status-badge status-printing">
        <Loader2 size={12} className="spin" /> 正在打印
      </span>
    );
  }
  if (status === 'succeeded') {
    return (
      <span className="status-badge status-success">
        <Check size={12} /> 打印成功
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <div className="status-cell">
        <span className="status-badge status-failed">
          <X size={12} /> 打印失败
        </span>
        {errorMessage && (
          <Tooltip title={errorMessage} placement="topLeft">
            <span className="error-msg">{errorMessage}</span>
          </Tooltip>
        )}
      </div>
    );
  }
  if (status === 'analyzing') {
    return (
      <span className="status-badge status-analyzing">
        <Loader2 size={12} className="spin" /> 页面分析中
      </span>
    );
  }
  if (status === 'skipped') {
    return <span className="status-badge status-ready">已跳过</span>;
  }
  return <span className="status-badge status-ready">待打印</span>;
}
