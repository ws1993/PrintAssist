import {
  AlertTriangle,
  Check,
  ChevronDown,
  CircleDot,
  HardDrive,
  Palette,
  Printer,
  RefreshCw,
  Sliders,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';
import { MAX_PAPER_SOURCE_LABEL_LENGTH } from '../../domain/paperSourceLabels';
import type { SystemPrinter } from '../../shared/contracts/printer';
import type {
  ColorMode,
  FlipMode,
  PageScaleMode,
  PrintSettings,
  SidesMode,
} from '../../domain/printSettings';
import {
  buildPaperSourceChoices,
  describePageScaleMode,
  describePaperSource,
  evaluateSettingAvailability,
  resolvePaperSourceAvailability,
  resolvePaperSourceChoiceCode,
} from '../../domain/printSettings';
import { FloatingSelect } from '../../components/FloatingSelect';

interface GlobalSettingsPanelProps {
  printers: SystemPrinter[];
  /** 用户意图：交互都基于它构造新设置，避免能力降级覆盖用户选择。 */
  settings: PrintSettings;
  /** 按当前打印机能力裁剪后的结果，仅用于展示。 */
  effectiveSettings: PrintSettings;
  loadingPrinters: boolean;
  onRefreshPrinters: () => void;
  onChange: (nextSettings: PrintSettings) => void;
  /** 用户自填的纸盒纸型标注，按打印机隔离。 */
  paperSourceLabels: PaperSourceLabelMap;
  onPaperSourceLabelChange: (code: number, label: string) => void;
}

function describePrinterState(printer: SystemPrinter): string {
  if (printer.state === 'ready') return '在线 · 就绪';
  if (printer.state === 'offline') return '设备离线';
  if (printer.state === 'error') return '错误状态';
  return '状态未知';
}

export function GlobalSettingsPanel({
  printers,
  settings,
  effectiveSettings,
  loadingPrinters,
  onRefreshPrinters,
  onChange,
  paperSourceLabels,
  onPaperSourceLabelChange,
}: GlobalSettingsPanelProps) {
  const selectedPrinter = printers.find((printer) => printer.name === settings.printerName);
  const availability = evaluateSettingAvailability(selectedPrinter);

  const autoPaperSourceValue = 'auto';
  const paperSourceAvailability = resolvePaperSourceAvailability({ printer: selectedPrinter });
  const paperSourceChoices = buildPaperSourceChoices(selectedPrinter, paperSourceLabels);
  const paperSourceSelectOptions = paperSourceChoices.map((choice) => ({
    value: choice.code === null ? autoPaperSourceValue : String(choice.code),
    label: choice.label,
  }));
  // 当前值必须能在选项里找到对应项，否则下拉会显示一个菜单里不存在的值。
  const paperSourceChoiceCode = resolvePaperSourceChoiceCode(
    selectedPrinter,
    settings.paperSource,
  );
  const paperSourceSelectValue =
    paperSourceChoiceCode === null ? autoPaperSourceValue : String(paperSourceChoiceCode);
  const paperSourceCount = selectedPrinter?.paperSources.length ?? 0;
  const handleSelectPaperSource = (value: string) => {
    onChange({
      ...settings,
      paperSource: value === autoPaperSourceValue ? null : Number(value),
    });
  };
  const showColorHint = Boolean(selectedPrinter) && !availability.colorEnabled;
  const showDuplexHint = Boolean(selectedPrinter) && !availability.duplexEnabled;
  const criticalReasons = availability.reasons.filter(
    (reason) =>
      reason.includes('离线') ||
      reason.includes('错误') ||
      reason.includes('尚未选择'),
  );

  const [printerSelectOpen, setPrinterSelectOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [clickSpinning, setClickSpinning] = useState(false);
  const [refreshSpinCount, setRefreshSpinCount] = useState(0);

  useEffect(() => {
    if (loadingPrinters) {
      setClickSpinning(false);
    }
  }, [loadingPrinters]);

  useEffect(() => {
    if (!clickSpinning) return;
    const timer = window.setTimeout(() => {
      setClickSpinning(false);
    }, 550);
    return () => window.clearTimeout(timer);
  }, [clickSpinning, refreshSpinCount]);

  const handleRefreshClick = () => {
    setClickSpinning(true);
    setRefreshSpinCount((count) => count + 1);
    onRefreshPrinters();
  };

  const advancedSummaryParts: string[] = [];
  if (effectiveSettings.paperSource !== null) {
    advancedSummaryParts.push(
      describePaperSource(selectedPrinter, effectiveSettings.paperSource, paperSourceLabels),
    );
  }
  if (effectiveSettings.pageScaleMode !== 'fit') {
    advancedSummaryParts.push(describePageScaleMode(effectiveSettings.pageScaleMode));
  }
  const advancedSummaryText = advancedSummaryParts.join(' · ');

  const selectedPrinterLabel = selectedPrinter
    ? `${selectedPrinter.name}${selectedPrinter.isDefault ? ' (默认)' : ''}`
    : loadingPrinters
      ? '正在读取系统打印机…'
      : '选择系统打印机';

  const handleSelectPrinter = (printerName: string) => {
    // 只切换目标设备；能力降级由有效设置派生，不覆盖用户的选择。
    onChange({ ...settings, printerName });
  };

  const printerOptions = printers.map((printer) => ({
    value: printer.name,
    label: `${printer.name}${printer.isDefault ? '（默认）' : ''}`,
    content: (
      <>
        <div className="printer-picker-option-name">
          <span>{printer.name}</span>
          {printer.isDefault && <span className="default-chip">默认</span>}
        </div>
        <div className="printer-picker-option-meta">
          <span className={`state-dot state-${printer.state}`} />
          <span>{describePrinterState(printer)}</span>
          <span>·</span>
          <span>彩色{printer.color.support === 'supported' ? '支持' : '不支持'}</span>
          <span>·</span>
          <span>双面{printer.duplex.support === 'supported' ? '支持' : '不支持'}</span>
        </div>
      </>
    ),
  }));

  return (
    <>
      {/* 02 / 打印设备 */}
      <div className="rail-section">
        <div className="section-header">
          <div className="section-title-group">
            <span className="section-title">
              <HardDrive size={14} /> 02 / 打印设备
            </span>
            <button
              type="button"
              className="printer-refresh-btn"
              onClick={handleRefreshClick}
              onAnimationEnd={() => setClickSpinning(false)}
              disabled={loadingPrinters}
              title={loadingPrinters ? '正在刷新设备…' : '刷新设备'}
              aria-label="刷新设备"
            >
              <RefreshCw
                key={loadingPrinters ? 'loading' : `idle-${refreshSpinCount}`}
                size={13}
                className={loadingPrinters ? 'spin' : clickSpinning ? 'spin-once' : undefined}
              />
            </button>
          </div>
          <span
            className="section-link"
            onClick={() => setPrinterSelectOpen((prev) => !prev)}
          >
            切换设备
          </span>
        </div>

        <div className="printer-widget">
          <FloatingSelect
            value={settings.printerName}
            options={printerOptions}
            onSelect={handleSelectPrinter}
            ariaLabel="系统打印机列表"
            triggerClassName="printer-selector-btn"
            triggerTitle="切换打印设备"
            minMenuWidth={240}
            open={printerSelectOpen}
            onOpenChange={setPrinterSelectOpen}
            triggerContent={
              <>
                <div className="printer-info-group">
                  <div className="printer-avatar">
                    <Printer size={16} />
                  </div>
                  <div className="printer-labels">
                    <span className="printer-active-name" title={selectedPrinterLabel}>
                      {selectedPrinterLabel}
                    </span>
                    <span
                      className={`printer-status-text ${selectedPrinter?.state === 'ready' ? 'status-online' : 'status-offline'}`}
                    >
                      <span className="dot" />
                      {selectedPrinter ? describePrinterState(selectedPrinter) : '未选择设备'}
                    </span>
                  </div>
                </div>
                <ChevronDown size={16} className="caret-icon" />
              </>
            }
          />

          <div className="printer-caps">
            <span
              className={`cap-pill ${availability.colorEnabled ? 'supported' : 'unsupported'}`}
            >
              {availability.colorEnabled ? <Check size={11} /> : <X size={11} />} 彩色打印
            </span>
            <span
              className={`cap-pill ${availability.duplexEnabled ? 'supported' : 'unsupported'}`}
            >
              {availability.duplexEnabled ? <Check size={11} /> : <X size={11} />} 双面翻转
            </span>
            <span
              className={`cap-pill ${paperSourceCount > 0 ? 'supported' : 'unsupported'}`}
            >
              {paperSourceCount > 0 ? (
                <>
                  <Check size={11} /> {paperSourceCount} 个纸盒
                </>
              ) : (
                <>
                  <X size={11} /> 无纸盒信息
                </>
              )}
            </span>
          </div>
        </div>

        {criticalReasons.length > 0 && (
          <div className="alert-banner">
            <AlertTriangle size={14} className="alert-icon" />
            <span>{criticalReasons.join('；')}</span>
          </div>
        )}
      </div>

      {/* 03 / 公共设置 */}
      <div className="rail-section">
        <div className="section-header">
          <span className="section-title">
            <Sliders size={14} /> 03 / 公共设置
          </span>
          <span className="section-badge" title="新加入的文件默认使用这里的设置，可在单文件设置中单独覆盖">
            文件默认值
          </span>
        </div>

        <div className="setting-group-card">
          {/* 色彩模式 */}
          <div className="setting-item">
            <div className="setting-label-row">
              <span>色彩模式</span>
              <span className="setting-sub-hint">
                {effectiveSettings.colorMode === 'monochrome' ? '黑白 (节约耗材)' : '全彩色高保真'}
              </span>
            </div>
            <div className="setting-segmented">
              <button
                type="button"
                className={`seg-btn ${effectiveSettings.colorMode === 'monochrome' ? 'active' : ''}`}
                onClick={() => onChange({ ...settings, colorMode: 'monochrome' })}
              >
                <CircleDot size={12} />
                <span>黑白</span>
              </button>
              <button
                type="button"
                className={`seg-btn ${effectiveSettings.colorMode === 'color' ? 'active' : ''}`}
                disabled={!availability.colorEnabled}
                onClick={() => onChange({ ...settings, colorMode: 'color' })}
              >
                <Palette size={12} />
                <span>彩色</span>
              </button>
            </div>
            {showColorHint && (
              <span className="field-hint">
                当前打印机不支持彩色
              </span>
            )}
          </div>

          {/* 单双面与翻转 */}
          <div className="setting-item">
            <div className="setting-label-row">
              <span>单双面与装订</span>
              <span className="setting-sub-hint">
                {effectiveSettings.sidesMode === 'simplex'
                  ? '单面打印'
                  : effectiveSettings.flipMode === 'longEdge'
                    ? '双面 (翻转长边)'
                    : '双面 (翻转短边)'}
              </span>
            </div>
            <div className="setting-segmented three-cols">
              <button
                type="button"
                className={`seg-btn ${effectiveSettings.sidesMode === 'simplex' ? 'active' : ''}`}
                onClick={() => onChange({ ...settings, sidesMode: 'simplex' })}
              >
                单面
              </button>
              <button
                type="button"
                className={`seg-btn ${effectiveSettings.sidesMode === 'duplex' && effectiveSettings.flipMode === 'longEdge'
                    ? 'active'
                    : ''
                  }`}
                disabled={!availability.duplexEnabled}
                onClick={() =>
                  onChange({
                    ...settings,
                    sidesMode: 'duplex',
                    flipMode: 'longEdge',
                  })
                }
              >
                双面长边
              </button>
              <button
                type="button"
                className={`seg-btn ${effectiveSettings.sidesMode === 'duplex' && effectiveSettings.flipMode === 'shortEdge'
                    ? 'active'
                    : ''
                  }`}
                disabled={!availability.duplexEnabled}
                onClick={() =>
                  onChange({
                    ...settings,
                    sidesMode: 'duplex',
                    flipMode: 'shortEdge',
                  })
                }
              >
                双面短边
              </button>
            </div>
            {showDuplexHint && (
              <span className="field-hint">
                当前打印机不支持硬件双面
              </span>
            )}
          </div>

          {/* 打印份数 */}
          <div className="setting-item">
            <div className="setting-label-row">
              <span>打印份数</span>
              <span className="setting-sub-hint">整批重复份数</span>
            </div>
            <div className="stepper-input">
              <button
                type="button"
                className="stepper-btn"
                onClick={() =>
                  onChange({
                    ...settings,
                    copies: Math.max(1, settings.copies - 1),
                  })
                }
              >
                -
              </button>
              <div className="stepper-val">{settings.copies} 份</div>
              <button
                type="button"
                className="stepper-btn"
                onClick={() =>
                  onChange({
                    ...settings,
                    copies: Math.min(99, settings.copies + 1),
                  })
                }
              >
                +
              </button>
            </div>
          </div>

          {/* 二级：更多设置（纸张来源、页面缩放） */}
          <div className="setting-more-section">
            <button
              type="button"
              className="setting-more-toggle"
              aria-expanded={advancedOpen}
              aria-controls="global-settings-advanced"
              onClick={() => setAdvancedOpen((prev) => !prev)}
            >
              <span className="setting-more-label">更多设置</span>
              <span className="setting-more-meta">
                {!advancedOpen &&
                  (advancedSummaryText ? (
                    <span className="setting-more-summary" title={advancedSummaryText}>
                      {advancedSummaryText}
                    </span>
                  ) : (
                    <span className="setting-more-hint">纸盒 · 缩放</span>
                  ))}
                <ChevronDown
                  size={14}
                  className={`setting-more-caret ${advancedOpen ? 'is-open' : ''}`}
                />
              </span>
            </button>

            {advancedOpen && (
              <div id="global-settings-advanced" className="setting-more-body">
                {/* 纸张来源（纸盒） */}
                <div className="setting-item">
                  <div className="setting-label-row">
                    <span>纸张来源</span>
                    <span className="setting-sub-hint">
                      {describePaperSource(selectedPrinter, settings.paperSource, paperSourceLabels)}
                    </span>
                  </div>
                  {paperSourceChoices.length === 0 ? (
                    <span className="field-hint">
                      {paperSourceAvailability.reason ?? '当前打印机未上报纸盒'}
                    </span>
                  ) : (
                    <FloatingSelect
                      value={paperSourceSelectValue}
                      options={paperSourceSelectOptions}
                      onSelect={handleSelectPaperSource}
                      ariaLabel="纸张来源"
                      triggerClassName="printer-selector-btn"
                      triggerTitle="选择进纸盒"
                      triggerContent={
                        <>
                          <span className="printer-active-name">
                            {describePaperSource(
                              selectedPrinter,
                              settings.paperSource,
                              paperSourceLabels,
                            )}
                          </span>
                          <ChevronDown size={15} className="caret-icon" />
                        </>
                      }
                    />
                  )}
                  {settings.paperSource !== null && paperSourceAvailability.enabled && (
                    <div className="paper-source-label-row">
                      <span className="setting-sub-hint">纸型标注</span>
                      <input
                        type="text"
                        className="paper-source-label-input"
                        maxLength={MAX_PAPER_SOURCE_LABEL_LENGTH}
                        placeholder="选填，如 A4 / A3"
                        aria-label="进纸盒纸型标注"
                        value={paperSourceLabels[String(settings.paperSource)] ?? ''}
                        onChange={(event) =>
                          onPaperSourceLabelChange(
                            settings.paperSource as number,
                            event.target.value,
                          )
                        }
                      />
                    </div>
                  )}
                </div>

                {/* 页面缩放 */}
                <div className="setting-item">
                  <div className="setting-label-row">
                    <span>页面缩放</span>
                    <span className="setting-sub-hint">
                      {describePageScaleMode(settings.pageScaleMode)}
                    </span>
                  </div>
                  <div className="setting-segmented three-cols">
                    {(
                      [
                        {
                          value: 'fit',
                          label: '适合页面',
                          title: '自动缩放到可打印区域，防止裁切（默认）',
                        },
                        {
                          value: 'actual',
                          label: '实际大小',
                          title: '按原尺寸 1:1 输出（图片按 DPI 元数据，缺失时按 96 DPI）',
                        },
                        {
                          value: 'shrink',
                          label: '仅缩小',
                          title: '原尺寸优先，仅超出纸张的页面等比缩小',
                        },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        title={option.title}
                        className={`seg-btn ${settings.pageScaleMode === option.value ? 'active' : ''}`}
                        onClick={() =>
                          onChange({ ...settings, pageScaleMode: option.value as PageScaleMode })
                        }
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                  {settings.pageScaleMode !== 'fit' && (
                    <span className="field-hint">
                      PDF / Office 按文档物理尺寸，图片按 DPI 元数据（缺失按 96 DPI）
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
