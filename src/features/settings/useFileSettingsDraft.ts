import { useCallback, useEffect, useMemo, useState } from 'react';
import { isPreviewableKind } from '../../domain/previewSupport';
import type { QueueItem } from '../../domain/queueTypes';
import { formatPageNumbersToRanges, invertPageSelection } from '../../domain/pageSelection';
import { parsePageRangeExpression } from '../../domain/pageRange';
import type {
  ColorMode,
  ExcelOrientation,
  ExcelScaleMode,
  FileSettingsOverride,
  FlipMode,
  PageScaleMode,
  PptLayout,
  PrintSettings,
  SidesMode,
} from '../../domain/printSettings';
import {
  buildPaperSourceChoices,
  mergePrintSettings,
  resolveDuplexAvailability,
  resolvePageScaleAvailability,
  resolvePaperSourceAvailability,
  resolvePaperSourceChoiceCode,
  supportsExcelPageOptions,
  supportsPptLayout,
} from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';
import { usePreparedPreview } from './usePreparedPreview';

export type RangeQuickMode = 'all' | 'odd' | 'even' | 'custom';

export interface UseFileSettingsDraftOptions {
  open: boolean;
  item: QueueItem | null;
  globalSettings: PrintSettings;
  duplexEnabled: boolean;
  printer?: SystemPrinter;
  paperSourceLabels: PaperSourceLabelMap;
  onValidationError: (message: string) => void;
  /** 用户在预览前输入了 PDF 打开密码：回写队列条目供打印复用。 */
  onPasswordResolved?: (password: string) => void;
}

export function useFileSettingsDraft({
  open,
  item,
  globalSettings,
  duplexEnabled,
  printer,
  paperSourceLabels,
  onValidationError,
  onPasswordResolved,
}: UseFileSettingsDraftOptions) {
  const [useCustomColor, setUseCustomColor] = useState(false);
  const [useCustomSides, setUseCustomSides] = useState(false);
  const [useCustomCopies, setUseCustomCopies] = useState(false);
  const [useCustomPages, setUseCustomPages] = useState(false);
  const [colorMode, setColorMode] = useState<ColorMode>('monochrome');
  const [sidesMode, setSidesMode] = useState<SidesMode>('simplex');
  const [flipMode, setFlipMode] = useState<FlipMode>('longEdge');
  const [useCustomPaperSource, setUseCustomPaperSource] = useState(false);
  const [paperSource, setPaperSource] = useState<number | null>(null);
  const [useCustomPageScale, setUseCustomPageScale] = useState(false);
  const [pageScaleMode, setPageScaleMode] = useState<PageScaleMode>('fit');
  const [excelScaleMode, setExcelScaleMode] = useState<ExcelScaleMode>('original');
  const [excelOrientation, setExcelOrientation] = useState<ExcelOrientation>('original');
  const [pptLayout, setPptLayout] = useState<PptLayout>('slides');
  const [copies, setCopies] = useState(1);
  const [pageExpression, setPageExpression] = useState('');
  const [rangeQuickMode, setRangeQuickMode] = useState<RangeQuickMode>('all');
  const [previewPage, setPreviewPage] = useState<number | null>(null);

  const isExcel = supportsExcelPageOptions(item?.kind);
  const isPpt = supportsPptLayout(item?.kind);
  const isHandoutLayout = isPpt && pptLayout === 'twoPerPage';
  const pageScaleAvailability = resolvePageScaleAvailability(item?.kind);

  const {
    state: previewState,
    prepared: preparedPreview,
    retry: retryPreview,
  } = usePreparedPreview({
    enabled: open,
    item,
    excelScaleMode: isExcel ? excelScaleMode : undefined,
    excelOrientation: isExcel ? excelOrientation : undefined,
    onPasswordResolved,
  });

  // Excel 排版变更后旧页数已失效，必须等新预览返回后再认定总页数。
  const excelLayoutMatchesItem =
    !isExcel ||
    ((item?.override.excelScaleMode ?? 'original') === excelScaleMode &&
      (item?.override.excelOrientation ?? 'original') === excelOrientation);
  const itemPageCount =
    excelLayoutMatchesItem && item?.pageCount && item.pageCount > 0 ? item.pageCount : null;
  const isPageCountKnown = preparedPreview !== null || itemPageCount !== null;
  const actualPages = preparedPreview?.pageCount ?? itemPageCount ?? 1;

  // 只拿到 WinRT 页数的 PDF 无法做页码提取，自定义页码必须禁用。
  const pageRangeSupported = item?.pageRangeSupported !== false;

  // 探测结果晚到或被清空时，避免留下一个「设了也打不出来」的自定义页码。
  useEffect(() => {
    if (!pageRangeSupported) {
      setUseCustomPages(false);
      setRangeQuickMode('all');
    }
  }, [pageRangeSupported]);

  // 双面可用性 = 打印机能力 且 文件类型能真正下发双面（未识别类型不能）
  const duplexAvailability = resolveDuplexAvailability({
    printerDuplexEnabled: duplexEnabled,
    kind: item?.kind,
  });

  // 纸盒可用性 = 驱动上报了纸盒 且 文件类型能真正下发（未识别类型不能）
  const paperSourceAvailability = resolvePaperSourceAvailability({
    printer,
    kind: item?.kind,
  });
  const paperSourceChoices = buildPaperSourceChoices(printer, paperSourceLabels);

  // 只以 open + 文件 id 初始化，避免队列更新造成 item 引用变化时覆盖用户选择。
  useEffect(() => {
    if (!open || !item) return;

    const merged = mergePrintSettings(globalSettings, item.override);
    setUseCustomColor(item.override.colorMode !== undefined);
    setUseCustomSides(
      item.override.sidesMode !== undefined || item.override.flipMode !== undefined,
    );
    setUseCustomCopies(item.override.copies !== undefined);
    setUseCustomPages(item.override.pageRange?.mode === 'custom');
    setColorMode(merged.colorMode);
    setSidesMode(duplexAvailability.enabled ? merged.sidesMode : 'simplex');
    setFlipMode(merged.flipMode);
    setUseCustomPaperSource(
      item.override.paperSource !== undefined && paperSourceAvailability.enabled,
    );
    // 不可用时归一到「自动」，与队列行展示保持一致，避免出现「设了却不生效」的假象。
    setPaperSource(
      paperSourceAvailability.enabled
        ? resolvePaperSourceChoiceCode(printer, merged.paperSource)
        : null,
    );
    setUseCustomPageScale(
      item.override.pageScaleMode !== undefined && pageScaleAvailability.enabled,
    );
    setPageScaleMode(pageScaleAvailability.enabled ? merged.pageScaleMode : 'fit');
    setExcelScaleMode(isExcel ? (item.override.excelScaleMode ?? 'original') : 'original');
    setExcelOrientation(isExcel ? (item.override.excelOrientation ?? 'original') : 'original');
    setPptLayout(isPpt ? (item.override.pptLayout ?? 'slides') : 'slides');
    setCopies(merged.copies);

    const hasCustomRange = item.override.pageRange?.mode === 'custom';
    if (hasCustomRange) {
      setPageExpression(item.override.pageRange?.expression || '');
      setRangeQuickMode('custom');
    } else {
      if (item.pageCount && item.pageCount > 1) {
        setPageExpression(`1-${item.pageCount}`);
      } else {
        setPageExpression('1');
      }
      setRangeQuickMode('all');
    }
    // 此 effect 的输入刻意只包含 open 和 id；其它值取本次打开时的快照。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);

  // prepare 成功后以真实 PDF 页数校验；全部页表达式同步到新的总页数。
  useEffect(() => {
    if (!open || !item || useCustomPages || !isPageCountKnown) return;
    setPageExpression(actualPages > 1 ? `1-${actualPages}` : '1');
  }, [actualPages, isPageCountKnown, item, open, useCustomPages]);

  // 打开新文件或调整 Excel 排版时关闭放大弹窗，避免停留在旧页码。
  useEffect(() => {
    setPreviewPage(null);
  }, [item?.id, excelScaleMode, excelOrientation, pptLayout]);

  const selectionState = useMemo(() => {
    if (!useCustomPages) {
      return {
        pages: isPageCountKnown
          ? Array.from({ length: actualPages }, (_, index) => index + 1)
          : [],
        error: null as string | null,
        empty: false,
      };
    }

    // 清空是明确的空选择，而不是语法错误；保存时仍沿用原解析器的严格校验。
    if (!pageExpression.trim()) {
      return { pages: [] as number[], error: null as string | null, empty: true };
    }

    const parsed = parsePageRangeExpression(
      pageExpression,
      isPageCountKnown ? actualPages : undefined,
    );
    if (!parsed.ok) {
      return { pages: [] as number[], error: parsed.message, empty: false };
    }
    return { pages: parsed.pages, error: null as string | null, empty: parsed.pages.length === 0 };
  }, [actualPages, isPageCountKnown, pageExpression, useCustomPages]);

  const selectedPagesList = selectionState.pages;
  const selectedPageSet = useMemo(() => new Set(selectedPagesList), [selectedPagesList]);
  const hasInvalidExpression = useCustomPages && selectionState.error !== null;
  const isEmptySelection = useCustomPages && selectionState.empty;

  const updateSelection = useCallback((pages: number[]) => {
    setUseCustomPages(true);
    setRangeQuickMode('custom');
    setPageExpression(formatPageNumbersToRanges(pages));
  }, []);

  const handleTogglePage = useCallback(
    (pageNumber: number) => {
      const nextPages = new Set(selectedPageSet);
      if (nextPages.has(pageNumber)) {
        nextPages.delete(pageNumber);
      } else {
        nextPages.add(pageNumber);
      }
      updateSelection(Array.from(nextPages));
    },
    [selectedPageSet, updateSelection],
  );

  const handleQuickModeChange = (value: RangeQuickMode) => {
    if (value === 'custom' && !pageRangeSupported) return;
    if ((value === 'odd' || value === 'even') && !isPageCountKnown) return;
    setRangeQuickMode(value);
    if (value === 'all') {
      setUseCustomPages(false);
      setPageExpression(actualPages > 1 ? `1-${actualPages}` : '1');
    } else if (value === 'odd') {
      updateSelection(
        Array.from({ length: actualPages }, (_, index) => index + 1).filter((page) => page % 2 === 1),
      );
      setRangeQuickMode('odd');
    } else if (value === 'even') {
      updateSelection(
        Array.from({ length: actualPages }, (_, index) => index + 1).filter((page) => page % 2 === 0),
      );
      setRangeQuickMode('even');
    } else {
      setUseCustomPages(true);
    }
  };

  const handleCustomPagesToggle = (checked: boolean) => {
    if (!pageRangeSupported) return;
    setUseCustomPages(checked);
    if (checked) {
      setRangeQuickMode('custom');
    } else {
      setRangeQuickMode('all');
      setPageExpression(actualPages > 1 ? `1-${actualPages}` : '1');
    }
  };

  const handlePageExpressionChange = (nextExpression: string) => {
    setUseCustomPages(true);
    setPageExpression(nextExpression);
    setRangeQuickMode('custom');
  };

  const handleInvertSelection = () => {
    if (!isPageCountKnown || hasInvalidExpression) return;
    updateSelection(invertPageSelection(selectedPagesList, actualPages));
  };

  const buildOverride = (): FileSettingsOverride | null => {
    if (!item) return null;

    const nextOverride: FileSettingsOverride = {};
    if (useCustomColor) nextOverride.colorMode = colorMode;
    if (useCustomSides) {
      nextOverride.sidesMode = sidesMode;
      nextOverride.flipMode = flipMode;
    }
    if (useCustomCopies) nextOverride.copies = copies;
    if (useCustomPaperSource && paperSourceAvailability.enabled) {
      nextOverride.paperSource = paperSource;
    }
    if (useCustomPageScale && pageScaleAvailability.enabled) {
      nextOverride.pageScaleMode = pageScaleMode;
    }
    if (isExcel) {
      if (excelScaleMode !== 'original') {
        nextOverride.excelScaleMode = excelScaleMode;
      }
      if (excelOrientation !== 'original') {
        nextOverride.excelOrientation = excelOrientation;
      }
    }
    if (isPpt && pptLayout !== 'slides') {
      nextOverride.pptLayout = pptLayout;
    }
    if (useCustomPages) {
      const parseResult = parsePageRangeExpression(
        pageExpression,
        isPageCountKnown ? actualPages : undefined,
      );
      if (!parseResult.ok) {
        onValidationError(parseResult.message);
        return null;
      }
      nextOverride.pageRange = {
        mode: 'custom',
        expression: pageExpression.trim(),
      };
    }
    return nextOverride;
  };

  // 检测用户是否有尚未保存的抽屉改动，避免误触遮罩或 Esc 直接丢失配置。
  const isDirty = useMemo(() => {
    if (!open || !item) return false;
    const orig = item.override;
    if (useCustomColor !== (orig.colorMode !== undefined)) return true;
    if (useCustomColor && colorMode !== orig.colorMode) return true;

    const origCustomSides = orig.sidesMode !== undefined || orig.flipMode !== undefined;
    if (useCustomSides !== origCustomSides) return true;
    if (
      useCustomSides &&
      (sidesMode !== orig.sidesMode || flipMode !== (orig.flipMode ?? globalSettings.flipMode))
    ) {
      return true;
    }

    if (useCustomCopies !== (orig.copies !== undefined)) return true;
    if (useCustomCopies && copies !== orig.copies) return true;

    const origCustomPaper = orig.paperSource !== undefined && paperSourceAvailability.enabled;
    if (useCustomPaperSource !== origCustomPaper) return true;
    if (
      useCustomPaperSource &&
      paperSource !== resolvePaperSourceChoiceCode(printer, orig.paperSource ?? null)
    ) {
      return true;
    }

    const origCustomScale = orig.pageScaleMode !== undefined && pageScaleAvailability.enabled;
    if (useCustomPageScale !== origCustomScale) return true;
    if (useCustomPageScale && pageScaleMode !== orig.pageScaleMode) return true;

    if (isExcel) {
      if (excelScaleMode !== (orig.excelScaleMode ?? 'original')) return true;
      if (excelOrientation !== (orig.excelOrientation ?? 'original')) return true;
    }
    if (isPpt && pptLayout !== (orig.pptLayout ?? 'slides')) return true;

    const origCustomPages = orig.pageRange?.mode === 'custom';
    if (useCustomPages !== origCustomPages) return true;
    if (useCustomPages && pageExpression.trim() !== (orig.pageRange?.expression ?? '').trim()) {
      return true;
    }
    return false;
  }, [
    colorMode,
    copies,
    excelOrientation,
    excelScaleMode,
    flipMode,
    globalSettings.flipMode,
    isExcel,
    isPpt,
    item,
    open,
    pageExpression,
    pageScaleAvailability.enabled,
    pageScaleMode,
    paperSource,
    paperSourceAvailability.enabled,
    pptLayout,
    printer,
    sidesMode,
    useCustomColor,
    useCustomCopies,
    useCustomPageScale,
    useCustomPages,
    useCustomPaperSource,
    useCustomSides,
  ]);

  const previewable = isPreviewableKind(item?.kind);

  return {
    // Draft values
    useCustomColor,
    setUseCustomColor,
    useCustomSides,
    setUseCustomSides,
    useCustomCopies,
    setUseCustomCopies,
    useCustomPages,
    colorMode,
    setColorMode,
    sidesMode,
    setSidesMode,
    flipMode,
    setFlipMode,
    useCustomPaperSource,
    setUseCustomPaperSource,
    paperSource,
    setPaperSource,
    useCustomPageScale,
    setUseCustomPageScale,
    pageScaleMode,
    setPageScaleMode,
    excelScaleMode,
    setExcelScaleMode,
    excelOrientation,
    setExcelOrientation,
    pptLayout,
    setPptLayout,
    copies,
    setCopies,
    pageExpression,
    rangeQuickMode,
    previewPage,
    setPreviewPage,

    // Derived capabilities & preview
    isExcel,
    isPpt,
    isHandoutLayout,
    pageScaleAvailability,
    duplexAvailability,
    paperSourceAvailability,
    paperSourceChoices,
    previewState,
    preparedPreview,
    retryPreview,
    isPageCountKnown,
    actualPages,
    pageRangeSupported,
    previewable,

    // Selection & validation
    selectionState,
    selectedPagesList,
    selectedPageSet,
    hasInvalidExpression,
    isEmptySelection,
    isDirty,

    // Actions
    updateSelection,
    handleTogglePage,
    handleQuickModeChange,
    handleCustomPagesToggle,
    handlePageExpressionChange,
    handleInvertSelection,
    buildOverride,
  };
}
