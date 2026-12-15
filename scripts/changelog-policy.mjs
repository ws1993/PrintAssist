#!/usr/bin/env node
// 更新日志同步校验。
//
// 提交阶段（.githooks/commit-msg）：
//   node scripts/changelog-policy.mjs check --staged --message-file .git/COMMIT_EDITMSG
//
// CI 阶段：
//   CHANGELOG_BASE=<sha> CHANGELOG_HEAD=<sha> CHANGELOG_MESSAGE="<提交信息>"
//   node scripts/changelog-policy.mjs check
//
// 规则：
// - 提交信息为 重构/文档/运维/测试/样式/chore/docs/refactor/test/ci/style/build 类型时免检。
// - 提交信息含 [skip changelog] 时免检。
// - 本次改动涉及 src/ 或 src-tauri/src/ 下非测试文件时，必须同时更新 CHANGELOG.md。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHANGELOG_PATH = 'CHANGELOG.md';

const CODE_PATH_PATTERNS = [/^src\//, /^src-tauri\/src\//];
const TEST_OR_SPEC_PATTERN = /(\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?)$/;

// 内部改动类型：不直接改变用户可见行为，无需更新日志。
const EXEMPT_TYPE_PATTERN =
  /^(重构|文档|运维|测试|样式|杂项|chore|docs|refactor|test|ci|style|build)(\([^)]*\))?\s*[:：]/i;
const SKIP_MARKER_PATTERN = /\[skip changelog\]/i;
const MERGE_PATTERN = /^Merge\s/i;

function runGit(args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
}

function normalizeFiles(output) {
  return output
    .split('\n')
    .map((line) => line.trim().replace(/\\/g, '/'))
    .filter(Boolean);
}

function getStagedFiles() {
  return normalizeFiles(runGit(['diff', '--cached', '--name-only', '--diff-filter=ACMR']));
}

function getRangeFiles(base, head) {
  return normalizeFiles(runGit(['diff', '--name-only', '--diff-filter=ACMR', base, head]));
}

function firstMessageLine(raw) {
  for (const line of String(raw).replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    return trimmed;
  }
  return '';
}

export function evaluateChangelogPolicy({ message, changedFiles }) {
  const files = changedFiles.map((file) => file.replace(/\\/g, '/'));
  const title = firstMessageLine(message);

  if (!title) return { allowed: true, reason: '没有可判定的提交信息，跳过校验' };
  if (MERGE_PATTERN.test(title)) return { allowed: true, reason: '合并提交，跳过校验' };
  if (EXEMPT_TYPE_PATTERN.test(title)) return { allowed: true, reason: `提交类型免检：${title}` };
  if (SKIP_MARKER_PATTERN.test(message)) {
    return { allowed: true, reason: '提交信息含 [skip changelog]，跳过校验' };
  }

  const codeFiles = files.filter(
    (file) => CODE_PATH_PATTERNS.some((pattern) => pattern.test(file)) && !TEST_OR_SPEC_PATTERN.test(file),
  );
  if (codeFiles.length === 0) {
    return { allowed: true, reason: '本次改动不涉及面向用户的代码路径' };
  }
  if (files.includes(CHANGELOG_PATH)) {
    return { allowed: true, reason: 'CHANGELOG.md 已同步更新' };
  }

  return { allowed: false, codeFiles, title };
}

function parseArgs(argv) {
  const options = {
    staged: false,
    messageFile: null,
    base: process.env.CHANGELOG_BASE || null,
    head: process.env.CHANGELOG_HEAD || null,
    message: process.env.CHANGELOG_MESSAGE || '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === 'check') continue;
    if (arg === '--staged') {
      options.staged = true;
    } else if (arg === '--message-file') {
      options.messageFile = argv[i + 1];
      i += 1;
    } else if (arg === '--base') {
      options.base = argv[i + 1];
      i += 1;
    } else if (arg === '--head') {
      options.head = argv[i + 1];
      i += 1;
    } else if (arg === '--message') {
      options.message = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function printUsage() {
  console.error(
    '用法：node scripts/changelog-policy.mjs check --staged --message-file <file>\n' +
      '      CHANGELOG_BASE=<sha> CHANGELOG_HEAD=<sha> CHANGELOG_MESSAGE="<msg>" node scripts/changelog-policy.mjs check',
  );
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'check') {
    printUsage();
    return 1;
  }
  const options = parseArgs(argv);

  let changedFiles;
  let message = options.message;

  if (options.staged) {
    changedFiles = getStagedFiles();
    if (options.messageFile) {
      message = readFileSync(resolve(repoRoot, options.messageFile), 'utf-8');
    }
  } else if (options.base && options.head) {
    // 新分支/首次推送时 base 为全 0，没有可比较的区间。
    if (/^0+$/.test(options.base)) {
      console.log('✓ 没有可比较的提交区间（初始推送），跳过更新日志校验');
      return 0;
    }
    changedFiles = getRangeFiles(options.base, options.head);
  } else {
    // 没有区间也没有暂存区时，基于工作区未提交变更做一次自检。
    changedFiles = normalizeFiles(runGit(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD']));
  }

  const verdict = evaluateChangelogPolicy({ message, changedFiles });
  if (verdict.allowed) {
    console.log(`✓ 更新日志校验通过：${verdict.reason}`);
    return 0;
  }

  console.error('✗ 检测到面向用户的代码变更，但 CHANGELOG.md 未同步更新。');
  console.error('');
  console.error(`  提交信息：${verdict.title}`);
  console.error(`  改动路径：${verdict.codeFiles.slice(0, 8).join('、')}${
    verdict.codeFiles.length > 8 ? ` 等 ${verdict.codeFiles.length} 个文件` : ''
  }`);
  console.error('');
  console.error('请在 CHANGELOG.md 顶部「## [未发布]」段落的对应分类下添加条目后再提交。');
  console.error('内部改动可用「重构：」「文档：」「运维：」「测试：」前缀，或在提交信息中加 [skip changelog]。');
  console.error('本地紧急绕过：git commit --no-verify（CI 仍会拦截）。');
  return 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
