import { describe, expect, it } from 'vitest';
import {
  ABOUT_LINKS,
  APP_REPOSITORY_URL,
  buildDiagnosticsText,
  describeRuntime,
} from './about';

const EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.86';

describe('关于页链接表', () => {
  it('仓库、Issue、发布与文档链接都指向同一个仓库', () => {
    for (const url of Object.values(ABOUT_LINKS)) {
      expect(url.startsWith('https://')).toBe(true);
    }
    expect(ABOUT_LINKS.issues).toBe(`${APP_REPOSITORY_URL}/issues`);
    expect(ABOUT_LINKS.newIssue).toBe(`${APP_REPOSITORY_URL}/issues/new/choose`);
    expect(ABOUT_LINKS.releases).toBe(`${APP_REPOSITORY_URL}/releases`);
    expect(ABOUT_LINKS.license).toContain('/blob/main/LICENSE');
  });
});

describe('运行环境解析', () => {
  it('从 WebView2 UA 解析系统与 WebView2 版本', () => {
    expect(describeRuntime(EDGE_UA)).toEqual({
      system: 'Windows 10 / 11',
      webview: 'WebView2 131.0.2903.86',
    });
  });

  it('无法识别时回退为未知，而不是抛错', () => {
    expect(describeRuntime('')).toEqual({ system: '未知', webview: '未知' });
  });
});

describe('诊断信息文本', () => {
  it('包含版本、系统、WebView2 与当前打印机', () => {
    const text = buildDiagnosticsText({
      appVersion: '1.0.16',
      userAgent: EDGE_UA,
      selectedPrinterName: 'HP LaserJet M1005',
    });
    expect(text).toContain('应用版本：v1.0.16');
    expect(text).toContain('系统版本：Windows 10 / 11');
    expect(text).toContain('渲染引擎：WebView2 131.0.2903.86');
    expect(text).toContain('当前打印机：HP LaserJet M1005');
  });

  it('未选择打印机或空白名称时写「未选择」', () => {
    const text = buildDiagnosticsText({ appVersion: '1.0.16', userAgent: EDGE_UA });
    expect(text).toContain('当前打印机：未选择');
    const blank = buildDiagnosticsText({
      appVersion: '1.0.16',
      userAgent: EDGE_UA,
      selectedPrinterName: '   ',
    });
    expect(blank).toContain('当前打印机：未选择');
  });

  it('运行中时附加内置 MCP 端点，未运行时省略该行', () => {
    const running = buildDiagnosticsText({
      appVersion: '1.0.16',
      userAgent: EDGE_UA,
      mcpEndpoint: 'http://127.0.0.1:38471/mcp',
    });
    expect(running).toContain('内置 MCP：http://127.0.0.1:38471/mcp');
    const stopped = buildDiagnosticsText({ appVersion: '1.0.16', userAgent: EDGE_UA });
    expect(stopped).not.toContain('内置 MCP');
  });
});
