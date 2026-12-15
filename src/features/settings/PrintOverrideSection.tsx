import { Switch, Typography } from 'antd';
import {
  BookOpen,
  ChevronDown,
  CircleDot,
  Copy,
  Inbox,
  Maximize2,
  Palette,
} from 'lucide-react';
import { FloatingSelect } from '../../components/FloatingSelect';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';
import {
  describePaperSource,
  resolvePaperSourceChoiceCode,
  type ColorMode,
  type FlipMode,
  type PageScaleMode,
  type PaperSourceChoice,
  type PrintSettings,
  type SidesMode,
} from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';

interface Availability {
  enabled: boolean;
  reason?: string;
}

export interface PrintOverrideSectionProps {
  globalSettings: PrintSettings;
  colorEnabled: boolean;
  duplexAvailability: Availability;
  paperSourceAvailability: Availability;
  paperSourceChoices: PaperSourceChoice[];
  printer?: SystemPrinter;
  paperSourceLabels: PaperSourceLabelMap;
  pageScaleAvailability: Availability;
  isHandoutLayout: boolean;

  useCustomColor: boolean;
  onUseCustomColorChange: (checked: boolean) => void;
  colorMode: ColorMode;
  onColorModeChange: (mode: ColorMode) => void;

  useCustomCopies: boolean;
  onUseCustomCopiesChange: (checked: boolean) => void;
  copies: number;
  onCopiesChange: (updater: (current: number) => number) => void;
  onSetCopies: (value: number) => void;

  useCustomSides: boolean;
  onUseCustomSidesChange: (checked: boolean) => void;
  sidesMode: SidesMode;
  onSidesModeChange: (mode: SidesMode) => void;
  flipMode: FlipMode;
  onFlipModeChange: (mode: FlipMode) => void;

  useCustomPaperSource: boolean;
  onUseCustomPaperSourceChange: (checked: boolean) => void;
  paperSource: number | null;
  onPaperSourceChange: (code: number | null) => void;

  useCustomPageScale: boolean;
  onUseCustomPageScaleChange: (checked: boolean) => void;
  pageScaleMode: PageScaleMode;
  onPageScaleModeChange: (mode: PageScaleMode) => void;
}

const AUTO_PAPER_VALUE = 'auto';

export function PrintOverrideSection({
  globalSettings,
  colorEnabled,
  duplexAvailability,
  paperSourceAvailability,
  paperSourceChoices,
  printer,
  paperSourceLabels,
  pageScaleAvailability,
  isHandoutLayout,
  useCustomColor,
  onUseCustomColorChange,
  colorMode,
  onColorModeChange,
  useCustomCopies,
  onUseCustomCopiesChange,
  copies,
  onCopiesChange,
  onSetCopies,
  useCustomSides,
  onUseCustomSidesChange,
  sidesMode,
  onSidesModeChange,
  flipMode,
  onFlipModeChange,
  useCustomPaperSource,
  onUseCustomPaperSourceChange,
  paperSource,
  onPaperSourceChange,
  useCustomPageScale,
  onUseCustomPageScaleChange,
  pageScaleMode,
  onPageScaleModeChange,
}: PrintOverrideSectionProps) {
  const paperSourceSelectValue = paperSource === null ? AUTO_PAPER_VALUE : String(paperSource);
  const paperSourceSelectOptions = paperSourceChoices.map((choice) => ({
    value: choice.code === null ? AUTO_PAPER_VALUE : String(choice.code),
    label: choice.label,
  }));

  return (
    <div className="drawer-params-card">
      <div className="drawer-params-header">
        <Typography.Text strong>打印参数覆盖</Typography.Text>
        <span className="drawer-params-subtitle">未开启开关的参数继续继承公共默认</span>
      </div>

      <div className="drawer-params-grid">
        <div className={`drawer-param-cell ${useCustomColor ? 'is-overridden' : 'is-inherited'}`}>
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Palette size={14} />
              <Typography.Text strong className="drawer-param-title">
                色彩模式
              </Typography.Text>
              <span className={`drawer-override-pill ${useCustomColor ? 'active' : ''}`}>
                {useCustomColor ? '已覆盖' : '继承默认'}
              </span>
            </div>
            <Switch
              size="small"
              checked={useCustomColor}
              onChange={(checked) => {
                onUseCustomColorChange(checked);
                if (!checked) onColorModeChange(globalSettings.colorMode);
              }}
            />
          </div>
          <div className="setting-segmented">
            <button
              type="button"
              className={`seg-btn ${colorMode === 'monochrome' ? 'active' : ''}`}
              onClick={() => {
                onUseCustomColorChange(true);
                onColorModeChange('monochrome');
              }}
            >
              <CircleDot size={12} />
              <span>黑白</span>
            </button>
            <button
              type="button"
              disabled={!colorEnabled}
              className={`seg-btn ${colorMode === 'color' ? 'active' : ''}`}
              onClick={() => {
                onUseCustomColorChange(true);
                onColorModeChange('color');
              }}
            >
              <Palette size={12} />
              <span>彩色{!colorEnabled ? ' (不支持)' : ''}</span>
            </button>
          </div>
        </div>

        <div className={`drawer-param-cell ${useCustomCopies ? 'is-overridden' : 'is-inherited'}`}>
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Copy size={14} />
              <Typography.Text strong className="drawer-param-title">
                打印份数
              </Typography.Text>
              <span className={`drawer-override-pill ${useCustomCopies ? 'active' : ''}`}>
                {useCustomCopies ? '已覆盖' : '继承默认'}
              </span>
            </div>
            <Switch
              size="small"
              checked={useCustomCopies}
              onChange={(checked) => {
                onUseCustomCopiesChange(checked);
                if (!checked) onSetCopies(globalSettings.copies);
              }}
            />
          </div>
          <div className="stepper-input">
            <button
              type="button"
              className="stepper-btn"
              aria-label="减少份数"
              onClick={() => {
                onUseCustomCopiesChange(true);
                onCopiesChange((current) => Math.max(1, current - 1));
              }}
            >
              -
            </button>
            <div className="stepper-val">{copies} 份</div>
            <button
              type="button"
              className="stepper-btn"
              aria-label="增加份数"
              onClick={() => {
                onUseCustomCopiesChange(true);
                onCopiesChange((current) => Math.min(99, current + 1));
              }}
            >
              +
            </button>
          </div>
        </div>

        <div className={`drawer-param-cell ${useCustomSides ? 'is-overridden' : 'is-inherited'}`}>
          <div className="drawer-field-head">
            <div className="field-title-group">
              <BookOpen size={14} />
              <Typography.Text strong className="drawer-param-title">
                单双面与装订
              </Typography.Text>
              <span className={`drawer-override-pill ${useCustomSides ? 'active' : ''}`}>
                {useCustomSides ? '已覆盖' : '继承默认'}
              </span>
            </div>
            <Switch
              size="small"
              checked={useCustomSides}
              disabled={!duplexAvailability.enabled}
              onChange={(checked) => {
                onUseCustomSidesChange(checked);
                if (!checked) {
                  onSidesModeChange(
                    duplexAvailability.enabled ? globalSettings.sidesMode : 'simplex',
                  );
                  onFlipModeChange(globalSettings.flipMode);
                }
              }}
            />
          </div>
          <div className="setting-segmented three-cols">
            <button
              type="button"
              className={`seg-btn ${sidesMode === 'simplex' ? 'active' : ''}`}
              onClick={() => {
                if (duplexAvailability.enabled) onUseCustomSidesChange(true);
                onSidesModeChange('simplex');
              }}
            >
              单面
            </button>
            <button
              type="button"
              disabled={!duplexAvailability.enabled}
              className={`seg-btn ${sidesMode === 'duplex' && flipMode === 'longEdge' ? 'active' : ''}`}
              onClick={() => {
                onUseCustomSidesChange(true);
                onSidesModeChange('duplex');
                onFlipModeChange('longEdge');
              }}
            >
              双面长边
            </button>
            <button
              type="button"
              disabled={!duplexAvailability.enabled}
              className={`seg-btn ${sidesMode === 'duplex' && flipMode === 'shortEdge' ? 'active' : ''}`}
              onClick={() => {
                onUseCustomSidesChange(true);
                onSidesModeChange('duplex');
                onFlipModeChange('shortEdge');
              }}
            >
              双面短边
            </button>
          </div>
          {!duplexAvailability.enabled && (
            <div className="drawer-inline-hint">
              {duplexAvailability.reason ?? '当前不可使用双面'}；按单面计算。
            </div>
          )}
        </div>

        <div
          className={`drawer-param-cell ${useCustomPaperSource ? 'is-overridden' : 'is-inherited'}`}
        >
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Inbox size={14} />
              <Typography.Text strong className="drawer-param-title">
                纸张来源
              </Typography.Text>
              <span className={`drawer-override-pill ${useCustomPaperSource ? 'active' : ''}`}>
                {useCustomPaperSource ? '已覆盖' : '继承默认'}
              </span>
            </div>
            <Switch
              size="small"
              checked={useCustomPaperSource}
              onChange={(checked) => {
                onUseCustomPaperSourceChange(checked);
                if (!checked) {
                  onPaperSourceChange(
                    paperSourceAvailability.enabled
                      ? resolvePaperSourceChoiceCode(printer, globalSettings.paperSource)
                      : null,
                  );
                }
              }}
              disabled={!paperSourceAvailability.enabled}
            />
          </div>
          {paperSourceAvailability.enabled && paperSourceSelectOptions.length > 0 ? (
            <FloatingSelect
              value={paperSourceSelectValue}
              options={paperSourceSelectOptions}
              onSelect={(nextVal) => {
                onUseCustomPaperSourceChange(true);
                onPaperSourceChange(nextVal === AUTO_PAPER_VALUE ? null : Number(nextVal));
              }}
              ariaLabel="单文件纸张来源"
              triggerClassName="printer-selector-btn drawer-paper-select"
              triggerTitle="选择此文件的进纸盒"
              triggerContent={
                <>
                  <span className="printer-active-name">
                    {describePaperSource(printer, paperSource, paperSourceLabels)}
                  </span>
                  <ChevronDown size={15} className="caret-icon" />
                </>
              }
            />
          ) : (
            <div className="drawer-inline-hint is-warning">
              {paperSourceAvailability.reason ?? '当前文件无法指定纸张来源，将按打印机默认进纸'}
            </div>
          )}
        </div>

        <div
          className={`drawer-param-cell is-full-span ${useCustomPageScale ? 'is-overridden' : 'is-inherited'}`}
        >
          <div className="drawer-field-head">
            <div className="field-title-group">
              <Maximize2 size={14} />
              <Typography.Text strong className="drawer-param-title">
                页面缩放
              </Typography.Text>
              <span className={`drawer-override-pill ${useCustomPageScale ? 'active' : ''}`}>
                {useCustomPageScale ? '已覆盖' : '继承默认'}
              </span>
            </div>
            <Switch
              size="small"
              checked={useCustomPageScale}
              onChange={(checked) => {
                onUseCustomPageScaleChange(checked);
                if (!checked) {
                  onPageScaleModeChange(
                    pageScaleAvailability.enabled ? globalSettings.pageScaleMode : 'fit',
                  );
                }
              }}
              disabled={!pageScaleAvailability.enabled || isHandoutLayout}
            />
          </div>
          <div className="setting-segmented three-cols">
            {(
              [
                { value: 'fit', label: '适合页面（防裁切）' },
                { value: 'actual', label: '实际大小（100%）' },
                { value: 'shrink', label: '仅缩小超幅页' },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={!pageScaleAvailability.enabled || isHandoutLayout}
                className={`seg-btn ${pageScaleMode === option.value ? 'active' : ''}`}
                onClick={() => {
                  onUseCustomPageScaleChange(true);
                  onPageScaleModeChange(option.value);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          {!pageScaleAvailability.enabled && (
            <div className="drawer-inline-hint">
              {pageScaleAvailability.reason ?? '当前文件类型默认按适合页面输出'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
