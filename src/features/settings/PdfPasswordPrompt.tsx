import { Input, Modal, Typography } from 'antd';
import { createContext, useCallback, useContext, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export interface PdfPasswordRequest {
  /** 文件名，用于提示用户正在解锁哪份文档。 */
  fileName: string;
  /** `invalid` 表示上一次输入的密码不正确；`required` 表示文件受密码保护。 */
  kind: 'required' | 'invalid';
  /** 上一次失败时的可读原因（通常来自后端错误文案）。 */
  reason?: string;
}

export type PdfPasswordRequester = (request: PdfPasswordRequest) => Promise<string | null>;

const PdfPasswordContext = createContext<PdfPasswordRequester | null>(null);

/** 未挂载 Provider（例如单元测试或浏览器预览）时的兜底：视为用户取消输入。 */
const cancelledRequester: PdfPasswordRequester = () => Promise.resolve(null);

/** 在任意子组件里请求用户输入 PDF 打开密码；用户取消时返回 null。 */
export function usePdfPasswordPrompt(): PdfPasswordRequester {
  return useContext(PdfPasswordContext) ?? cancelledRequester;
}

interface PendingRequest {
  request: PdfPasswordRequest;
  resolve: (value: string | null) => void;
}

/**
 * 全局 PDF 密码输入弹窗。多个文件同时需要密码时按请求顺序逐个询问；
 * 密码只回传给调用方保存在队列条目内存中，不写入本地存储、日志或磁盘。
 */
export function PdfPasswordPromptProvider({ children }: { children: ReactNode }) {
  const queueRef = useRef<PendingRequest[]>([]);
  const currentRef = useRef<PendingRequest | null>(null);
  const [current, setCurrent] = useState<PendingRequest | null>(null);
  const [password, setPassword] = useState('');

  const showNext = useCallback(() => {
    const next = queueRef.current.shift() ?? null;
    currentRef.current = next;
    setCurrent(next);
    setPassword('');
  }, []);

  const requestPassword = useCallback<PdfPasswordRequester>(
    (request) =>
      new Promise<string | null>((resolve) => {
        queueRef.current.push({ request, resolve });
        if (!currentRef.current) showNext();
      }),
    [showNext],
  );

  const settle = useCallback(
    (value: string | null) => {
      const active = currentRef.current;
      currentRef.current = null;
      active?.resolve(value);
      showNext();
    },
    [showNext],
  );

  const canSubmit = password.trim().length > 0;

  return (
    <PdfPasswordContext.Provider value={requestPassword}>
      {children}
      <Modal
        open={current !== null}
        title="需要打开密码"
        okText="确定"
        cancelText="取消"
        width={440}
        destroyOnHidden
        okButtonProps={{ disabled: !canSubmit }}
        onOk={() => {
          if (canSubmit) settle(password);
        }}
        onCancel={() => settle(null)}
      >
        <div className="pdf-password-dialog">
          <Typography.Text className="pdf-password-summary">
            {current
              ? `「${current.request.fileName}」受打开密码保护，请输入密码后继续预览与打印。`
              : ''}
          </Typography.Text>
          {current?.request.kind === 'invalid' && (
            <Typography.Text type="danger" className="pdf-password-error">
              {current.request.reason || '密码不正确，请重新输入'}
            </Typography.Text>
          )}
          <Input.Password
            autoFocus
            className="pdf-password-input"
            placeholder="PDF 打开密码"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            onPressEnter={() => {
              if (canSubmit) settle(password);
            }}
          />
          <Typography.Text type="secondary" className="pdf-password-hint">
            密码仅保存在本次运行内存中，用于预览与打印该文件，关闭应用后即清除。
          </Typography.Text>
        </div>
      </Modal>
    </PdfPasswordContext.Provider>
  );
}
