#!/usr/bin/env node
/**
 * PrintAssist UI 规则机检脚本
 *
 * 用途：把 docs/design-system.md 中「可机械判定」的硬约束挂到 npm run lint / CI，
 *      让新增功能或组件在提交前就被强制校验，而不是只靠口头约定。
 * 用法：npm run ui:check   （或 node scripts/check-ui-rules.mjs）
 * 退出码：0 = 全部通过；1 = 存在违规。
 *
 * 规则清单（与 docs/design-system.md「流程强制与自动校验」一节保持同步）：
 *   UI-001  禁止用系统 Emoji 充当图标（统一 lucide-react）
 *   UI-002  禁止浏览器原生 <select> / <textarea>（下拉走 FloatingSelect）
 *   UI-003  原生 <input> 必须带 className；仅允许 text / 复选（ui-checkbox-native）
 *   UI-004  禁止从 antd 引入自带弹层的选择类组件（Select / DatePicker / ...）
 *   UI-005  antd 反馈必须走 AntdApp.useApp()，禁止静态 message/notification/Modal.xxx()
 *   UI-006  图标只能来自 lucide-react，禁止 @ant-design/icons / react-icons
 *   UI-007  业务源码禁止硬编码颜色字面量（唯一源：src/styles.css 的 :root Token）
 *   UI-008  根组件必须保留 ConfigProvider(zhCN) + AntdApp 上下文
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

/** 允许出现颜色字面量的文件：仅限视觉事实源与品牌矢量资产。 */
const COLOR_ALLOWLIST = new Map([
  ['src/App.tsx', 'antd主题 token 镜像（与 src/styles.css :root 同值，改色时两处同步）'],
  ['src/components/AppLogo.tsx', '品牌矢量 Logo（SVG 填色属于品牌资产，不参与主题换肤）'],
]);

/** antd 中自带浏览器弹层、项目统一用 FloatingSelect 替代的组件。 */
const FORBIDDEN_ANTD_POPUPS = [
  'Select',
  'DatePicker',
  'TimePicker',
  'Cascader',
  'TreeSelect',
  'AutoComplete',
];

const findings = [];
const scanned = [];

const toPosix = (p) => p.split(sep).join('/');

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (/\.(tsx?|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function isTestFile(file) {
  return /\.(test|spec)\.tsx?$/.test(file);
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function report(rule, file, text, index, message) {
  findings.push({
    rule,
    file: toPosix(relative(ROOT, file)),
    line: lineOf(text, index),
    message,
  });
}

/** 从 `<` 起扫描一个 JSX 开始标签，正确处理引号与 `{...}` 嵌套。 */
function scanTag(text, start) {
  let quote = null;
  let depth = 0;
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (ch === '>' && depth === 0) {
      return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

const files = walk(SRC);
const sourceFiles = files.filter((f) => /\.tsx?$/.test(f) && !isTestFile(f));

// UI-001：Emoji 充当图标（Emoji_Presentation 只匹配默认以彩色 Emoji 呈现的字符，不含 © / 数字）
const EMOJI_RE = /\p{Emoji_Presentation}/gu;
for (const file of sourceFiles) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(EMOJI_RE)) {
    report(
      'UI-001',
      file,
      text,
      m.index,
      `禁止使用 Emoji 充当图标（发现 "${m[0]}"），请改用 lucide-react 单色线性图标`,
    );
  }
}

// UI-002 / UI-003：TSX 中的原生表单控件
for (const file of sourceFiles.filter((f) => f.endsWith('.tsx'))) {
  const text = readFileSync(file, 'utf8');

  for (const m of text.matchAll(/<(select|textarea)\b/g)) {
    report(
      'UI-002',
      file,
      text,
      m.index,
      `禁止使用原生 <${m[1]}>，下拉菜单统一改用 src/components/FloatingSelect.tsx`,
    );
  }

  for (const m of text.matchAll(/<input\b/g)) {
    const tag = scanTag(text, m.index);
    const typeMatch = tag.match(/\btype\s*=\s*["']([^"']+)["']/);
    const type = typeMatch ? typeMatch[1] : 'text';
    const hasClassName = /\bclassName\s*=/.test(tag);

    if (type !== 'text' && type !== 'checkbox') {
      report(
        'UI-003',
        file,
        text,
        m.index,
        `原生 <input> 仅允许 type="text" 或 type="checkbox"，发现 type="${type}"`,
      );
    }
    if (!hasClassName) {
      report('UI-003', file, text, m.index, '原生 <input> 必须带 className（样式统一收敛到 styles.css）');
    }
    if (type === 'checkbox' && !/\bui-checkbox-native\b/.test(tag)) {
      report(
        'UI-003',
        file,
        text,
        m.index,
        '复选框必须使用统一圆角矢量复选框（className 含 ui-checkbox-native）',
      );
    }
  }
}

// UI-004 / UI-005 / UI-006：antd 与图标库导入约束
for (const file of sourceFiles) {
  const text = readFileSync(file, 'utf8');

  for (const m of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]antd['"]/g)) {
    const names = m[1]
      .split(',')
      .map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim())
      .filter(Boolean);

    for (const forbidden of FORBIDDEN_ANTD_POPUPS) {
      if (names.includes(forbidden)) {
        report(
          'UI-004',
          file,
          text,
          m.index,
          `禁止从 antd 引入 ${forbidden}（浏览器原生弹层），选择类控件统一走 FloatingSelect`,
        );
      }
    }
    for (const staticApi of ['message', 'notification']) {
      if (names.includes(staticApi)) {
        report(
          'UI-005',
          file,
          text,
          m.index,
          `禁止静态导入 antd 的 ${staticApi}，请改用 AntdApp.useApp() 获取上下文实例`,
        );
      }
    }
  }

  for (const m of text.matchAll(/(?<![\w.$])Modal\.(confirm|info|success|error|warning)\s*\(/g)) {
    report(
      'UI-005',
      file,
      text,
      m.index,
      `禁止静态调用 Modal.${m[1]}()，请改用 AntdApp.useApp() 的 modal 实例`,
    );
  }

  for (const m of text.matchAll(/from\s*['"](@ant-design\/icons|react-icons(?:\/[^'"]*)?)['"]/g)) {
    report(
      'UI-006',
      file,
      text,
      m.index,
      `禁止从 ${m[1]} 引入图标，图标统一使用 lucide-react`,
    );
  }
}

// UI-007：业务源码中的硬编码颜色
const COLOR_RE = /(#[0-9a-fA-F]{3,8}\b|\brgba?\s*\()/g;
for (const file of sourceFiles) {
  const rel = toPosix(relative(ROOT, file));
  if (COLOR_ALLOWLIST.has(rel)) continue;
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(COLOR_RE)) {
    report(
      'UI-007',
      file,
      text,
      m.index,
      `禁止硬编码颜色 "${m[0]}"，请使用 src/styles.css 中定义的 var(--*) Token`,
    );
  }
}

// UI-008：根节点上下文（antd 弹窗/消息必须运行在 zhCN + AntdApp 之下）
{
  const appFile = join(SRC, 'App.tsx');
  const text = readFileSync(appFile, 'utf8');
  const missing = [];
  if (!/<ConfigProvider\b/.test(text)) missing.push('ConfigProvider');
  if (!/locale=\{zhCN\}/.test(text)) missing.push('locale={zhCN}');
  if (!/<AntdApp>/.test(text)) missing.push('<AntdApp>');
  if (!/AntdApp\.useApp\(\)/.test(text)) missing.push('AntdApp.useApp()');
  for (const name of missing) {
    report(
      'UI-008',
      appFile,
      text,
      0,
      `根组件缺少 ${name}：antd 弹窗/消息/确认框必须运行在 ConfigProvider(zhCN) + App 上下文中`,
    );
  }
}

scanned.push(...files);

const label = (f) => `${f.file}:${f.line}`;

if (findings.length === 0) {
  console.log(`UI 规则检查通过：扫描 ${files.length} 个源文件（8 条规则，0 处违规）`);
  process.exit(0);
}

console.error(`UI 规则检查失败：${findings.length} 处违规\n`);
for (const item of findings) {
  console.error(`  [${item.rule}] ${label(item)}  ${item.message}`);
}
console.error('\n规则说明见 docs/design-system.md「流程强制与自动校验」。');
process.exit(1);
