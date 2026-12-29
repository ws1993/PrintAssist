import { describe, expect, it } from 'vitest';
import {
  MCP_DEFAULT_PORT,
  formatMcpUptime,
  formatUsagePercent,
  resolveMcpViewState,
  validateMcpPortInput,
} from './mcpSettings';

describe('MCP 设置与状态纯逻辑', () => {
  it('校验监听端口范围 1024–65535', () => {
    expect(validateMcpPortInput('')).toEqual({
      valid: false,
      port: null,
      error: '请输入端口号',
    });
    expect(validateMcpPortInput('abc').valid).toBe(false);
    expect(validateMcpPortInput('80').valid).toBe(false);
    expect(validateMcpPortInput('1023').valid).toBe(false);
    expect(validateMcpPortInput('65536').valid).toBe(false);
    expect(validateMcpPortInput('1024')).toEqual({
      valid: true,
      port: 1024,
      error: null,
    });
    expect(validateMcpPortInput(String(MCP_DEFAULT_PORT))).toEqual({
      valid: true,
      port: MCP_DEFAULT_PORT,
      error: null,
    });
    expect(validateMcpPortInput('65535')).toEqual({
      valid: true,
      port: 65535,
      error: null,
    });
  });

  it('正确派生 MCP 六种界面状态', () => {
    const base = {
      running: true,
      enabled: true,
      port: 38471,
      defaultPort: 38471,
      portOverriddenByEnv: false,
      endpoint: 'http://127.0.0.1:38471/mcp',
      healthEndpoint: 'http://127.0.0.1:38471/health',
      startedAt: 1000,
    };
    expect(resolveMcpViewState(undefined, false)).toBe('loading');
    expect(resolveMcpViewState(null, false)).toBe('unavailable');
    expect(resolveMcpViewState(base, true)).toBe('busy');
    expect(resolveMcpViewState(base, false)).toBe('running');
    expect(resolveMcpViewState({ ...base, running: false, enabled: false }, false)).toBe('stopped');
    expect(
      resolveMcpViewState(
        { ...base, running: false, lastError: '端口 38471 已被占用' },
        false,
      ),
    ).toBe('error');
  });

  it('将启动时间格式化为简洁中文时长', () => {
    const now = 1_700_000_000_000;
    expect(formatMcpUptime(null, now)).toBeNull();
    expect(formatMcpUptime(now - 20_000, now)).toBe('刚刚启动');
    expect(formatMcpUptime(now - 5 * 60_000, now)).toBe('已运行 5 分钟');
    expect(formatMcpUptime(now - 125 * 60_000, now)).toBe('已运行 2 小时 5 分钟');
    expect(formatMcpUptime(now - 26 * 3600_000, now)).toBe('已运行 1 天 2 小时');
  });

  it('容量占用百分比安全钳制在 0–100', () => {
    expect(formatUsagePercent(0, 100)).toBe(0);
    expect(formatUsagePercent(1, 10000)).toBe(2);
    expect(formatUsagePercent(50, 100)).toBe(50);
    expect(formatUsagePercent(200, 100)).toBe(100);
  });
});
