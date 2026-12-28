import { App as AntdApp, Button, Drawer, Space, Typography } from 'antd';
import { Check, Printer } from 'lucide-react';
import { useCallback } from 'react';
import type { QueueItem } from '../../domain/queueTypes';
import type { FileSettingsOverride, PrintSettings } from '../../domain/printSettings';
import type { SystemPrinter } from '../../shared/contracts/printer';
import type { PaperSourceLabelMap } from '../../domain/paperSourceLabels';
import { ExcelLayoutSection } from './ExcelLayoutSection';
import { FileMetaCard } from './FileMetaCard';
import { PagePreviewModal } from './PagePreviewModal';
import { PageRangeSection } from './PageRangeSection';
import { PptLayoutSection } from './PptLayoutSection';
import { PrintOverrideSection } from './PrintOverrideSection';
import { useFileSettingsDraft } from './useFileSettingsDraft';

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
  /** 用户在预览前输入了 PDF 打开密码：回写队列条目供逐页渲染与打印复用。 */
  onPasswordResolved?: (password: string) => void;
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
  onPasswordResolved,
}: FileSettingsDrawerProps) {
  const { message, modal } = AntdApp.useApp();

  const draft = useFileSettingsDraft({
    open,
    item,
    globalSettings,
    duplexEnabled,
    printer,
    paperSourceLabels,
    onValidationError: (errorMessage) => {
      message.error(errorMessage);
    },
    onPasswordResolved,
  });

  const forceCloseDrawer = useCallback(() => {
    draft.setPreviewPage(null);
    onClose();
  }, [draft.setPreviewPage, onClose]);

  const handleDrawerClose = useCallback(() => {
    if (!draft.isDirty) {
      forceCloseDrawer();
      return;
    }
    modal.confirm({
      title: '放弃未保存的设置修改？',
      content: '当前单文件参数已修改但尚未保存，关闭后将保留原有设置。',
      okText: '放弃修改',
      cancelText: '继续编辑',
      okButtonProps: { danger: true },
      onOk: () => forceCloseDrawer(),
    });
  }, [draft.isDirty, forceCloseDrawer, modal]);

  const handleSave = () => {
    const nextOverride = draft.buildOverride();
    if (!nextOverride) return;
    // 该文件类型无法下发纸盒时说清楚，避免「提示保存成功却没有变化」。
    if (!draft.paperSourceAvailability.enabled && item?.override.paperSource !== undefined) {
      message.warning(
        `${draft.paperSourceAvailability.reason ?? '该文件类型不支持纸张来源'}；原有纸张来源设置已清除`,
      );
    }
    onSave(nextOverride, draft.preparedPreview?.pageCount);
    draft.setPreviewPage(null);
    onClose();
  };

  const handlePrint = () => {
    if (!onPrint || draft.hasInvalidExpression || draft.isEmptySelection) return;
    const nextOverride = draft.buildOverride();
    if (nextOverride) onPrint(nextOverride);
  };

  const printDisabled =
    !onPrint || !item || draft.hasInvalidExpression || draft.isEmptySelection;

  return (
    <>
      <Drawer
        title="单文件高级设置"
        open={open}
        onClose={handleDrawerClose}
        width={620}
        destroyOnHidden
        className="file-settings-drawer"
        extra={
          <Space size={8}>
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
          <FileMetaCard
            item={item}
            isPageCountKnown={draft.isPageCountKnown}
            actualPages={draft.actualPages}
          />
        )}

        <Typography.Paragraph type="secondary" className="drawer-help-text">
          点选下方参数会自动开启单文件覆盖，关闭开关可随时恢复继承公共默认设置。
        </Typography.Paragraph>

        {draft.isExcel && (
          <ExcelLayoutSection
            excelScaleMode={draft.excelScaleMode}
            excelOrientation={draft.excelOrientation}
            onScaleModeChange={draft.setExcelScaleMode}
            onOrientationChange={draft.setExcelOrientation}
          />
        )}

        {draft.isPpt && (
          <PptLayoutSection
            pptLayout={draft.pptLayout}
            isHandoutLayout={draft.isHandoutLayout}
            onPptLayoutChange={draft.setPptLayout}
          />
        )}

        <PageRangeSection
          item={item}
          useCustomPages={draft.useCustomPages}
          pageRangeSupported={draft.pageRangeSupported}
          isPageCountKnown={draft.isPageCountKnown}
          actualPages={draft.actualPages}
          rangeQuickMode={draft.rangeQuickMode}
          pageExpression={draft.pageExpression}
          selectedPagesList={draft.selectedPagesList}
          selectedPageSet={draft.selectedPageSet}
          hasInvalidExpression={draft.hasInvalidExpression}
          selectionError={draft.selectionState.error}
          isEmptySelection={draft.isEmptySelection}
          previewable={draft.previewable}
          preparedPreview={draft.preparedPreview}
          previewState={draft.previewState}
          onCustomPagesToggle={draft.handleCustomPagesToggle}
          onQuickModeChange={draft.handleQuickModeChange}
          onPageExpressionChange={draft.handlePageExpressionChange}
          onInvertSelection={draft.handleInvertSelection}
          onClearSelection={() => draft.updateSelection([])}
          onTogglePage={draft.handleTogglePage}
          onPreviewPage={draft.setPreviewPage}
          onRetryPreview={draft.retryPreview}
          onCloseDrawer={handleDrawerClose}
        />

        <PrintOverrideSection
          globalSettings={globalSettings}
          colorEnabled={colorEnabled}
          duplexAvailability={draft.duplexAvailability}
          paperSourceAvailability={draft.paperSourceAvailability}
          paperSourceChoices={draft.paperSourceChoices}
          printer={printer}
          paperSourceLabels={paperSourceLabels}
          pageScaleAvailability={draft.pageScaleAvailability}
          isHandoutLayout={draft.isHandoutLayout}
          useCustomColor={draft.useCustomColor}
          onUseCustomColorChange={draft.setUseCustomColor}
          colorMode={draft.colorMode}
          onColorModeChange={draft.setColorMode}
          useCustomCopies={draft.useCustomCopies}
          onUseCustomCopiesChange={draft.setUseCustomCopies}
          copies={draft.copies}
          onCopiesChange={draft.setCopies}
          onSetCopies={draft.setCopies}
          useCustomSides={draft.useCustomSides}
          onUseCustomSidesChange={draft.setUseCustomSides}
          sidesMode={draft.sidesMode}
          onSidesModeChange={draft.setSidesMode}
          flipMode={draft.flipMode}
          onFlipModeChange={draft.setFlipMode}
          useCustomPaperSource={draft.useCustomPaperSource}
          onUseCustomPaperSourceChange={draft.setUseCustomPaperSource}
          paperSource={draft.paperSource}
          onPaperSourceChange={draft.setPaperSource}
          useCustomPageScale={draft.useCustomPageScale}
          onUseCustomPageScaleChange={draft.setUseCustomPageScale}
          pageScaleMode={draft.pageScaleMode}
          onPageScaleModeChange={draft.setPageScaleMode}
        />
      </Drawer>

      {draft.preparedPreview && draft.previewPage !== null && (
        <PagePreviewModal
          pdfPath={draft.preparedPreview.pdfPath}
          password={draft.preparedPreview.password}
          pageCount={draft.preparedPreview.pageCount}
          pageNumber={draft.previewPage}
          selected={draft.selectedPageSet.has(draft.previewPage)}
          onClose={() => draft.setPreviewPage(null)}
          onPageChange={draft.setPreviewPage}
          onTogglePage={draft.handleTogglePage}
        />
      )}
    </>
  );
}
