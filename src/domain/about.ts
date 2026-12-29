/**
 * 「关于」弹窗的静态事实源：外部链接、许可名称与诊断信息拼装。
 *
 * 这里只放纯数据与纯函数，方便单测；渲染在 src/features/about/AboutModal.tsx。
 */

export const APP_REPOSITORY_URL = 'https://github.com/ws1993/PrintAssist';

export const ABOUT_LINKS = {
  repository: APP_REPOSITORY_URL,
  issues: `${APP_REPOSITORY_URL}/issues`,
  newIssue: `${APP_REPOSITORY_URL}/issues/new/choose`,
  releases: `${APP_REPOSITORY_URL}/releases`,
  changelog: `${APP_REPOSITORY_URL}/blob/main/CHANGELOG.md`,
  license: `${APP_REPOSITORY_URL}/blob/main/LICENSE`,
  thirdPartyNotices: `${APP_REPOSITORY_URL}/blob/main/THIRD-PARTY-NOTICES.md`,
  polyformLicense: 'https://polyformproject.org/licenses/noncommercial/1.0.0/',
} as const;

export const LICENSE_SUMMARY = '非商业使用许可（参照 PolyForm Noncommercial License 1.0.0）';

export interface RuntimeEnvironment {
  system: string;
  webview: string;
}

const WINDOWS_NT_LABELS: Record<string, string> = {
  '10.0': 'Windows 10 / 11',
  '6.3': 'Windows 8.1',
  '6.2': 'Windows 8',
  '6.1': 'Windows 7',
};

/** 从 WebView2 的 UA 里还原操作系统与 WebView2 版本，仅用于问题反馈。 */
export function describeRuntime(userAgent: string): RuntimeEnvironment {
  const ntVersion = userAgent.match(/Windows NT ([\d.]+)/)?.[1];
  const system = ntVersion ? (WINDOWS_NT_LABELS[ntVersion] ?? `Windows NT ${ntVersion}`) : '未知';

  const edgeVersion = userAgent.match(/\bEdg\/([\d.]+)/)?.[1];
  const chromeVersion = userAgent.match(/\bChrome\/([\d.]+)/)?.[1];
  const webview = edgeVersion
    ? `WebView2 ${edgeVersion}`
    : chromeVersion
      ? `Chromium ${chromeVersion}`
      : '未知';

  return { system, webview };
}

export interface DiagnosticsInput {
  appVersion: string;
  userAgent: string;
  selectedPrinterName?: string | null;
  /** 内置 MCP 服务端点；未运行时省略。 */
  mcpEndpoint?: string | null;
}

/** 复制到剪贴板的诊断文本，贴进 Issue 即可复现运行环境。 */
export function buildDiagnosticsText(input: DiagnosticsInput): string {
  const runtime = describeRuntime(input.userAgent);
  const lines = [
    '打印助手 PrintAssist 诊断信息',
    `应用版本：v${input.appVersion}`,
    `系统版本：${runtime.system}`,
    `渲染引擎：${runtime.webview}`,
    `当前打印机：${input.selectedPrinterName?.trim() || '未选择'}`,
  ];
  if (input.mcpEndpoint) {
    lines.push(`内置 MCP：${input.mcpEndpoint}`);
  }
  return lines.join('\n');
}
