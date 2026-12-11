export type CapabilitySupport = 'supported' | 'unsupported' | 'unknown';

export type PrinterOperationalState = 'ready' | 'offline' | 'error' | 'unknown';

export interface PrinterCapability {
  support: CapabilitySupport;
  source: 'driver' | 'system' | 'unavailable';
  detail?: string;
}

/** 驱动报告的一个进纸盒，code 对应 DEVMODE dmDefaultSource */
export interface PaperSource {
  code: number;
  /** 驱动返回的本地化名称，原样展示，不做常量映射 */
  name: string;
}

export interface SystemPrinter {
  name: string;
  portName: string | null;
  isDefault: boolean;
  state: PrinterOperationalState;
  statusCode: number;
  color: PrinterCapability;
  duplex: PrinterCapability;
  /** 驱动报告的进纸盒；驱动不上报时为空数组 */
  paperSources: PaperSource[];
  error?: string;
}
