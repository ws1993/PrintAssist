#!/usr/bin/env node
/**
 * Fetches and verifies the pinned prebuilt Windows x64 PDFium runtime DLL
 * (`bblanchon/pdfium-binaries`) into `src-tauri/resources/pdfium.dll`.
 *
 * Idempotent: skips download when the target DLL already matches its pinned SHA-256.
 */

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const TARGET_DIR = path.join(REPO_ROOT, 'src-tauri', 'resources');
const TARGET_DLL = path.join(TARGET_DIR, 'pdfium.dll');

const PDFIUM_RELEASE = 'chromium/8230';
const PDFIUM_ASSET = 'pdfium-win-x64.tgz';
const PDFIUM_URL = `https://github.com/bblanchon/pdfium-binaries/releases/download/${encodeURIComponent(PDFIUM_RELEASE)}/${PDFIUM_ASSET}`;

// Pinned SHA-256 digests for supply-chain integrity (updated alongside PDFIUM_RELEASE).
const EXPECTED_TGZ_SHA256 = '87e9e231c61305fb571cd18e2fa19f9d95a2f3604bd2214a82153da9bfaebdfa';
const EXPECTED_DLL_SHA256 = '1e87882fd4e480fc1ced12d6fb5c1b39f0d920f00a228832422cc8bbc128cb8f';

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

function runTool(command, args, label) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) {
    throw new Error(`${label} failed to launch (${command}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} exited with code ${result.status}`);
  }
}

function main() {
  if (process.platform !== 'win32') {
    console.log(`[pdfium] Non-Windows platform (${process.platform}); skipping win-x64 fetch.`);
    return;
  }

  if (fs.existsSync(TARGET_DLL)) {
    const existingHash = sha256File(TARGET_DLL);
    if (existingHash === EXPECTED_DLL_SHA256) {
      console.log(`[pdfium] Already up to date (${PDFIUM_RELEASE}): ${TARGET_DLL}`);
      return;
    }
    console.log(`[pdfium] Existing DLL hash mismatch (${existingHash.slice(0, 12)}...); refreshing.`);
  }

  fs.mkdirSync(TARGET_DIR, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'printassist-pdfium-'));
  const tgzPath = path.join(tempDir, PDFIUM_ASSET);

  try {
    console.log(`[pdfium] Downloading ${PDFIUM_RELEASE} (${PDFIUM_ASSET})...`);
    runTool(
      'curl.exe',
      ['-fSL', '--retry', '3', '--retry-delay', '2', PDFIUM_URL, '-o', tgzPath],
      'curl.exe download',
    );

    const actualTgzHash = sha256File(tgzPath);
    if (actualTgzHash !== EXPECTED_TGZ_SHA256) {
      throw new Error(
        `Archive SHA-256 mismatch:\n  expected: ${EXPECTED_TGZ_SHA256}\n  actual:   ${actualTgzHash}`,
      );
    }

    runTool('tar.exe', ['-xzf', tgzPath, '-C', tempDir, 'bin/pdfium.dll'], 'tar.exe extract');
    const extractedDll = path.join(tempDir, 'bin', 'pdfium.dll');
    if (!fs.existsSync(extractedDll)) {
      throw new Error('Extracted archive did not contain bin/pdfium.dll');
    }

    const actualDllHash = sha256File(extractedDll);
    if (actualDllHash !== EXPECTED_DLL_SHA256) {
      throw new Error(
        `DLL SHA-256 mismatch:\n  expected: ${EXPECTED_DLL_SHA256}\n  actual:   ${actualDllHash}`,
      );
    }

    const stagedDll = `${TARGET_DLL}.tmp-${process.pid}`;
    fs.copyFileSync(extractedDll, stagedDll);
    fs.renameSync(stagedDll, TARGET_DLL);

    const sizeMb = (fs.statSync(TARGET_DLL).size / (1024 * 1024)).toFixed(2);
    console.log(`[pdfium] Installed ${PDFIUM_RELEASE} (${sizeMb} MB) -> ${TARGET_DLL}`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`[pdfium] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
