/**
 * 纸盒纸型标注：用户自己填的「这台机器的这个纸盒装什么纸」。
 *
 * Windows 驱动不提供纸盒与纸型的对应关系（DEVMODE 私有区为空、
 * 注册表 TrayFormQueueProp 为空、PrintTicket 190 条约束全为 None），
 * 所以这里只记录用户声明，并且按打印机隔离：换设备不会串数据。
 *
 * 标注是可选的——不填就不显示，界面保持只有驱动给的纸盒名。
 */

/** 一台打印机上的标注：纸盒编号（字符串形式）→ 纸型文本。 */
export type PaperSourceLabelMap = Record<string, string>;

/** 全部打印机：打印机名 → 该打印机的标注表。 */
export type PaperSourceLabelStore = Record<string, PaperSourceLabelMap>;

/** localStorage 键。 */
export const PAPER_SOURCE_LABELS_STORAGE_KEY = 'paperSourceLabels';

/** 标注过长会撑坏下拉与芯片，这里限制长度。 */
export const MAX_PAPER_SOURCE_LABEL_LENGTH = 12;

/** 规范化标注：去首尾空白并按长度截断；空串表示不标注。 */
export function normalizePaperSourceLabel(value: string): string {
  return value.trim().slice(0, MAX_PAPER_SOURCE_LABEL_LENGTH);
}

function sanitizeLabelMap(value: unknown): PaperSourceLabelMap {
  if (!value || typeof value !== 'object') return {};
  const result: PaperSourceLabelMap = {};
  for (const [code, label] of Object.entries(value as Record<string, unknown>)) {
    // 纸盒编号只可能是非负整数，脏键直接丢弃。
    if (!/^\d+$/.test(code)) continue;
    if (typeof label !== 'string') continue;
    const normalized = normalizePaperSourceLabel(label);
    if (normalized) result[code] = normalized;
  }
  return result;
}

/** 从存储内容还原；任何一层非法都只丢该条，不影响其它打印机。 */
export function parsePaperSourceLabelStore(raw: string | null): PaperSourceLabelStore {
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};

  const store: PaperSourceLabelStore = {};
  for (const [printerName, labelMap] of Object.entries(parsed as Record<string, unknown>)) {
    const sanitized = sanitizeLabelMap(labelMap);
    if (Object.keys(sanitized).length > 0) {
      store[printerName] = sanitized;
    }
  }
  return store;
}

/** 取某台打印机的标注表；没有时返回空对象。 */
export function labelsForPrinter(
  store: PaperSourceLabelStore,
  printerName: string,
): PaperSourceLabelMap {
  if (!printerName) return {};
  return store[printerName] ?? {};
}

/**
 * 写入或清除一条标注。
 *
 * 传空文本即删除该纸盒的标注；某台打印机再无标注时，连它自己的键一起删掉，
 * 避免存储里堆空对象。内容未变化时返回原引用，方便上层跳过写盘。
 */
export function setPaperSourceLabel(
  store: PaperSourceLabelStore,
  printerName: string,
  code: number,
  label: string,
): PaperSourceLabelStore {
  if (!printerName) return store;

  const normalized = normalizePaperSourceLabel(label);
  const key = String(code);
  const current: PaperSourceLabelMap = { ...(store[printerName] ?? {}) };

  if (normalized) {
    if (current[key] === normalized) return store;
    current[key] = normalized;
  } else {
    if (!(key in current)) return store;
    delete current[key];
  }

  const next: PaperSourceLabelStore = { ...store };
  if (Object.keys(current).length === 0) {
    delete next[printerName];
  } else {
    next[printerName] = current;
  }
  return next;
}
