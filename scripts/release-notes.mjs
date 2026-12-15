#!/usr/bin/env node
// 从 CHANGELOG.md 提取指定版本的段落，供 GitHub Release 正文使用。
// 用法：
//   node scripts/release-notes.mjs v1.0.17
//   node scripts/release-notes.mjs 1.0.17 -o release-notes.md
//   node scripts/release-notes.mjs v1.0.17 --file path/to/CHANGELOG.md
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function normalizeVersion(raw) {
  return String(raw).trim().replace(/^[vV]/, '');
}

function parseArgs(argv) {
  const args = { version: null, output: null, file: resolve(repoRoot, 'CHANGELOG.md') };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-o' || arg === '--output') {
      args.output = argv[i + 1];
      i += 1;
    } else if (arg === '--file') {
      args.file = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}`);
    } else if (!args.version) {
      args.version = arg;
    } else {
      throw new Error(`多余参数：${arg}`);
    }
  }
  if (!args.version) {
    throw new Error('缺少版本号，例如：node scripts/release-notes.mjs v1.0.17');
  }
  return args;
}

/** 只保留有内容的小节（### 分类下的条目为空时去掉标题）。 */
function stripEmptySections(lines) {
  const blocks = [];
  let current = { title: null, body: [] };
  for (const line of lines) {
    if (/^###\s+/.test(line)) {
      blocks.push(current);
      current = { title: line, body: [] };
    } else {
      current.body.push(line);
    }
  }
  blocks.push(current);

  const kept = [];
  for (const block of blocks) {
    if (block.title === null) {
      kept.push(...block.body);
      continue;
    }
    if (block.body.some((line) => line.trim() !== '')) {
      kept.push(block.title, ...block.body);
    }
  }
  return kept;
}

function extractSection(changelogText, version) {
  const lines = changelogText.replace(/\r\n/g, '\n').split('\n');
  const headingPattern = /^##\s+\[([^\]]+)\]/;
  const available = [];

  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const match = headingPattern.exec(lines[i]);
    if (!match) continue;
    const title = match[1].trim();
    available.push(title);
    if (start === -1 && title !== '未发布' && normalizeVersion(title) === version) {
      start = i;
    }
  }

  if (start === -1) {
    throw new Error(
      `CHANGELOG.md 中没有版本 ${version} 的段落。现有标题：${available.join('、') || '（无）'}`,
    );
  }

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (headingPattern.test(lines[i])) {
      end = i;
      break;
    }
  }

  // 去掉版本标题行本身，只保留正文。
  const bodyLines = stripEmptySections(lines.slice(start + 1, end));
  const body = bodyLines.join('\n').replace(/^\n+|\n+$/g, '');
  if (!body) {
    throw new Error(`CHANGELOG.md 中版本 ${version} 的段落为空，请先补充更新说明。`);
  }
  return body;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = normalizeVersion(args.version);
  const text = readFileSync(args.file, 'utf-8');
  const section = extractSection(text, version);

  if (args.output) {
    writeFileSync(args.output, `${section}\n`, 'utf8');
    console.log(`✓ 已写入 ${args.output}（版本 ${version}，${section.split('\n').length} 行）`);
  } else {
    process.stdout.write(`${section}\n`);
  }
}

try {
  main();
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
