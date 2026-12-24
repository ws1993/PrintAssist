import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOG_RETENTION_DAYS,
  LOG_MAX_TOTAL_BYTES,
  LOG_RETENTION_OPTIONS,
  describeLogRetention,
  formatLogBytes,
  isLogRetentionDays,
  normalizeLogRetentionDays,
} from './logSettings';

describe('日志保留时长设置', () => {
  it('提供 14 / 30 / 90 / 180 天四档，默认 30 天', () => {
    expect([...LOG_RETENTION_OPTIONS]).toEqual([14, 30, 90, 180]);
    expect(DEFAULT_LOG_RETENTION_DAYS).toBe(30);
    expect(LOG_MAX_TOTAL_BYTES).toBe(50 * 1024 * 1024);
  });

  it('只接受四档合法值，其余回退默认', () => {
    expect(isLogRetentionDays(30)).toBe(true);
    expect(isLogRetentionDays(7)).toBe(false);
    expect(isLogRetentionDays('30')).toBe(false);
    expect(normalizeLogRetentionDays(180)).toBe(180);
    expect(normalizeLogRetentionDays(7)).toBe(30);
    expect(normalizeLogRetentionDays(undefined)).toBe(30);
  });

  it('档位文案与容量文案', () => {
    expect(describeLogRetention(14)).toBe('14 天');
    expect(describeLogRetention(180)).toBe('180 天');
    expect(formatLogBytes(0)).toBe('0 B');
    expect(formatLogBytes(1536)).toBe('2 KB');
    expect(formatLogBytes(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatLogBytes(50 * 1024 * 1024)).toBe('50 MB');
    expect(formatLogBytes(Number.NaN)).toBe('0 B');
  });
});
