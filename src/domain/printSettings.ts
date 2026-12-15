import type { PaperSource, SystemPrinter } from '../shared/contracts/printer';
import type { PaperSourceLabelMap } from './paperSourceLabels';
import { parsePageRangeExpression, type PageRangeInput } from './pageRange';


export type ColorMode = 'color' | 'monochrome';
export type SidesMode = 'simplex' | 'duplex';
export type FlipMode = 'longEdge' | 'shortEdge';
export type PageScaleMode = 'fit' | 'actual' | 'shrink';
export type ExcelScaleMode = 'original' | 'fitSheet' | 'fitAllColumns' | 'fitAllRows';
export type ExcelOrientation = 'original' | 'landscape' | 'portrait';
export type PptLayout = 'slides' | 'twoPerPage';

export interface PrintSettings {
  printerName: string;
  colorMode: ColorMode;
  sidesMode: SidesMode;
  flipMode: FlipMode;
  copies: number;
  pageRange: PageRangeInput;
  /** 选中的纸盒编号；null 表示不干预，沿用驱动默认 */
  paperSource: number | null;
  /** 纸张缩放模式（默认 fit 适合页面） */
  pageScaleMode: PageScaleMode;
}

export interface FileSettingsOverride {
  colorMode?: ColorMode;
  sidesMode?: SidesMode;
  flipMode?: FlipMode;
  copies?: number;
  pageRange?: PageRangeInput;
  /** null 表示显式改回「随打印机默认」 */
  paperSource?: number | null;
  pageScaleMode?: PageScaleMode;
  /** Excel 源文档级缩放（仅 excel 类型生效） */
  excelScaleMode?: ExcelScaleMode;
  /** Excel 源文档级方向（仅 excel 类型生效） */
  excelOrientation?: ExcelOrientation;
  /** PowerPoint 讲义版面（仅 ppt 类型生效） */
  pptLayout?: PptLayout;
}

export function createDefaultGlobalSettings(printerName = ''): PrintSettings {
  return {
    printerName,
    colorMode: 'monochrome',
    sidesMode: 'duplex',
    flipMode: 'longEdge',
    copies: 1,
    pageRange: {
      mode: 'all',
      expression: '',
    },
    paperSource: null,
    pageScaleMode: 'fit',
  };
}

/** localStorage 键：公共打印设置的持久化位置。 */
export const GLOBAL_SETTINGS_STORAGE_KEY = 'printSettings';

const COLOR_MODES: readonly ColorMode[] = ['color', 'monochrome'];
const SIDES_MODES: readonly SidesMode[] = ['simplex', 'duplex'];
const FLIP_MODES: readonly FlipMode[] = ['longEdge', 'shortEdge'];
const PAGE_SCALE_MODES: readonly PageScaleMode[] = ['fit', 'actual', 'shrink'];
const MIN_COPIES = 1;
const MAX_COPIES = 999;

/**
 * 把本地存储里的未知数据还原成合法的公共设置。
 *
 * 逐字段校验：任一字段缺失或非法时回退到 `fallback` 的对应值，
 * 避免旧版本残留或被手工改坏的 JSON 污染整份设置。
 */
export function parseStoredGlobalSettings(
  raw: string | null,
  fallback: PrintSettings,
): PrintSettings {
  if (!raw) return fallback;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== 'object') return fallback;

  const record = parsed as Record<string, unknown>;
  const pageRangeRecord =
    record.pageRange && typeof record.pageRange === 'object'
      ? (record.pageRange as Record<string, unknown>)
      : null;
  const copies = record.copies;

  return {
    printerName:
      typeof record.printerName === 'string' ? record.printerName : fallback.printerName,
    colorMode: COLOR_MODES.includes(record.colorMode as ColorMode)
      ? (record.colorMode as ColorMode)
      : fallback.colorMode,
    sidesMode: SIDES_MODES.includes(record.sidesMode as SidesMode)
      ? (record.sidesMode as SidesMode)
      : fallback.sidesMode,
    flipMode: FLIP_MODES.includes(record.flipMode as FlipMode)
      ? (record.flipMode as FlipMode)
      : fallback.flipMode,
    copies:
      typeof copies === 'number' &&
      Number.isInteger(copies) &&
      copies >= MIN_COPIES &&
      copies <= MAX_COPIES
        ? copies
        : fallback.copies,
    pageRange: {
      mode:
        pageRangeRecord?.mode === 'custom' || pageRangeRecord?.mode === 'all'
          ? pageRangeRecord.mode
          : fallback.pageRange.mode,
      expression:
        typeof pageRangeRecord?.expression === 'string'
          ? pageRangeRecord.expression
          : fallback.pageRange.expression,
    },
    paperSource: parsePaperSource(record.paperSource, fallback.paperSource),
    pageScaleMode: PAGE_SCALE_MODES.includes(record.pageScaleMode as PageScaleMode)
      ? (record.pageScaleMode as PageScaleMode)
      : fallback.pageScaleMode,
  };
}

export function mergePrintSettings(
  globalSettings: PrintSettings,
  fileOverride: FileSettingsOverride = {},
): PrintSettings {
  return {
    printerName: globalSettings.printerName,
    colorMode: fileOverride.colorMode ?? globalSettings.colorMode,
    sidesMode: fileOverride.sidesMode ?? globalSettings.sidesMode,
    flipMode: fileOverride.flipMode ?? globalSettings.flipMode,
    copies: fileOverride.copies ?? globalSettings.copies,
    pageRange: fileOverride.pageRange ?? globalSettings.pageRange,
    paperSource:
      fileOverride.paperSource !== undefined
        ? fileOverride.paperSource
        : globalSettings.paperSource,
    pageScaleMode: fileOverride.pageScaleMode ?? globalSettings.pageScaleMode,
  };
}

export function hasFileOverride(fileOverride: FileSettingsOverride): boolean {
  return Object.keys(fileOverride).length > 0;
}

/**
 * 文件类型是否能让双面真正下发到打印机。
 *
 * 文本文件走系统关联程序（`printto`）打印，DEVMODE 由关联程序持有，应用无法强制双面；
 * 未识别类型本就无法打印，同样按不支持处理。未提供 kind 时按可双面处理，
 * 与既有行为保持一致。
 */
export function supportsDuplexForKind(kind?: string): boolean {
  return kind !== 'text' && kind !== 'unknown';
}

export interface DuplexAvailability {
  enabled: boolean;
  reason?: string;
}

/**
 * 双面可用性 = 打印机能力 且 文件类型可下发。
 * 用于让界面按实际情况展示，而不是显示一个不会生效的“双面”。
 */
export function resolveDuplexAvailability(options: {
  printerDuplexEnabled: boolean;
  kind?: string;
}): DuplexAvailability {
  if (!options.printerDuplexEnabled) {
    return { enabled: false, reason: '当前打印机不支持双面' };
  }
  if (!supportsDuplexForKind(options.kind)) {
    return {
      enabled: false,
      reason: '文本文件由系统关联程序打印，无法强制双面，将按单面输出',
    };
  }
  return { enabled: true };
}

/**
 * 实际会送达打印机的单双面模式：能力不可用时一律按单面计。
 */
export function effectiveSidesMode(
  sidesMode: SidesMode,
  duplex: DuplexAvailability,
): SidesMode {
  return duplex.enabled ? sidesMode : 'simplex';
}

export interface SettingAvailability {
  colorEnabled: boolean;
  duplexEnabled: boolean;
  flipEnabled: boolean;
  printEnabled: boolean;
  reasons: string[];
}

export function evaluateSettingAvailability(
  printer: SystemPrinter | undefined,
): SettingAvailability {
  if (!printer) {
    return {
      colorEnabled: false,
      duplexEnabled: false,
      flipEnabled: false,
      printEnabled: false,
      reasons: ['尚未选择打印机'],
    };
  }

  const reasons: string[] = [];
  const colorEnabled = printer.color.support === 'supported';
  const duplexEnabled = printer.duplex.support === 'supported';
  const flipEnabled = duplexEnabled;
  const printEnabled = printer.state !== 'offline' && printer.state !== 'error';

  if (printer.state === 'offline') {
    reasons.push('打印机离线');
  } else if (printer.state === 'error') {
    reasons.push('打印机处于错误状态');
  }

  if (printer.color.support === 'unsupported') {
    reasons.push('当前打印机不支持彩色');
  } else if (printer.color.support === 'unknown') {
    reasons.push(printer.color.detail ?? '彩色能力未知');
  }

  if (printer.duplex.support === 'unsupported') {
    reasons.push('当前打印机不支持双面');
  } else if (printer.duplex.support === 'unknown') {
    reasons.push(printer.duplex.detail ?? '双面能力未知');
  }

  if (printer.error) {
    reasons.push(printer.error);
  }

  return {
    colorEnabled,
    duplexEnabled,
    flipEnabled,
    printEnabled,
    reasons,
  };
}

export function sanitizeSettingsForPrinter(
  settings: PrintSettings,
  printer: SystemPrinter | undefined,
): PrintSettings {
  const availability = evaluateSettingAvailability(printer);
  const nextSettings = { ...settings };

  if (!availability.colorEnabled && nextSettings.colorMode === 'color') {
    nextSettings.colorMode = 'monochrome';
  }

  if (!availability.duplexEnabled && nextSettings.sidesMode === 'duplex') {
    nextSettings.sidesMode = 'simplex';
  }

  // 换打印机后旧编号在新驱动里可能指向别的纸盒，直接清空；
  // 驱动自带的自动项等价于「跟随打印机默认」，也回落成 null，别把不在菜单里的编号存下来。
  if (printer && nextSettings.paperSource !== null) {
    const exists = printer.paperSources.some(
      (source) => source.code === nextSettings.paperSource,
    );
    const isAutomatic =
      findAutomaticPaperSource(printer)?.code === nextSettings.paperSource;
    if (!exists || isAutomatic) {
      nextSettings.paperSource = null;
    }
  }

  return nextSettings;
}

export interface BatchMetrics {
  totalFiles: number;
  totalPages: number;
  totalSheets: number;
  savedSheets: number;
  savingPercentage: number;
  colorFilesCount: number;
  monochromeFilesCount: number;
  /** 页数尚未探测出来的文档数（如未转换预览的 Office 文档），用于界面如实标注“+ 待测”。 */
  unknownPageFilesCount: number;
}

/**
 * Calculates overall batch pages, physical sheet consumption, and paper savings.
 * Accounts for custom page ranges, PPT 2-up handout layout, and hardware duplexing.
 */
export function calculateBatchMetrics(
  items: Array<{
    pageCount: number | null;
    override?: FileSettingsOverride;
    kind?: string;
  }>,
  globalSettings: PrintSettings,
  printerDuplexEnabled = true,
): BatchMetrics {
  let totalPages = 0;
  let totalSheets = 0;
  let colorFilesCount = 0;
  let monochromeFilesCount = 0;
  let unknownPageFilesCount = 0;

  for (const item of items) {
    const merged = mergePrintSettings(globalSettings, item.override);
    if (merged.colorMode === 'color') {
      colorFilesCount += 1;
    } else {
      monochromeFilesCount += 1;
    }

    const hasKnownPageCount = Boolean(item.pageCount && item.pageCount > 0);
    let itemPages = hasKnownPageCount ? (item.pageCount as number) : 0;
    let resolvedViaCustomRange = false;

    if (merged.pageRange.mode === 'custom' && merged.pageRange.expression.trim()) {
      const parsed = parsePageRangeExpression(
        merged.pageRange.expression,
        hasKnownPageCount ? (item.pageCount as number) : undefined,
      );
      if (parsed.ok) {
        itemPages = parsed.pages.length;
        resolvedViaCustomRange = true;
      }
    }

    if (!hasKnownPageCount && !resolvedViaCustomRange) {
      unknownPageFilesCount += 1;
      continue;
    }

    const copies = merged.copies > 0 ? merged.copies : 1;
    const pagesForThisItem = itemPages * copies;
    const isTwoPerPage =
      supportsPptLayout(item.kind) && item.override?.pptLayout === 'twoPerPage';
    const facesPerCopy = isTwoPerPage ? Math.ceil(itemPages / 2) : itemPages;
    const duplex = resolveDuplexAvailability({
      printerDuplexEnabled,
      kind: item.kind,
    });
    const sheetsPerCopy =
      effectiveSidesMode(merged.sidesMode, duplex) === 'duplex'
        ? Math.ceil(facesPerCopy / 2)
        : facesPerCopy;
    const sheetsForThisItem = sheetsPerCopy * copies;

    totalPages += pagesForThisItem;
    totalSheets += sheetsForThisItem;
  }

  const savedSheets = Math.max(0, totalPages - totalSheets);
  const savingPercentage =
    totalPages > 0 ? Math.round((savedSheets / totalPages) * 100) : 0;

  return {
    totalFiles: items.length,
    totalPages,
    totalSheets,
    savedSheets,
    savingPercentage,
    colorFilesCount,
    monochromeFilesCount,
    unknownPageFilesCount,
  };
}

/** 纸盒编号合法范围：驱动的 DMBIN 是无符号 16 位。 */
function parsePaperSource(value: unknown, fallbackValue: number | null): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffff) {
    return value;
  }
  return fallbackValue;
}

export interface PaperSourceAvailability {
  enabled: boolean;
  reason?: string;
}

/**
 * 纸盒可用性 = 驱动上报了纸盒 且 文件类型能下发。
 * 文本与未知类型走关联程序，DEVMODE 不在我们手里。
 */
export function resolvePaperSourceAvailability(options: {
  printer: SystemPrinter | undefined;
  kind?: string;
}): PaperSourceAvailability {
  if (!options.printer) {
    return { enabled: false, reason: '尚未选择打印机' };
  }
  if (options.printer.paperSources.length === 0) {
    return { enabled: false, reason: '当前打印机未上报纸盒' };
  }
  if (options.kind === 'text' || options.kind === 'unknown') {
    return { enabled: false, reason: '文本文件由关联程序打印，无法指定纸盒' };
  }
  return { enabled: true };
}

/** 未指定纸盒时的文案：不干预，交给打印机自己的设置。 */
export const FOLLOW_PRINTER_DEFAULT_LABEL = '跟随打印机默认';

/** 驱动条目名称是否表示「自动选择」：中文看“自动”，英文看 auto。 */
export function isAutomaticPaperSource(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return normalized.includes('自动') || normalized.includes('auto');
}

/** 驱动上报的自动进纸项；驱动没上报时 undefined。 */
export function findAutomaticPaperSource(
  printer: SystemPrinter | undefined,
): PaperSource | undefined {
  return printer?.paperSources.find((source) => isAutomaticPaperSource(source.name));
}

/** 驱动是否已上报自动项。 */
export function hasAutomaticPaperSource(printer: SystemPrinter | undefined): boolean {
  return findAutomaticPaperSource(printer) !== undefined;
}

export interface PaperSourceChoice {
  /** null 表示不干预（跟随打印机默认），始终是菜单第一项，也是缺省值。 */
  code: number | null;
  label: string;
}

/**
 * 下拉可选项。
 *
 * 驱动自带的自动项与「跟随打印机默认」是同一件事，合并成一项 null：
 * 菜单里只有一份「自动」，缺省值、选中态、可选项都落在同一个键上，
 * 不会再出现「菜单里没有它，却仍被选中」的错位。
 */
export function buildPaperSourceChoices(
  printer: SystemPrinter | undefined,
  labels: PaperSourceLabelMap = {},
): PaperSourceChoice[] {
  const sources = printer?.paperSources ?? [];
  if (sources.length === 0) return [];

  const automatic = findAutomaticPaperSource(printer);
  const manualChoices: PaperSourceChoice[] = sources
    .filter((source) => source !== automatic)
    .map((source) => ({
      code: source.code,
      label: formatPaperSourceName(source.name, labels[String(source.code)]),
    }));

  return [
    // 自动项不拼标注：它表示「由驱动挑」，没有固定纸型。
    { code: null, label: automatic?.name ?? FOLLOW_PRINTER_DEFAULT_LABEL },
    ...manualChoices,
  ];
}

/**
 * 把设置里的纸盒编号落到下拉项上：驱动自动项的编号（含旧版本存下的数据）一律回落到 null，
 * 保证控件当前值永远能在选项里找到对应项。
 */
export function resolvePaperSourceChoiceCode(
  printer: SystemPrinter | undefined,
  code: number | null,
): number | null {
  if (code === null) return null;
  const automatic = findAutomaticPaperSource(printer);
  return automatic && automatic.code === code ? null : code;
}

/** 纸盒名 + 用户自填标注；没填就只用驱动名。 */
export function formatPaperSourceName(name: string, customLabel?: string): string {
  const trimmed = customLabel?.trim();
  return trimmed ? `${name} · ${trimmed}` : name;
}

/** 把纸盒编号翻译成界面文案；编号失效时如实提示，不假装是自动。 */
export function describePaperSource(
  printer: SystemPrinter | undefined,
  code: number | null,
  labels: PaperSourceLabelMap = {},
): string {
  if (code === null) {
    // 驱动上报了自动项时直接用它自己的措辞，与下拉项文案保持一致。
    return findAutomaticPaperSource(printer)?.name ?? FOLLOW_PRINTER_DEFAULT_LABEL;
  }
  const match = printer?.paperSources.find((source) => source.code === code);
  return match
    ? formatPaperSourceName(match.name, labels[String(code)])
    : `纸盒已失效（${code}）`;
}

export interface PageScaleAvailability {
  enabled: boolean;
  reason?: string;
}

/**
 * 页面缩放模式可用性：
 * - PDF 与 Office 文档走 PDF 物理尺寸渲染链路，可精确执行 1:1 实际大小 / 仅缩小；
 * - 图片缺少可靠的物理打印 DPI，统一按「适合页面」输出；
 * - 文本/未知类型由系统关联程序打印，应用无法控制缩放。
 */
export function resolvePageScaleAvailability(kind?: string): PageScaleAvailability {
  if (kind === 'image') {
    return {
      enabled: false,
      reason: '图片默认按适合页面最大化输出，不支持实际大小缩放',
    };
  }
  if (kind === 'text' || kind === 'unknown') {
    return {
      enabled: false,
      reason: '文本文件由系统关联程序打印，无法控制页面缩放',
    };
  }
  return { enabled: true };
}

export function supportsExcelPageOptions(kind?: string): boolean {
  return kind === 'excel';
}

/** PowerPoint 讲义版面只对 PPT 生效；其它类型不展示、也不透传。 */
export function supportsPptLayout(kind?: string): boolean {
  return kind === 'powerpoint';
}

export function describePptLayout(layout?: PptLayout): string {
  return layout === 'twoPerPage' ? '每页 2 张' : '每页 1 张';
}

export function describePageScaleMode(mode: PageScaleMode): string {
  switch (mode) {
    case 'actual':
      return '实际大小';
    case 'shrink':
      return '仅缩小超幅';
    default:
      return '适合页面';
  }
}

export function describeExcelScaleMode(mode?: ExcelScaleMode): string {
  switch (mode) {
    case 'fitSheet':
      return '整表一页';
    case 'fitAllColumns':
      return '所有列为一页';
    case 'fitAllRows':
      return '所有行为一页';
    default:
      return '保持原样';
  }
}

export function describeExcelOrientation(orientation?: ExcelOrientation): string {
  switch (orientation) {
    case 'landscape':
      return '横向';
    case 'portrait':
      return '纵向';
    default:
      return '保持原样';
  }
}

