import type {
  ColorMode,
  ExcelOrientation,
  ExcelScaleMode,
  FlipMode,
  PageScaleMode,
  PptLayout,
  SidesMode,
} from '../../domain/printSettings';

export interface ResolvedPrintSettingsPayload {
  printerName: string;
  colorMode: ColorMode;
  sidesMode: SidesMode;
  flipMode: FlipMode;
  copies: number;
  pageRangeMode: 'all' | 'custom';
  pageRangeExpression: string;
  /** 纸盒编号；null 表示不干预，沿用驱动默认 */
  paperSource: number | null;
  /** 纸张缩放模式（fit / actual / shrink） */
  pageScaleMode: PageScaleMode;
  /** Excel 源文档缩放（original / fitSheet / fitAllColumns / fitAllRows） */
  excelScaleMode: ExcelScaleMode;
  /** Excel 源文档方向（original / landscape / portrait） */
  excelOrientation: ExcelOrientation;
  /** PowerPoint 讲义版面（slides / twoPerPage） */
  pptLayout: PptLayout;
}

export interface PrintQueueItemPayload {
  queueItemId: string;
  path: string;
  fileName: string;
  settings: ResolvedPrintSettingsPayload;
  allowAssociationFallback: boolean;
  /** 加密 PDF 的打开密码（仅随本次请求在内存中传递，不落盘）。 */
  password?: string;
}

export interface PrintBatchRequest {
  items: PrintQueueItemPayload[];
}

export interface PrintBatchResultItem {
  queueItemId: string;
  path: string;
  fileName: string;
  status: 'succeeded' | 'failed' | 'skipped';
  message?: string;
}

export interface PrintBatchResult {
  succeeded: number;
  failed: number;
  skipped: number;
  results: PrintBatchResultItem[];
}
