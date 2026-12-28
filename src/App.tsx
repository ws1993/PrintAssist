import { App as AntdApp, Button, ConfigProvider, Modal } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { UploadCloud } from 'lucide-react';
import { useReducer, useState } from 'react';
import { useAppUpdate } from './app/useAppUpdate';
import { useBatchPageRange } from './app/useBatchPageRange';
import { createInitialQueueState, usePersistedSettings } from './app/usePersistedSettings';
import { usePrefersReducedMotion } from './app/usePrefersReducedMotion';
import { usePrintExecution } from './app/usePrintExecution';
import { usePrinterSelection } from './app/usePrinterSelection';
import { useQueueIngest } from './app/useQueueIngest';
import { AppHeader } from './components/AppHeader';
import { ControlRail } from './components/ControlRail';
import { getProxyConfig } from './domain/proxySettings';
import { SORT_FIELD_LABELS } from './domain/queueSort';
import { PrintQueue } from './features/queue/PrintQueue';
import { queueReducer } from './features/queue/queueReducer';
import { PrintSummary } from './features/results/PrintSummary';
import { FileSettingsDrawer } from './features/settings/FileSettingsDrawer';
import { PdfPasswordPromptProvider } from './features/settings/PdfPasswordPrompt';
import { ProxySettingsPanel } from './features/settings/ProxySettingsPanel';
import { QuickPreviewModal } from './features/settings/QuickPreviewModal';
import { UpdateModal } from './features/update/UpdateModal';
import { AboutModal } from './features/about/AboutModal';

export function App() {
  // 系统开启「减少动画」时关闭 antd 自身动效：这是 antd 支持的降级入口，
  // 不会破坏浮层定位（用 CSS 压缩 antd 动画会让弹层停在入场起始帧而无法定位）。
  const prefersReducedMotion = usePrefersReducedMotion();

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          motion: !prefersReducedMotion,
          colorPrimary: '#1e5eff',
          colorText: '#0f172a',
          colorBorder: '#e2e8f0',
          colorBorderSecondary: '#f1f5f9',
          colorBgContainer: '#ffffff',
          colorBgLayout: '#f4f6fa',
          borderRadius: 10,
          borderRadiusLG: 14,
          borderRadiusSM: 6,
          borderRadiusXS: 4,
          controlHeight: 34,
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei UI", sans-serif',
          boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04), 0 1px 2px rgba(15, 23, 42, 0.02)',
        },
      }}
    >
      <AntdApp>
        <PdfPasswordPromptProvider>
          <PrintAssistWorkbench />
        </PdfPasswordPromptProvider>
      </AntdApp>
    </ConfigProvider>
  );
}

function PrintAssistWorkbench() {
  const { message, modal } = AntdApp.useApp();
  const [queueState, dispatch] = useReducer(queueReducer, undefined, createInitialQueueState);
  const [settingsItemId, setSettingsItemId] = useState<string | null>(null);
  const [previewItemId, setPreviewItemId] = useState<string | null>(null);
  const [proxyModalOpen, setProxyModalOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  const persisted = usePersistedSettings(queueState.sortRule);

  const printerState = usePrinterSelection({
    globalSettings: persisted.globalSettings,
    setGlobalSettings: persisted.setGlobalSettings,
  });

  const ingest = useQueueIngest({
    items: queueState.items,
    dispatch,
  });

  const printExec = usePrintExecution({
    queueState,
    dispatch,
    globalSettings: persisted.globalSettings,
    selectedPrinter: printerState.selectedPrinter,
    availability: printerState.availability,
    onCloseSettingsDrawer: () => setSettingsItemId(null),
  });

  const batchRange = useBatchPageRange({
    items: queueState.items,
    dispatch,
  });

  const appUpdate = useAppUpdate({
    proxySettings: persisted.proxySettings,
  });

  const settingsItem = queueState.items.find((item) => item.id === settingsItemId) ?? null;
  // 快捷预览：文件被移除时预览自动关闭，不会停留在已失效的目标上。
  const previewItem = queueState.items.find((item) => item.id === previewItemId) ?? null;

  const handleShortcutsHelp = () => {
    modal.info({
      title: '常用操作指南',
      content: (
        <div className="guide-modal-list">
          <p>
            • <strong>多入口追加</strong>：支持拖放文件/文件夹、页面内选择，或在 Windows 资源管理器中右键多选文件/文件夹使用“打印助手”及“发送到”追加到当前批次。
          </p>
          <p>
            • <strong>就地微调与预览</strong>：双击文件行可快速预览；点击行内「黑白/彩色」「单/双面」芯片直接切换，有覆盖时可一键点「恢复默认」回到公共设置。
          </p>
          <p>
            • <strong>先勾选再批量设置</strong>：勾选文件（支持按住 Shift 区间连选）后，顶部「批量设置」与「批量删除」点亮，可一次性套用页码范围、色彩、双面、纸盒、缩放、Excel/PPT 版面与份数。
          </p>
          <p>
            • <strong>装订顺序</strong>：默认按文件名自然排序自动归位；按住行首手柄拖拽可手动定序，手动调整后可点「恢复自动归位」回到规则顺序。
          </p>
        </div>
      ),
      okText: '知道了',
    });
  };

  return (
    <>
      <div className="app-shell-root">
        <AppHeader
          isPrinting={queueState.isPrinting}
          isPaused={queueState.isPaused}
          batchProgress={printExec.batchProgress}
          itemCount={queueState.items.length}
          selectedPrinter={printerState.selectedPrinter}
          printEnabled={printerState.availability.printEnabled}
          loadingPrinters={printerState.loadingPrinters}
          onShortcutsHelp={handleShortcutsHelp}
          onOpenProxyModal={() => setProxyModalOpen(true)}
          onCheckUpdate={() => void appUpdate.handleCheckUpdate()}
          onOpenAbout={() => setAboutOpen(true)}
        />

        <div className="app-body">
          <ControlRail
            isDragOver={ingest.isDragOver}
            isPrinting={queueState.isPrinting}
            printers={printerState.printers}
            globalSettings={persisted.globalSettings}
            effectiveGlobalSettings={printerState.effectiveGlobalSettings}
            loadingPrinters={printerState.loadingPrinters}
            onRefreshPrinters={() => void printerState.refreshPrinters({ notify: true })}
            paperSourceLabels={persisted.currentPaperSourceLabels}
            onDragOver={(event) => {
              event.preventDefault();
              ingest.setIsDragOver(true);
            }}
            onDragLeave={() => ingest.setIsDragOver(false)}
            onDrop={ingest.handleDrop}
            onPickFiles={() => void ingest.handlePickFiles()}
            onPickFolder={() => void ingest.handlePickFolder()}
            onGlobalSettingsChange={persisted.setGlobalSettings}
            onPaperSourceLabelChange={persisted.handlePaperSourceLabelChange}
          />

          <main
            className="main-workspace"
            onDragOver={(event) => {
              event.preventDefault();
              ingest.setIsDragOver(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                ingest.setIsDragOver(false);
              }
            }}
            onDrop={ingest.handleDrop}
          >
            {ingest.isDragOver && (
              <div className="workspace-drop-overlay" aria-hidden="true">
                <div className="workspace-drop-card">
                  <UploadCloud size={28} />
                  <span>松开鼠标，将文件或文件夹追加到当前打印队列</span>
                </div>
              </div>
            )}

            <PrintQueue
              items={queueState.items}
              globalSettings={printerState.effectiveGlobalSettings}
              isPrinting={queueState.isPrinting}
              isPaused={queueState.isPaused}
              batchProgress={printExec.batchProgress}
              batchRangeProgressText={batchRange.batchRangeProgressText}
              colorEnabled={printerState.availability.colorEnabled}
              duplexEnabled={printerState.availability.duplexEnabled}
              printer={printerState.selectedPrinter}
              paperSourceLabels={persisted.currentPaperSourceLabels}
              printDisabled={!printerState.availability.printEnabled}
              summarySlot={
                <PrintSummary
                  summary={queueState.lastSummary}
                  onReprintSucceeded={() => void printExec.executeReprintSucceeded()}
                  onRetryFailed={() => {
                    const failedIds =
                      queueState.lastSummary?.results
                        .filter((result) => result.status === 'failed')
                        .map((result) => result.queueItemId) ?? [];
                    dispatch({ type: 'retry_failed', ids: failedIds });
                    void printExec.executePrint(true);
                  }}
                  onClearCompleted={() => {
                    dispatch({ type: 'clear_queue' });
                    message.success('已清空已完成批次');
                  }}
                  onDismiss={() => dispatch({ type: 'dismiss_summary' })}
                />
              }
              onRemove={(id) => dispatch({ type: 'remove_item', id })}
              onBatchRemove={(ids) => {
                dispatch({ type: 'batch_remove', ids });
                message.success(`已批量移除 ${ids.length} 个文件`);
              }}
              onOpenSettings={(id) => setSettingsItemId(id)}
              onPreview={(id) => setPreviewItemId(id)}
              onUpdateOverride={(id, override) =>
                dispatch({ type: 'update_override', id, override })
              }
              onApplyBatchPageRange={batchRange.handleApplyBatchPageRange}
              onBatchUpdateOverride={(ids, overridePatch) => {
                dispatch({ type: 'batch_update_override', ids, overridePatch });
                message.success(`已批量更新 ${ids.length} 个文件的打印设置`);
              }}
              onClearQueue={() => dispatch({ type: 'clear_queue' })}
              onStartPrint={() => void printExec.executePrint(false)}
              onPausePrint={() => void printExec.handlePausePrint()}
              onResumePrint={() => void printExec.handleResumePrint()}
              onCancelPrint={() => void printExec.handleCancelPrint()}
              onPickFiles={() => void ingest.handlePickFiles()}
              sortRule={queueState.sortRule}
              manualOrder={queueState.manualOrder}
              onApplySort={(rule) => {
                dispatch({ type: 'apply_sort', rule });
                message.success(
                  `已按${SORT_FIELD_LABELS[rule.field]}${rule.direction === 'asc' ? '正序' : '反序'}重排`,
                );
              }}
              onReorder={(id, toIndex) => dispatch({ type: 'reorder_item', id, toIndex })}
            />
          </main>
        </div>
      </div>

      <FileSettingsDrawer
        open={Boolean(settingsItem)}
        item={settingsItem}
        globalSettings={printerState.effectiveGlobalSettings}
        colorEnabled={printerState.availability.colorEnabled}
        duplexEnabled={printerState.availability.duplexEnabled}
        printer={printerState.selectedPrinter}
        paperSourceLabels={persisted.currentPaperSourceLabels}
        onClose={() => setSettingsItemId(null)}
        onSave={(override, resolvedPageCount) => {
          if (!settingsItem) return;
          dispatch({ type: 'update_override', id: settingsItem.id, override });
          if (typeof resolvedPageCount === 'number' && resolvedPageCount > 0) {
            dispatch({
              type: 'set_item_page_count',
              id: settingsItem.id,
              pageCount: resolvedPageCount,
            });
          }
          message.success('已保存单文件设置');
        }}
        onPrint={(override) => {
          if (settingsItem) void printExec.executeSinglePrint(settingsItem, override);
        }}
        onPasswordResolved={(password) => {
          if (settingsItem) {
            dispatch({ type: 'set_item_pdf_password', id: settingsItem.id, password });
          }
        }}
      />

      <QuickPreviewModal
        item={previewItem}
        onClose={() => setPreviewItemId(null)}
        onPasswordResolved={(password) => {
          if (previewItem) {
            dispatch({ type: 'set_item_pdf_password', id: previewItem.id, password });
          }
        }}
      />

      <Modal
        title="代理设置"
        open={proxyModalOpen}
        onCancel={() => setProxyModalOpen(false)}
        footer={
          <Button type="primary" onClick={() => setProxyModalOpen(false)}>
            确定
          </Button>
        }
        width={480}
        destroyOnHidden
      >
        <ProxySettingsPanel settings={persisted.proxySettings} onChange={persisted.setProxySettings} />
      </Modal>

      <UpdateModal
        open={appUpdate.updateModalOpen}
        updateInfo={appUpdate.pendingUpdateInfo}
        proxyConfig={getProxyConfig(persisted.proxySettings)}
        onClose={appUpdate.closeUpdateModal}
      />

      <AboutModal
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        onCheckUpdate={() => void appUpdate.handleCheckUpdate()}
        selectedPrinterName={printerState.selectedPrinter?.name}
      />
    </>
  );
}
