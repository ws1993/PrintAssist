import { App as AntdApp } from 'antd';
import { useEffect, useState } from 'react';
import { checkForAppUpdate, isTauriRuntime } from '../api/nativeBridge';
import { getProxyConfig, type ProxySettings } from '../domain/proxySettings';
import type { UpdateInfo } from '../features/update/UpdateModal';
import { logWarn } from './logger';

export interface UseAppUpdateOptions {
  proxySettings: ProxySettings;
}

export function useAppUpdate({ proxySettings }: UseAppUpdateOptions) {
  const { message } = AntdApp.useApp();
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [pendingUpdateInfo, setPendingUpdateInfo] = useState<UpdateInfo | null>(null);

  const promptInstallUpdate = (updateInfo: UpdateInfo) => {
    setPendingUpdateInfo(updateInfo);
    setUpdateModalOpen(true);
  };

  const runUpdateCheck = async (options?: { silent?: boolean }) => {
    const silent = options?.silent ?? false;
    try {
      const proxyConfig = getProxyConfig(proxySettings);
      const updateInfo = await checkForAppUpdate({
        useSystemProxy: proxyConfig.useSystemProxy,
        customProxyUrl: proxyConfig.customProxyUrl,
        username: proxyConfig.username,
        password: proxyConfig.password,
      });
      if (!updateInfo.available) {
        if (!silent) message.success('当前已是最新版本');
        return;
      }
      promptInstallUpdate(updateInfo);
    } catch (error) {
      logWarn('update', silent ? '启动时检查更新失败' : '检查更新失败', error);
      if (!silent) message.error(error instanceof Error ? error.message : '检查更新失败');
    }
  };

  const handleCheckUpdate = async () => {
    await runUpdateCheck({ silent: false });
  };

  const closeUpdateModal = () => {
    setUpdateModalOpen(false);
    setPendingUpdateInfo(null);
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const startupCheckTimer = window.setTimeout(() => {
      if (!cancelled) void runUpdateCheck({ silent: true });
    }, 800);
    return () => {
      cancelled = true;
      window.clearTimeout(startupCheckTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    updateModalOpen,
    pendingUpdateInfo,
    handleCheckUpdate,
    closeUpdateModal,
  };
}
