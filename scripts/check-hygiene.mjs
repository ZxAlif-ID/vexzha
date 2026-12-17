#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const SKIP = new Set([
  '.git',
  '.gradle',
  'node_modules',
  'dist',
  'build',
  'dist-assets',
  'release-assets',
  'all-assets',
  'Pods',
  '__pycache__',
  '.venv',
  'capacitor-cordova-android-plugins'
]);
const FORBIDDEN_NAMES = new Set(['AGENTS.md', 'GEMINI.md', 'CLAUDE.md', 'TASKS.md', 'task.md']);
const PATTERNS = [
  new RegExp(['[A-Za-z]:\\\\Us', 'ers\\\\[^\\\\\\s"\'`]+'].join(''), 'i'),
  new RegExp(['/Us', 'ers/[^/\\s"\'`]+'].join('')),
  new RegExp(['/ho', 'me/[^/\\s"\'`]+'].join('')),
  new RegExp(['[A-Za-z]:\\\\Bac', 'kup\\\\[^\\s"\'`]+'].join(''), 'i'),
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  new RegExp(['GNU GENERAL PUBLIC ', 'LICENSE|SPDX-License-Identifier:\\s*GPL'].join(''), 'i')
];

const findings = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) {
      walk(p);
    } else {
      if (FORBIDDEN_NAMES.has(entry) || entry.endsWith('.checkpoint.md')) {
        findings.push(`forbidden_file:${p}`);
        continue;
      }
      const raw = readFileSync(p);
      if (raw.subarray(0, 4096).includes(0)) continue;
      const txt = raw.toString('utf8');
      for (const re of PATTERNS) {
        if (re.test(txt)) findings.push(`leak_match:${p}`);
      }
    }
  }
}

walk(root);
if (findings.length) {
  console.error('FAIL: Zero-Leak hygiene check failed:\n' + findings.join('\n'));
  process.exit(1);
}
console.log('PASS: Zero-Leak hygiene scan clean (0 matches).');
