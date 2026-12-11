import { describe, expect, it } from 'vitest';
import {
  MAX_PAPER_SOURCE_LABEL_LENGTH,
  labelsForPrinter,
  normalizePaperSourceLabel,
  PAPER_SOURCE_LABELS_STORAGE_KEY,
  parsePaperSourceLabelStore,
  setPaperSourceLabel,
} from './paperSourceLabels';

describe('PAPER_SOURCE_LABELS_STORAGE_KEY', () => {
  it('使用独立键，不与打印设置混存', () => {
    expect(PAPER_SOURCE_LABELS_STORAGE_KEY).toBe('paperSourceLabels');
  });
});

describe('normalizePaperSourceLabel', () => {
  it('去首尾空白', () => {
    expect(normalizePaperSourceLabel('  A4  ')).toBe('A4');
  });

  it('超长截断', () => {
    expect(normalizePaperSourceLabel('A4A4A4A4A4A4A4A4A4')).toHaveLength(
      MAX_PAPER_SOURCE_LABEL_LENGTH,
    );
  });

  it('全空白视为不标注', () => {
    expect(normalizePaperSourceLabel('   ')).toBe('');
  });
});

describe('parsePaperSourceLabelStore', () => {
  it('空内容返回空表', () => {
    expect(parsePaperSourceLabelStore(null)).toEqual({});
    expect(parsePaperSourceLabelStore('')).toEqual({});
  });

  it('JSON 损坏时返回空表', () => {
    expect(parsePaperSourceLabelStore('{not json')).toEqual({});
    expect(parsePaperSourceLabelStore('"abc"')).toEqual({});
  });

  it('正常内容原样读回', () => {
    const raw = JSON.stringify({ 'FUJI XEROX': { '258': 'A4', '259': 'A3' } });
    expect(parsePaperSourceLabelStore(raw)).toEqual({ 'FUJI XEROX': { '258': 'A4', '259': 'A3' } });
  });

  it('丢弃非数字纸盒键与非字符串标注', () => {
    const raw = JSON.stringify({
      打印机: { '258': 'A4', tray: 'A3', '259': 42, '260': '   ' },
    });
    expect(parsePaperSourceLabelStore(raw)).toEqual({ 打印机: { '258': 'A4' } });
  });

  it('某台打印机全是脏数据时不留下空对象', () => {
    const raw = JSON.stringify({ 打印机A: { tray: 'A4' }, 打印机B: { '7': 'B5' } });
    expect(parsePaperSourceLabelStore(raw)).toEqual({ 打印机B: { '7': 'B5' } });
  });
});

describe('labelsForPrinter', () => {
  it('按打印机名隔离', () => {
    const store = { 甲: { '258': 'A4' }, 乙: { '258': 'A3' } };
    expect(labelsForPrinter(store, '甲')).toEqual({ '258': 'A4' });
    expect(labelsForPrinter(store, '乙')).toEqual({ '258': 'A3' });
    expect(labelsForPrinter(store, '丙')).toEqual({});
    expect(labelsForPrinter(store, '')).toEqual({});
  });
});

describe('setPaperSourceLabel', () => {
  it('写入后能读回', () => {
    const next = setPaperSourceLabel({}, '甲', 258, 'A4');
    expect(labelsForPrinter(next, '甲')).toEqual({ '258': 'A4' });
  });

  it('空白标注等于删除该条', () => {
    const withLabel = setPaperSourceLabel({}, '甲', 258, 'A4');
    const cleared = setPaperSourceLabel(withLabel, '甲', 258, '  ');
    expect(labelsForPrinter(cleared, '甲')).toEqual({});
    expect(cleared).toEqual({});
  });

  it('删掉最后一条时连打印机键一起清掉', () => {
    const withLabel = setPaperSourceLabel({}, '甲', 258, 'A4');
    const otherPrinter = setPaperSourceLabel(withLabel, '乙', 7, 'B5');
    const cleared = setPaperSourceLabel(otherPrinter, '甲', 258, '');
    expect(Object.keys(cleared)).toEqual(['乙']);
  });

  it('不会影响其它打印机的标注', () => {
    const base = setPaperSourceLabel({}, '乙', 7, 'B5');
    const next = setPaperSourceLabel(base, '甲', 258, 'A4');
    expect(labelsForPrinter(next, '乙')).toEqual({ '7': 'B5' });
  });

  it('内容未变化时返回原引用，避免多余写盘', () => {
    const base = setPaperSourceLabel({}, '甲', 258, 'A4');
    expect(setPaperSourceLabel(base, '甲', 258, 'A4')).toBe(base);
    expect(setPaperSourceLabel(base, '甲', 258, '  A4  ')).toBe(base);
  });

  it('没有打印机名时不写入', () => {
    const base = { 甲: { '258': 'A4' } };
    expect(setPaperSourceLabel(base, '', 258, 'A3')).toBe(base);
  });
});
