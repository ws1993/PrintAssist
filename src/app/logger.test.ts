import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appendLogEntries = vi.hoisted(() =>
  vi.fn(async (_entries: unknown[]) => undefined),
);

vi.mock('../api/nativeBridge', () => ({
  appendLogEntries,
}));

import {
  describeError,
  flushLogs,
  logError,
  logInfo,
  logWarn,
  resetLoggerForTests,
} from './logger';

beforeEach(() => {
  vi.useFakeTimers();
  appendLogEntries.mockReset();
  appendLogEntries.mockResolvedValue(undefined);
  resetLoggerForTests();
});

afterEach(() => {
  resetLoggerForTests();
  vi.useRealTimers();
});

describe('前端日志采集', () => {
  it('攒批上报：400ms 后一次性提交 info / warn 条目', async () => {
    logInfo('print', '开始打印：2 个文件');
    logWarn('update', '检查更新失败', new Error('网络不可用'));
    expect(appendLogEntries).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(400);

    expect(appendLogEntries).toHaveBeenCalledTimes(1);
    const entries = appendLogEntries.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      level: 'info',
      category: 'print',
      message: '开始打印：2 个文件',
    });
    expect(entries[1].level).toBe('warn');
    expect(String(entries[1].detail)).toContain('网络不可用');
  });

  it('后端上报失败时不抛出异常（日志不影响业务）', async () => {
    appendLogEntries.mockRejectedValueOnce(new Error('磁盘写入失败'));
    logError('print', '打印失败');
    await vi.advanceTimersByTimeAsync(400);
    expect(appendLogEntries).toHaveBeenCalledTimes(1);
  });

  it('缓冲超过上限时丢弃最旧条目', async () => {
    for (let index = 0; index < 105; index += 1) {
      logInfo('queue', `第 ${index} 条`);
    }
    await vi.advanceTimersByTimeAsync(400);
    const entries = appendLogEntries.mock.calls[0][0] as Array<{ message: string }>;
    expect(entries).toHaveLength(100);
    expect(entries[0].message).toBe('第 5 条');
    expect(entries[99].message).toBe('第 104 条');
  });

  it('flushLogs 立即上报并清空缓冲', async () => {
    logInfo('app', '界面就绪');
    await flushLogs();
    expect(appendLogEntries).toHaveBeenCalledTimes(1);
    await flushLogs();
    expect(appendLogEntries).toHaveBeenCalledTimes(1);
  });

  it('describeError 输出可读的一行描述', () => {
    expect(describeError('纯文本错误')).toBe('纯文本错误');
    expect(describeError(new Error('连接超时'))).toContain('Error: 连接超时');
    expect(describeError({ code: 42 })).toContain('42');
  });
});
