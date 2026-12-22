import { describe, expect, it } from 'vitest';
import {
  calculateBatchMetrics,
  createDefaultGlobalSettings,
  buildPaperSourceChoices,
  describePaperSource,
  describePptLayout,
  isAutomaticPaperSource,
  GLOBAL_SETTINGS_STORAGE_KEY,
  mergePrintSettings,
  parseStoredGlobalSettings,
  resolvePageScaleAvailability,
  resolvePaperSourceAvailability,
  resolvePaperSourceChoiceCode,
  sanitizeSettingsForPrinter,
  supportsExcelPageOptions,
  supportsDuplexForKind,
  supportsPptLayout,
  type PrintSettings,
} from './printSettings';
import type { SystemPrinter } from '../shared/contracts/printer';

const fallback = createDefaultGlobalSettings('系统默认打印机');

function stored(overrides: Partial<PrintSettings>): string {
  return JSON.stringify({ ...fallback, ...overrides });
}

const printerFixture: SystemPrinter = {
  name: '测试打印机',
  portName: 'USB001',
  isDefault: true,
  state: 'ready',
  statusCode: 0,
  color: { support: 'supported', source: 'driver' },
  duplex: { support: 'supported', source: 'driver' },
  paperSources: [
    { code: 258, name: '纸盘1' },
    { code: 257, name: '手送纸盘' },
  ],
};

/** 驱动上报了「自动选择」的打印机。 */
const withAutoPrinter: SystemPrinter = {
  ...printerFixture,
  paperSources: [
    { code: 15, name: '自动选择' },
    { code: 258, name: '纸盘1' },
  ],
};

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
      paperSource: 258,
      pageScaleMode: 'actual',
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

describe('纸盒', () => {
  it('默认跟随打印机', () => {
    expect(createDefaultGlobalSettings().paperSource).toBeNull();
  });

  it('存储的编号能读回，null 保持 null', () => {
    expect(
      parseStoredGlobalSettings(JSON.stringify({ paperSource: 258 }), fallback).paperSource,
    ).toBe(258);
    expect(
      parseStoredGlobalSettings(JSON.stringify({ paperSource: null }), fallback).paperSource,
    ).toBeNull();
  });

  it('非法编号回退到回退值', () => {
    for (const paperSource of [0, -1, 1.5, '258', true]) {
      expect(parseStoredGlobalSettings(JSON.stringify({ paperSource }), fallback).paperSource).toBe(
        fallback.paperSource,
      );
    }
  });

  it('文件覆盖里的 null 会压过公共设置', () => {
    const globalSettings = { ...fallback, paperSource: 258 };
    expect(mergePrintSettings(globalSettings, { paperSource: null }).paperSource).toBeNull();
    expect(mergePrintSettings(globalSettings, {}).paperSource).toBe(258);
  });

  it('换打印机后不在新列表里的编号被清空', () => {
    const onlyFirstBin: SystemPrinter = {
      ...printerFixture,
      paperSources: [{ code: 258, name: '纸盘1' }],
    };

    expect(
      sanitizeSettingsForPrinter({ ...fallback, paperSource: 257 }, onlyFirstBin).paperSource,
    ).toBeNull();
    expect(
      sanitizeSettingsForPrinter({ ...fallback, paperSource: 258 }, onlyFirstBin).paperSource,
    ).toBe(258);
  });

  it('纯文本走 PDF 链路后可指定纸盒，未识别类型不可', () => {
    expect(
      resolvePaperSourceAvailability({ printer: printerFixture, kind: 'text' }).enabled,
    ).toBe(true);
    expect(
      resolvePaperSourceAvailability({ printer: printerFixture, kind: 'pdf' }).enabled,
    ).toBe(true);
    expect(
      resolvePaperSourceAvailability({ printer: printerFixture, kind: 'unknown' }).enabled,
    ).toBe(false);
  });

  it('驱动未上报时不可用', () => {
    const noBins: SystemPrinter = { ...printerFixture, paperSources: [] };
    expect(resolvePaperSourceAvailability({ printer: noBins, kind: 'pdf' }).enabled).toBe(false);
  });

  it('编号失效时如实提示', () => {
    expect(describePaperSource(printerFixture, 258)).toBe('纸盘1');
    expect(describePaperSource(printerFixture, 999)).toContain('已失效');
    expect(describePaperSource(printerFixture, null)).toBe('跟随打印机默认');
  });

  it('驱动有自动项时，自动项与「跟随打印机默认」合并成唯一一项', () => {
    expect(isAutomaticPaperSource('自动选择')).toBe(true);
    expect(isAutomaticPaperSource('Auto Select')).toBe(true);
    expect(isAutomaticPaperSource('纸盘1')).toBe(false);

    const choices = buildPaperSourceChoices(withAutoPrinter);
    expect(choices).toEqual([
      { code: null, label: '自动选择' },
      { code: 258, label: '纸盘1' },
    ]);
    // 缺省值 null 必须落在菜单项上，否则下拉会显示菜单里不存在的值。
    expect(choices.some((choice) => choice.code === null)).toBe(true);
    expect(choices.some((choice) => choice.code === 15)).toBe(false);
  });

  it('有自动项时 null 文案改用驱动自己的措辞', () => {
    expect(describePaperSource(withAutoPrinter, null)).toBe('自动选择');
    expect(describePaperSource(withAutoPrinter, 15)).toBe('自动选择');
    expect(describePaperSource(withAutoPrinter, 258)).toBe('纸盘1');
  });

  it('旧数据里的自动编号回落到 null 选项', () => {
    expect(resolvePaperSourceChoiceCode(withAutoPrinter, 15)).toBeNull();
    expect(resolvePaperSourceChoiceCode(withAutoPrinter, 258)).toBe(258);
    expect(
      sanitizeSettingsForPrinter({ ...fallback, paperSource: 15 }, withAutoPrinter).paperSource,
    ).toBeNull();
    expect(
      sanitizeSettingsForPrinter({ ...fallback, paperSource: 258 }, withAutoPrinter).paperSource,
    ).toBe(258);
  });

  it('驱动没有自动项时补一项「跟随打印机默认」', () => {
    const choices = buildPaperSourceChoices(printerFixture);
    expect(choices[0]).toEqual({ code: null, label: '跟随打印机默认' });
    expect(choices).toHaveLength(3);
  });

  it('驱动未上报纸盒时没有可选项', () => {
    expect(buildPaperSourceChoices({ ...printerFixture, paperSources: [] })).toEqual([]);
    expect(buildPaperSourceChoices(undefined)).toEqual([]);
  });
});

describe('页面缩放与 Excel 排版', () => {
  it('默认页面缩放模式为适合页面（fit）', () => {
    expect(createDefaultGlobalSettings().pageScaleMode).toBe('fit');
  });

  it('旧版持久化缺少 pageScaleMode 或非法值时回退到 fit', () => {
    expect(
      parseStoredGlobalSettings(JSON.stringify({ colorMode: 'color' }), fallback).pageScaleMode,
    ).toBe('fit');
    expect(
      parseStoredGlobalSettings(JSON.stringify({ pageScaleMode: 'stretch' }), fallback)
        .pageScaleMode,
    ).toBe('fit');
    expect(
      parseStoredGlobalSettings(JSON.stringify({ pageScaleMode: 'actual' }), fallback)
        .pageScaleMode,
    ).toBe('actual');
    expect(
      parseStoredGlobalSettings(JSON.stringify({ pageScaleMode: 'shrink' }), fallback)
        .pageScaleMode,
    ).toBe('shrink');
  });

  it('单文件 pageScaleMode 覆盖优先于公共设置', () => {
    const globalSettings: PrintSettings = { ...fallback, pageScaleMode: 'fit' };
    expect(mergePrintSettings(globalSettings, { pageScaleMode: 'actual' }).pageScaleMode).toBe(
      'actual',
    );
    expect(mergePrintSettings(globalSettings, {}).pageScaleMode).toBe('fit');
  });

  it('图片与未识别类型禁用页面缩放，PDF、Office、Markdown 与纯文本可用', () => {
    for (const kind of ['pdf', 'word', 'excel', 'powerpoint', 'markdown', 'text']) {
      expect(resolvePageScaleAvailability(kind).enabled).toBe(true);
    }
    for (const kind of ['image', 'unknown']) {
      const availability = resolvePageScaleAvailability(kind);
      expect(availability.enabled).toBe(false);
      expect(availability.reason).toBeTruthy();
    }
  });

  it('仅 Excel 支持源文档级排版选项', () => {
    expect(supportsExcelPageOptions('excel')).toBe(true);
    for (const kind of ['pdf', 'word', 'powerpoint', 'image', 'text']) {
      expect(supportsExcelPageOptions(kind)).toBe(false);
    }
  });

  it('PPT 版面仅对演示文稿可用，其它类型不展示', () => {
    expect(supportsPptLayout('powerpoint')).toBe(true);
    for (const kind of ['pdf', 'word', 'excel', 'image', 'text']) {
      expect(supportsPptLayout(kind)).toBe(false);
    }
    expect(supportsPptLayout(undefined)).toBe(false);
  });

  it('Markdown 与纯文本走 PDF 链路，能力不再受「关联程序」限制', () => {
    for (const kind of ['markdown', 'text']) {
      expect(supportsDuplexForKind(kind)).toBe(true);
      expect(
        resolvePaperSourceAvailability({
          printer: printerFixture,
          kind,
        }).enabled,
      ).toBe(true);
      expect(resolvePageScaleAvailability(kind).enabled).toBe(true);
    }
    expect(supportsDuplexForKind('unknown')).toBe(false);
  });

  it('PPT 版面文案与单文件覆盖合并', () => {
    expect(describePptLayout('twoPerPage')).toBe('每页 2 张');
    expect(describePptLayout('slides')).toBe('每页 1 张');
    expect(describePptLayout(undefined)).toBe('每页 1 张');

    // 版面是单文件级覆盖：不进公共默认，不覆盖时等同于「每页 1 张」。
    const globalSettings: PrintSettings = { ...fallback };
    expect(mergePrintSettings(globalSettings, {}).pageScaleMode).toBe(
      globalSettings.pageScaleMode,
    );
    expect(mergePrintSettings(globalSettings, { pptLayout: 'twoPerPage' }).pageScaleMode).toBe(
      globalSettings.pageScaleMode,
    );
  });

  it('纸张统计计入 PPT 每页 2 张拼版并如实统计页数未知文档', () => {
    const duplexGlobal: PrintSettings = { ...fallback, sidesMode: 'duplex' };
    const metrics = calculateBatchMetrics(
      [
        { kind: 'powerpoint', pageCount: 8, override: { pptLayout: 'twoPerPage' } },
        { kind: 'word', pageCount: null, override: {} },
      ],
      duplexGlobal,
      true,
    );

    // 8 页 PPT -> 每页 2 张折为 4 面 -> 双面折为 2 张纸；Word 页数未知不虚报为 1 页
    expect(metrics.totalFiles).toBe(2);
    expect(metrics.totalPages).toBe(8);
    expect(metrics.totalSheets).toBe(2);
    expect(metrics.savedSheets).toBe(6);
    expect(metrics.unknownPageFilesCount).toBe(1);
  });
});