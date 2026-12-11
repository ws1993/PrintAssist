import { describe, expect, it } from 'vitest';
import {
  createDefaultGlobalSettings,
  GLOBAL_SETTINGS_STORAGE_KEY,
  parseStoredGlobalSettings,
  type PrintSettings,
} from './printSettings';

const fallback = createDefaultGlobalSettings('系统默认打印机');

function stored(overrides: Partial<PrintSettings>): string {
  return JSON.stringify({ ...fallback, ...overrides });
}

describe('GLOBAL_SETTINGS_STORAGE_KEY', () => {
  it('使用 printSettings 作为持久化键', () => {
    expect(GLOBAL_SETTINGS_STORAGE_KEY).toBe('printSettings');
  });
});

describe('parseStoredGlobalSettings', () => {
  it('无存储内容时返回回退值', () => {
    expect(parseStoredGlobalSettings(null, fallback)).toEqual(fallback);
    expect(parseStoredGlobalSettings('', fallback)).toEqual(fallback);
  });

  it('JSON 损坏时返回回退值', () => {
    expect(parseStoredGlobalSettings('{not json', fallback)).toEqual(fallback);
  });

  it('顶层不是对象时返回回退值', () => {
    expect(parseStoredGlobalSettings('"abc"', fallback)).toEqual(fallback);
    expect(parseStoredGlobalSettings('123', fallback)).toEqual(fallback);
    expect(parseStoredGlobalSettings('null', fallback)).toEqual(fallback);
  });

  it('完整设置原样读回', () => {
    const saved: PrintSettings = {
      printerName: 'HP LaserJet',
      colorMode: 'color',
      sidesMode: 'simplex',
      flipMode: 'shortEdge',
      copies: 3,
      pageRange: { mode: 'custom', expression: '1,3,5-8' },
    };

    expect(parseStoredGlobalSettings(JSON.stringify(saved), fallback)).toEqual(saved);
  });

  it('单面与短边偏好能跨重启保留', () => {
    const raw = stored({ sidesMode: 'simplex', flipMode: 'shortEdge' });
    const restored = parseStoredGlobalSettings(raw, createDefaultGlobalSettings());

    expect(restored.sidesMode).toBe('simplex');
    expect(restored.flipMode).toBe('shortEdge');
  });

  it('缺失字段逐项回退，已有字段保留', () => {
    const raw = JSON.stringify({ sidesMode: 'simplex' });
    const restored = parseStoredGlobalSettings(raw, fallback);

    expect(restored.sidesMode).toBe('simplex');
    expect(restored.printerName).toBe(fallback.printerName);
    expect(restored.colorMode).toBe(fallback.colorMode);
    expect(restored.flipMode).toBe(fallback.flipMode);
    expect(restored.copies).toBe(fallback.copies);
    expect(restored.pageRange).toEqual(fallback.pageRange);
  });

  it('非法枚举值回退到默认值', () => {
    const raw = JSON.stringify({
      colorMode: 'sepia',
      sidesMode: 'tumble',
      flipMode: 'diagonal',
    });
    const restored = parseStoredGlobalSettings(raw, fallback);

    expect(restored.colorMode).toBe(fallback.colorMode);
    expect(restored.sidesMode).toBe(fallback.sidesMode);
    expect(restored.flipMode).toBe(fallback.flipMode);
  });

  it('非法份数回退到默认值', () => {
    for (const copies of [0, -1, 1.5, 1000, Number.NaN, '3', null]) {
      const raw = JSON.stringify({ copies });
      expect(parseStoredGlobalSettings(raw, fallback).copies).toBe(fallback.copies);
    }
  });

  it('合法份数范围被接受', () => {
    expect(parseStoredGlobalSettings(JSON.stringify({ copies: 1 }), fallback).copies).toBe(1);
    expect(parseStoredGlobalSettings(JSON.stringify({ copies: 999 }), fallback).copies).toBe(999);
  });

  it('页码范围结构非法时逐项回退', () => {
    expect(parseStoredGlobalSettings(JSON.stringify({ pageRange: 'all' }), fallback).pageRange).toEqual(
      fallback.pageRange,
    );
    expect(
      parseStoredGlobalSettings(
        JSON.stringify({ pageRange: { mode: 'weird', expression: '1-2' } }),
        fallback,
      ).pageRange,
    ).toEqual({ mode: fallback.pageRange.mode, expression: '1-2' });
    expect(
      parseStoredGlobalSettings(JSON.stringify({ pageRange: { expression: 5 } }), fallback).pageRange,
    ).toEqual(fallback.pageRange);
  });

  it('打印机名非字符串时回退', () => {
    expect(parseStoredGlobalSettings(JSON.stringify({ printerName: 42 }), fallback).printerName).toBe(
      fallback.printerName,
    );
  });
});