import type { ExcelOrientation, ExcelScaleMode } from '../domain/printSettings';
import type { SystemPrinter } from '../shared/contracts/printer';
import type { PrintBatchRequest, PrintBatchResult } from '../shared/contracts/printJob';

interface TauriWindow {
  __TAURI_INTERNALS__?: unknown;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as TauriWindow).__TAURI_INTERNALS__);
}

async function invokeCommand<TResponse>(
  commandName: string,
  args?: Record<string, unknown>,
): Promise<TResponse> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<TResponse>(commandName, args);
}

export async function listSystemPrinters(): Promise<SystemPrinter[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invokeCommand<SystemPrinter[]>('list_system_printers');
}

export async function pickFiles(): Promise<string[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invokeCommand<string[]>('pick_files');
}

export async function pickFolderFiles(): Promise<string[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invokeCommand<string[]>('pick_folder_files');
}

export async function runPrintBatch(request: PrintBatchRequest): Promise<PrintBatchResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前不在桌面运行时中，无法执行真实打印');
  }
  return invokeCommand<PrintBatchResult>('run_print_batch', { request });
}

export type PrintBatchProgressKind =
  | 'started'
  | 'finished'
  | 'timed_out'
  | 'paused'
  | 'resumed'
  | 'cancelled';

export interface PrintBatchProgress {
  kind: PrintBatchProgressKind;
  queueItemId?: string | null;
  status?: string | null;
  message?: string | null;
  completed?: number | null;
  total?: number | null;
  timeoutSecs?: number | null;
}

export async function pausePrintBatch(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeCommand<void>('pause_print_batch');
}

export async function resumePrintBatch(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeCommand<void>('resume_print_batch');
}

export async function cancelPrintBatch(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeCommand<void>('cancel_print_batch');
}

export function subscribePrintBatchProgress(
  onProgress: (progress: PrintBatchProgress) => void,
): () => void {
  if (!isTauriRuntime()) {
    return () => undefined;
  }

  let disposed = false;
  let unlisten: (() => void) | undefined;

  void import('@tauri-apps/api/event').then(({ listen }) => {
    if (disposed) {
      return;
    }
    void listen<PrintBatchProgress>('print-batch-progress', (event) => {
      if (event.payload) {
        onProgress(event.payload);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
        return;
      }
      unlisten = stop;
    });
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}

export interface DocumentProbeResult {
  page_count?: number | null;
  page_range_supported?: boolean | null;
}

export interface DocumentProbeInfo {
  pageCount: number | null;
  /** `false` 表示只有 WinRT 给出页数，页码提取不可用。 */
  pageRangeSupported: boolean | null;
}

/** 与后端 `pdf_load.rs` 一致的 PDF 密码错误标记。 */
export const PDF_PASSWORD_REQUIRED = 'PDF_PASSWORD_REQUIRED';
export const PDF_PASSWORD_INVALID = 'PDF_PASSWORD_INVALID';

export type PdfPasswordErrorKind = 'required' | 'invalid';

/** 识别错误是否为「需要打开密码 / 密码错误」，其余错误返回 null。 */
export function pdfPasswordErrorKind(message: string): PdfPasswordErrorKind | null {
  if (message.startsWith(PDF_PASSWORD_REQUIRED)) return 'required';
  if (message.startsWith(PDF_PASSWORD_INVALID)) return 'invalid';
  return null;
}

/** 去掉内部错误标记，得到适合直接展示给用户的文案。 */
export function pdfErrorMessage(message: string): string {
  for (const marker of [PDF_PASSWORD_REQUIRED, PDF_PASSWORD_INVALID]) {
    if (message.startsWith(marker)) {
      return message.slice(marker.length).replace(/^[:：\s]+/, '');
    }
  }
  return message;
}

/** Tauri 命令失败时 reject 的是字符串，这里统一成可比较的文案。 */
export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return String(error);
}

export async function probeDocumentInfo(
  path: string,
  password?: string,
): Promise<DocumentProbeInfo> {
  if (!isTauriRuntime()) {
    return { pageCount: null, pageRangeSupported: null };
  }
  try {
    const res = await invokeCommand<DocumentProbeResult>('probe_document_info', {
      path,
      password: password ?? null,
    });
    return {
      pageCount: res.page_count ?? null,
      pageRangeSupported: res.page_range_supported ?? null,
    };
  } catch (error) {
    const message = toErrorMessage(error);
    // 密码问题必须让调用方感知（弹密码框）；其它解析失败保持「待测」。
    if (pdfPasswordErrorKind(message)) {
      throw new Error(message);
    }
    return { pageCount: null, pageRangeSupported: null };
  }
}

export interface FileTimeStamp {
  modifiedAt: number | null;
  createdAt: number | null;
}

interface FileTimeInfoResult {
  path: string;
  modified_at?: number | null;
  created_at?: number | null;
}

/** 批量读取文件的修改时间与创建时间（毫秒时间戳），用于队列排序。 */
export async function probeFileTimes(paths: string[]): Promise<Record<string, FileTimeStamp>> {
  const times: Record<string, FileTimeStamp> = {};
  if (!isTauriRuntime() || paths.length === 0) {
    return times;
  }
  try {
    const results = await invokeCommand<FileTimeInfoResult[]>('probe_file_times', { paths });
    for (const item of results ?? []) {
      times[item.path] = {
        modifiedAt: item.modified_at ?? null,
        createdAt: item.created_at ?? null,
      };
    }
  } catch {
    // 读取时间失败时保持未知，排序会把它们放在末尾，不影响打印。
  }
  return times;
}

export interface PreparedDocumentPreview {
  pdfPath: string;
  pageCount: number;
}

export interface RenderedDocumentPreviewPage {
  pageNumber: number;
  width: number;
  height: number;
  pngBase64: string;
}

export interface ExcelPreviewOptionsPayload {
  scaleMode: ExcelScaleMode;
  orientation: ExcelOrientation;
}

/**
 * Prepare a PDF-backed preview. Office files are converted on demand and unchanged
 * conversions may be reused from the native process cache. Temporary files stay in
 * the OS temp directory; closing the UI cancels further requests, not the print job.
 */
export async function prepareDocumentPreview(
  path: string,
  excelOptions?: ExcelPreviewOptionsPayload,
  password?: string,
): Promise<PreparedDocumentPreview> {
  if (!isTauriRuntime()) {
    throw new Error('逐页预览需要在桌面应用中运行');
  }
  const args: Record<string, unknown> = { path };
  if (excelOptions) {
    args.excelOptions = excelOptions;
  }
  if (password) {
    args.password = password;
  }
  return invokeCommand<PreparedDocumentPreview>('prepare_document_preview', args);
}

/**
 * Render one 1-based physical page from PreparedDocumentPreview.pdfPath.
 * maxEdge is the longest output edge in pixels (native range 64–2048).
 * pngBase64 contains raw Base64 without a data-URL prefix.
 */
export async function renderDocumentPreviewPage(
  pdfPath: string,
  pageNumber: number,
  maxEdge = 240,
  password?: string,
): Promise<RenderedDocumentPreviewPage> {
  if (!isTauriRuntime()) {
    throw new Error('逐页预览需要在桌面应用中运行');
  }
  return invokeCommand<RenderedDocumentPreviewPage>('render_document_preview_page', {
    path: pdfPath,
    pageNumber,
    maxEdge,
    password: password ?? null,
  });
}


export interface ProxyConfigPayload {
  useSystemProxy: boolean;
  customProxyUrl?: string;
  username?: string;
  password?: string;
}

export interface UpdateCheckResult {
  available: boolean;
  version?: string;
  body?: string;
  downloadUrl?: string;
  downloadSize?: number;
}

export async function checkForAppUpdate(
  proxy?: ProxyConfigPayload,
): Promise<UpdateCheckResult> {
  if (!isTauriRuntime()) {
    return { available: false };
  }
  return invokeCommand<UpdateCheckResult>('check_for_app_update', { proxy: proxy ?? null });
}

export interface UpdateDownloadProgress {
  percent: number;
  downloaded: number;
  total: number;
}

export async function downloadAndInstallUpdate(
  downloadUrl: string,
  proxy?: ProxyConfigPayload,
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('当前不在桌面运行时中，无法下载更新');
  }
  return invokeCommand<string>('download_and_install_update', {
    downloadUrl,
    proxy: proxy ?? null,
  });
}

export async function openReleasePage(): Promise<void> {
  if (!isTauriRuntime()) {
    window.open('https://github.com/ws1993/PrintAssist/releases/latest', '_blank');
    return;
  }
  await invokeCommand('open_release_page');
}

/** 在系统默认浏览器打开「关于」页等外部链接（Rust 侧按域名白名单校验）。 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  await invokeCommand<void>('open_external_url', { url });
}

export function subscribeUpdateDownloadProgress(
  onProgress: (progress: UpdateDownloadProgress) => void,
): () => void {
  if (!isTauriRuntime()) {
    return () => undefined;
  }

  let disposed = false;
  let unlisten: (() => void) | undefined;

  void import('@tauri-apps/api/event').then(({ listen }) => {
    if (disposed) {
      return;
    }
    void listen<UpdateDownloadProgress>('update-download-progress', (event) => {
      onProgress(event.payload);
    }).then((stop) => {
      if (disposed) {
        stop();
        return;
      }
      unlisten = stop;
    });
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}

export function subscribeIncomingFiles(
  onFiles: (paths: string[]) => void,
): () => void {
  if (!isTauriRuntime()) {
    return () => undefined;
  }

  let disposed = false;
  let unlisten: (() => void) | undefined;

  void import('@tauri-apps/api/event').then(({ listen }) => {
    if (disposed) {
      return;
    }
    void listen<string[]>('files-added', (event) => {
      onFiles(event.payload ?? []);
    }).then((stop) => {
      if (disposed) {
        stop();
        return;
      }
      unlisten = stop;
    });
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}

/**
 * Tauri 2 桌面拖放：通过原生 onDragDropEvent 获取本地路径。
 * HTML5 DataTransfer.File.path 在 WebView2 中不可用，不能作为桌面路径来源。
 */
export function subscribeNativeDragDrop(handlers: {
  onHoverChange?: (active: boolean) => void;
  onDrop?: (paths: string[]) => void;
}): () => void {
  if (!isTauriRuntime()) {
    return () => undefined;
  }

  let disposed = false;
  let unlisten: (() => void) | undefined;

  void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) => {
    if (disposed) {
      return;
    }
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        switch (event.payload.type) {
          case 'enter':
          case 'over':
            handlers.onHoverChange?.(true);
            break;
          case 'leave':
            handlers.onHoverChange?.(false);
            break;
          case 'drop':
            handlers.onHoverChange?.(false);
            handlers.onDrop?.(event.payload.paths ?? []);
            break;
          default:
            break;
        }
      })
      .then((stop) => {
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      });
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** 将拖入的文件/文件夹路径展开为可打印文件列表（与右键/文件夹选择一致）。 */
export async function expandFilePaths(paths: string[]): Promise<string[]> {
  if (!isTauriRuntime() || paths.length === 0) {
    return paths;
  }
  return invokeCommand<string[]>('expand_file_paths', { paths });
}

/** 本地日志状态：保留时长档位、当前占用与日志目录。 */
export interface LogStatus {
  retentionDays: number;
  retentionOptions: number[];
  totalBytes: number;
  maxTotalBytes: number;
  maxFileBytes: number;
  fileCount: number;
  directory: string;
}

export interface LogEntryPayload {
  level: 'info' | 'warn' | 'error';
  category: string;
  message: string;
  detail?: string;
}

/** 前端批量上报日志；日志未初始化或写入失败都不影响业务。 */
export async function appendLogEntries(entries: LogEntryPayload[]): Promise<void> {
  if (!isTauriRuntime() || entries.length === 0) {
    return;
  }
  await invokeCommand<void>('append_log_entries', { entries });
}

/** 读取日志状态；浏览器预览（非 Tauri 运行时）返回 null。 */
export async function getLogStatus(): Promise<LogStatus | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invokeCommand<LogStatus>('get_log_status');
}

export interface McpStatus {
  running: boolean;
  enabled: boolean;
  port: number;
  defaultPort: number;
  portOverriddenByEnv: boolean;
  endpoint: string;
  healthEndpoint: string;
  startedAt: number | null;
  lastError?: string;
}

/** 读取内置 MCP 服务状态；浏览器预览（非 Tauri 运行时）返回 null。 */
export async function getMcpStatus(): Promise<McpStatus | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invokeCommand<McpStatus>('get_mcp_status');
}

/** 启动内置 MCP 服务并持久化开启状态。 */
export async function startMcpServer(): Promise<McpStatus> {
  if (!isTauriRuntime()) {
    throw new Error('当前不在桌面运行时中，无法启动 MCP 服务');
  }
  return invokeCommand<McpStatus>('start_mcp_server');
}

/** 停止内置 MCP 服务并持久化关闭状态。 */
export async function stopMcpServer(): Promise<McpStatus> {
  if (!isTauriRuntime()) {
    throw new Error('当前不在桌面运行时中，无法停止 MCP 服务');
  }
  return invokeCommand<McpStatus>('stop_mcp_server');
}

/** 修改内置 MCP 监听端口并持久化；若服务运行中会立即重启到新端口。 */
export async function setMcpPort(port: number): Promise<McpStatus> {
  if (!isTauriRuntime()) {
    throw new Error('当前不在桌面运行时中，无法修改 MCP 端口');
  }
  return invokeCommand<McpStatus>('set_mcp_port', { port });
}

/** 设置日志保留时长（14 / 30 / 90 / 180 天），返回更新后的状态。 */
export async function setLogRetentionDays(days: number): Promise<LogStatus> {
  if (!isTauriRuntime()) {
    throw new Error('当前不在桌面运行时中，无法修改日志设置');
  }
  return invokeCommand<LogStatus>('set_log_retention_days', { days });
}

/** 弹出保存对话框导出日志包（zip）；用户取消时返回 null。 */
export async function exportLogBundle(): Promise<string | null> {
  if (!isTauriRuntime()) {
    throw new Error('当前不在桌面运行时中，无法导出日志包');
  }
  return invokeCommand<string | null>('export_log_bundle');
}

export { isTauriRuntime };
