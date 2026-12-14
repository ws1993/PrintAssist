import {
  Alert,
  Button,
  Drawer,
  Input,
  InputNumber,
  Progress,
  Radio,
  Segmented,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import {
  BookOpen,
  Check,
  CheckCheck,
  FileSpreadsheet,
  FileText,
  Maximize2,
  Presentation,
  Printer,
  RotateCw,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isPreviewableKind, previewUnsupportedReason } from '../../domain/previewSupport';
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
import { PagePreviewModal } from './PagePreviewModal';
import { PageThumbnailGrid } from './PageThumbnailGrid';
import { usePreparedPreview } from './usePreparedPreview';

export { formatPageNumbersToRanges } from '../../domain/pageSelection';

export interface FileSettingsDrawerProps {
  open: boolean;
  item: QueueItem | null;
  globalSettings: PrintSettings;
  colorEnabled: boolean;
  duplexEnabled: boolean;
  printer?: SystemPrinter;
  /** 用户自填的纸盒纸型标注，按打印机隔离。 */
  paperSourceLabels?: PaperSourceLabelMap;
  onClose: () => void;
  onSave: (override: FileSettingsOverride, resolvedPageCount?: number) => void;
  onPrint?: (override: FileSettingsOverride) => void;
}

export function FileSettingsDrawer({
  open,
  item,
  globalSettings,
  colorEnabled,
  duplexEnabled,
  printer,
  paperSourceLabels = {},
  onClose,
  onSave,
  onPrint,
}: FileSettingsDrawerProps) {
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
  const [rangeQuickMode, setRangeQuickMode] = useState<'all' | 'odd' | 'even' | 'custom'>('all');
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

  // 双面可用性 = 打印机能力 且 文件类型能真正下发双面（文本文件走关联程序，不能）
  const duplexAvailability = resolveDuplexAvailability({
    printerDuplexEnabled: duplexEnabled,
    kind: item?.kind,
  });

  // 纸盒可用性 = 驱动上报了纸盒 且 文件类型能真正下发（文本走关联程序，不能）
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

  const handleQuickModeChange = (value: 'all' | 'odd' | 'even' | 'custom') => {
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
        message.error(parseResult.message);
        return null;
      }
      nextOverride.pageRange = {
        mode: 'custom',
        expression: pageExpression.trim(),
      };
    }
    return nextOverride;
  };

  const handleSave = () => {
    const nextOverride = buildOverride();
    if (!nextOverride) return;
    // 该文件类型无法下发纸盒时说清楚，避免「提示保存成功却没有变化」。
    if (!paperSourceAvailability.enabled && item?.override.paperSource !== undefined) {
      message.warning(
        `${paperSourceAvailability.reason ?? '该文件类型不支持纸张来源'}；原有纸张来源设置已清除`,
      );
    }
    onSave(nextOverride, preparedPreview?.pageCount);
    onClose();
  };

  const handlePrint = () => {
    if (!onPrint || hasInvalidExpression || isEmptySelection) return;
    const nextOverride = buildOverride();
    if (nextOverride) onPrint(nextOverride);
  };

  const handleDrawerClose = useCallback(() => {
    setPreviewPage(null);
    onClose();
  }, [onClose]);

  const printDisabled = !onPrint || !item || hasInvalidExpression || isEmptySelection;
  const previewable = isPreviewableKind(item?.kind);

  return (
    <>
      <Drawer
        title="单文件高级设置"
        open={open}
        onClose={handleDrawerClose}
        width={860}
        destroyOnClose
        className="file-settings-drawer"
        extra={
          <Space wrap>
            <Button onClick={handleDrawerClose}>取消</Button>
            <Button
              icon={<Printer size={14} />}
              disabled={printDisabled}
              onClick={handlePrint}
            >
              打印选中页
            </Button>
            <Button type="primary" icon={<Check size={14} />} onClick={handleSave}>
              保存设置
            </Button>
          </Space>
        }
      >
        {item && (
          <div className="drawer-file-meta-card">
            <div className="drawer-file-header">
              <FileText size={18} className="drawer-file-icon" />
              <div className="drawer-file-info">
                <Tooltip title={item.fileName} placement="bottomLeft">
                  <Typography.Text strong className="drawer-file-name">
                    {item.fileName}
                  </Typography.Text>
                </Tooltip>
                <div className="drawer-file-path" title={item.path}>
                  {item.path}
                </div>
              </div>
            </div>
            <div className="drawer-meta-badges">
              <Tag color="blue">{item.kind.toUpperCase()}</Tag>
              <Tag color="cyan">
                {isPageCountKnown ? `共 ${actualPages} 页` : '页数自动探测/未指定'}
              </Tag>
            </div>
          </div>
        )}

        <Typography.Paragraph type="secondary" className="drawer-help-text">
          开启开关可单独覆盖公共参数，未开启项将自动继承公共默认值。
        </Typography.Paragraph>

        {isExcel && (
          <div className="drawer-section-box">
            <div className="drawer-field-head">
              <div className="field-title-group">
                <FileSpreadsheet size={15} />
                <Typography.Text strong>Excel 页面排版</Typography.Text>
              </div>
              <Tag color="green" style={{ marginInlineEnd: 0 }}>
                仅影响打印与预览，不改原文件
              </Tag>
            </div>

            <div className="drawer-sub-row">
              <span className="drawer-sub-label">表格缩放</span>
              <Segmented
                size="small"
                value={excelScaleMode}
                onChange={(value) => setExcelScaleMode(value as ExcelScaleMode)}
                options={[
                  { label: '保持原样', value: 'original' },
                  { label: '所有列为一页', value: 'fitAllColumns' },
                  { label: '整表一页', value: 'fitSheet' },
                  { label: '所有行为一页', value: 'fitAllRows' },
                ]}
              />
            </div>

            <div className="drawer-sub-row">
              <span className="drawer-sub-label">纸张方向</span>
              <Segmented
                size="small"
                value={excelOrientation}
                onChange={(value) => setExcelOrientation(value as ExcelOrientation)}
                options={[
                  { label: '保持原样', value: 'original' },
                  { label: '横向', value: 'landscape' },
                  { label: '纵向', value: 'portrait' },
                ]}
              />
            </div>

            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              切换后下方页面预览与总页数会自动重新分页，避免宽表被拆到多页。
            </Typography.Text>
          </div>
        )}

        {isPpt && (
          <div className="drawer-section-box">
            <div className="drawer-field-head">
              <div className="field-title-group">
                <Presentation size={15} />
                <Typography.Text strong>幻灯片版面</Typography.Text>
              </div>
              <Tag color="green" style={{ marginInlineEnd: 0 }}>
                仅影响打印排布，不改原文件
              </Tag>
            </div>

            <div className="drawer-sub-row">
              <span className="drawer-sub-label">每张纸</span>
              <Segmented
                size="small"
                value={pptLayout}
                onChange={(value) => setPptLayout(value as PptLayout)}
                options={[
                  { label: '1 张幻灯片', value: 'slides' },
                  { label: '2 张幻灯片', value: 'twoPerPage' },
                ]}
              />
            </div>

            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {isHandoutLayout
                ? '两页并排输出、张数减半；预览仍按单张幻灯片显示，页面缩放固定为「适合页面」。'
                : '按幻灯片原本的方式一页一张输出。'}
            </Typography.Text>
          </div>
        )}

        <div className="drawer-section-box">
          <div className="drawer-field-head">
            <div className="field-title-group">
              <BookOpen size={15} />
              <Typography.Text strong>页码范围选择</Typography.Text>
            </div>
            <Switch
              checked={useCustomPages}
              onChange={handleCustomPagesToggle}
              disabled={!pageRangeSupported}
            />
          </div>


          {!pageRangeSupported && (
            <Alert
              type="warning"
              showIcon
              message="该 PDF 只能读取页数，无法按页码提取，已禁用自定义页码。"
            />
          )}

          <div className="page-mode-row">
            <Segmented
              size="small"
              value={useCustomPages ? rangeQuickMode : 'all'}
              onChange={(value) => handleQuickModeChange(value as 'all' | 'odd' | 'even' | 'custom')}
              options={[
                { label: '全部页', value: 'all' },
                { label: '仅奇数页', value: 'odd', disabled: !isPageCountKnown },
                { label: '仅偶数页', value: 'even', disabled: !isPageCountKnown },
                { label: '自定义', value: 'custom', disabled: !pageRangeSupported },
              ]}
            />
          </div>

          <Space size={6} wrap className="page-selection-actions">
            <Button size="small" onClick={() => handleQuickModeChange('all')}>
              全部
            </Button>
            <Button size="small" onClick={() => updateSelection([])}>
              清空
            </Button>
            <Button
              size="small"
              disabled={!isPageCountKnown || hasInvalidExpression}
              onClick={handleInvertSelection}
            >
              反选
            </Button>
          </Space>

          <div className="page-range-input-wrap">
            <Input
              disabled={!useCustomPages || !pageRangeSupported}
              value={pageExpression}
              placeholder={isPageCountKnown ? `例如 1, 3, 5-${actualPages}` : '例如 1, 3, 5-8'}
              onChange={(event) => {
                setUseCustomPages(true);
                setPageExpression(event.target.value);
                setRangeQuickMode('custom');
              }}
            />
            {isPageCountKnown && (
              <div className="range-summary-text">
                已选 {selectedPagesList.length} / 共 {actualPages} 页
              </div>
            )}
          </div>

          {hasInvalidExpression && (
            <Alert type="error" showIcon message={selectionState.error} />
          )}
          {isEmptySelection && (
            <Alert
              type="warning"
              showIcon
              message="当前未选择任何页面，请至少选择一页后再打印。"
            />
          )}

          {previewable ? (
            preparedPreview ? (
              <div className="visual-page-grid-container">
                <div className="grid-label">
                  真实页面预览 · 物理页码 · 点击卡片勾选，独立按钮放大
                </div>
                <PageThumbnailGrid
                  pdfPath={preparedPreview.pdfPath}
                  pageCount={preparedPreview.pageCount}
                  selectedPages={selectedPageSet}
                  onTogglePage={handleTogglePage}
                  onPreviewPage={setPreviewPage}
                />
              </div>
            ) : previewState.status === 'error' ? (
              <Alert
                type="error"
                showIcon
                message="页面预览准备失败"
                description={`${previewState.message}。仍可使用上方页码表达式保存或打印。`}
                action={
                  <Button
                    size="small"
                    icon={<RotateCw size={13} />}
                    onClick={retryPreview}
                  >
                    重试预览
                  </Button>
                }
              />
            ) : (
              <div className="preview-prepare-panel" aria-live="polite">
                <div className="preview-prepare-heading">
                  <Spin size="small" />
                  <Typography.Text strong>
                    {item?.kind === 'pdf' ? '正在准备页面预览' : '正在转换预览 PDF'}
                  </Typography.Text>
                </div>
                <Typography.Text type="secondary" className="preview-prepare-hint">
                  正在等待预览服务返回页数，缩略图会在准备完成后逐页加载。
                </Typography.Text>
                <Progress
                  percent={100}
                  status="active"
                  showInfo={false}
                  aria-label="预览准备进度（不确定）"
                />
                <Button size="small" onClick={handleDrawerClose}>
                  取消并关闭
                </Button>
              </div>
            )
          ) : isPageCountKnown ? (
            <div className="visual-page-grid-container">
              <div className="grid-label">
                实际页数 ({actualPages} 页) · 点击方块直观勾选/取消：
              </div>
              <div className="visual-page-grid">
                {Array.from({ length: Math.min(actualPages, 60) }, (_, index) => index + 1).map((page) => {
                  const isSelected = selectedPageSet.has(page);
                  return (
                    <div
                      key={page}
                      className={`page-grid-block ${isSelected ? 'selected' : ''}`}
                      onClick={() => handleTogglePage(page)}
                      title={`点击切换第 ${page} 页`}
                    >
                      {isSelected && <CheckCheck size={11} className="check-icon" />}
                      <span className="page-num">{page}</span>
                    </div>
                  );
                })}
              </div>
              <div className="legacy-page-range-hint">
                {previewUnsupportedReason(item?.kind) ?? '该文件类型不支持页面预览。'}
                {' '}仍可用上方页码表达式或在此按页数勾选打印范围。
              </div>
              {actualPages > 60 && (
                <div className="legacy-page-grid-hint">
                  页面较多，前 60 页已展示在网格中，超出部分可通过上方输入框指定。
                </div>
              )}
            </div>
          ) : (
            <div className="legacy-page-range-hint">
              提示：当前文件类型未直接探测到物理总页数，您可在上方输入框直接填写需打印的页码区间（如 <code>1-5</code> 或 <code>1,3,5</code>）。
            </div>
          )}
        </div>

        <div className="drawer-section-box">
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Typography.Text strong>色彩模式</Typography.Text>
            </div>
            <Switch checked={useCustomColor} onChange={setUseCustomColor} />
          </div>
          <Radio.Group
            disabled={!useCustomColor}
            value={colorMode}
            onChange={(event) => setColorMode(event.target.value)}
          >
            <Radio value="monochrome">黑白</Radio>
            <Radio value="color" disabled={!colorEnabled}>
              彩色 {!colorEnabled && '(打印机不支持)'}
            </Radio>
          </Radio.Group>
        </div>

        <div className="drawer-section-box">
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Typography.Text strong>单双面与装订</Typography.Text>
            </div>
            <Switch checked={useCustomSides} onChange={setUseCustomSides} />
          </div>
          <Radio.Group
            disabled={!useCustomSides}
            value={sidesMode}
            onChange={(event) => setSidesMode(event.target.value)}
          >
            <Radio value="simplex">单面打印</Radio>
            <Radio value="duplex" disabled={!duplexAvailability.enabled}>
              双面打印{' '}
              {!duplexAvailability.enabled && `（${duplexAvailability.reason ?? '不可用'}）`}
            </Radio>
          </Radio.Group>
          {!duplexAvailability.enabled && (
            <div style={{ marginTop: 6 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                该文件将按单面打印，界面与纸张统计均按单面计算。
              </Typography.Text>
            </div>
          )}

          {sidesMode === 'duplex' && (
            <div style={{ marginTop: 8, paddingLeft: 12 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12, marginRight: 8 }}>
                装订翻转：
              </Typography.Text>
              <Radio.Group
                size="small"
                disabled={!useCustomSides}
                value={flipMode}
                onChange={(event) => setFlipMode(event.target.value)}
              >
                <Radio value="longEdge">长边翻转</Radio>
                <Radio value="shortEdge">短边翻转</Radio>
              </Radio.Group>
            </div>
          )}
        </div>

        <div className="drawer-section-box">
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Typography.Text strong>纸张来源</Typography.Text>
            </div>
            <Switch
              checked={useCustomPaperSource}
              onChange={setUseCustomPaperSource}
              disabled={!paperSourceAvailability.enabled}
            />
          </div>
          <Radio.Group
            disabled={!useCustomPaperSource || !paperSourceAvailability.enabled}
            value={paperSource}
            onChange={(event) => setPaperSource(event.target.value)}
          >
            {paperSourceChoices.map((choice) => (
              <Radio key={choice.code ?? 'auto'} value={choice.code}>
                {choice.label}
              </Radio>
            ))}
          </Radio.Group>
          {!paperSourceAvailability.enabled && (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 8 }}
              message={
                paperSourceAvailability.reason ?? '当前文件无法指定纸张来源，将按打印机默认进纸'
              }
            />
          )}
        </div>

        <div className="drawer-section-box">
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Maximize2 size={15} />
              <Typography.Text strong>页面缩放</Typography.Text>
            </div>
            <Switch
              checked={useCustomPageScale}
              onChange={setUseCustomPageScale}
              disabled={!pageScaleAvailability.enabled || isHandoutLayout}
            />
          </div>
          <Radio.Group
            disabled={!useCustomPageScale || !pageScaleAvailability.enabled || isHandoutLayout}
            value={pageScaleMode}
            onChange={(event) => setPageScaleMode(event.target.value as PageScaleMode)}
          >
            <Radio value="fit">适合页面（自动缩放到可打印区）</Radio>
            <Radio value="actual">实际大小（100% 原尺寸）</Radio>
            <Radio value="shrink">仅缩小超幅页</Radio>
          </Radio.Group>
          {!pageScaleAvailability.enabled && (
            <Alert
              type="info"
              showIcon
              style={{ marginTop: 4 }}
              message={pageScaleAvailability.reason ?? '当前文件类型默认按适合页面输出'}
            />
          )}
        </div>

        <div className="drawer-section-box">
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Typography.Text strong>打印份数</Typography.Text>
            </div>
            <Switch checked={useCustomCopies} onChange={setUseCustomCopies} />
          </div>
          <InputNumber
            min={1}
            max={99}
            value={copies}
            disabled={!useCustomCopies}
            onChange={(value) => setCopies(value || 1)}
            addonAfter="份"
          />
        </div>
      </Drawer>

      {preparedPreview && previewPage !== null && (
        <PagePreviewModal
          pdfPath={preparedPreview.pdfPath}
          pageCount={preparedPreview.pageCount}
          pageNumber={previewPage}
          selected={selectedPageSet.has(previewPage)}
          onClose={() => setPreviewPage(null)}
          onPageChange={setPreviewPage}
          onTogglePage={handleTogglePage}
        />
      )}
    </>
  );
}
