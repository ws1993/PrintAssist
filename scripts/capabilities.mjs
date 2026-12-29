#!/usr/bin/env node
// 能力清单生成与校验。
//   生成：node scripts/capabilities.mjs gen   （等价 npm run capabilities:gen）
//   校验：node scripts/capabilities.mjs check （CI 与本地均可运行）
//
// 单一事实源是 src-tauri/src/capabilities.rs；docs/capabilities.json 是由它生成的快照，
// Rust 单元测试与 CI 都会校验两者一致，功能更新后忘记同步会直接失败。
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targetPath = resolve(repoRoot, 'docs/capabilities.json');

function generateManifestText() {
  const stdout = execFileSync(
    'cargo',
    [
      'run',
      '--quiet',
      '--manifest-path',
      resolve(repoRoot, 'src-tauri/Cargo.toml'),
      '--bin',
      'printassist_capabilities',
    ],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout);
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function normalize(text) {
  return text.replace(/\r\n/g, '\n').trimEnd();
}

const mode = process.argv[2] ?? 'check';
const generated = generateManifestText();

if (mode === 'gen') {
  writeFileSync(targetPath, generated, 'utf8');
  console.log(`已生成 ${targetPath}`);
} else if (mode === 'check') {
  let committed = '';
  try {
    committed = readFileSync(targetPath, 'utf8');
  } catch {
    committed = '';
  }
  if (normalize(committed) !== normalize(generated)) {
    console.error('docs/capabilities.json 已过期：请运行 npm run capabilities:gen 重新生成');
    process.exit(1);
  }
  console.log('docs/capabilities.json 与能力清单一致');
} else {
  console.error(`未知参数：${mode}（可用 gen / check）`);
  process.exit(2);
}
