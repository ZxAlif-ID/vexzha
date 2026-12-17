#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const PUBLIC_DEFLATE_MAX = 1.8 * 1024 * 1024; // <= 1.80 MB lean web asset deflate budget
const ANDROID_CI_APK_GUARD = 150 * 1024 * 1024; // <= 150 MB Universal arm64+arm32 Overpower APK guard
const IOS_CI_IPA_GUARD = 15 * 1024 * 1024; // <= 15 MB iOS Lite unsigned IPA guard

const FORBIDDEN_PUBLIC_PATTERNS = [
  { name: '.dot-grid wallpaper', re: /\.dot-grid\b|class\s*=\s*["'][^"']*dot-grid/i },
  { name: 'bloated PDF vendor lib (pdfjs/jspdf/pdf-lib)', re: /\b(pdfjs|pdfjs-dist|jspdf|pdf-lib)\b/i }
];

function walkFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) {
      walkFiles(p, acc);
    } else {
      acc.push(p);
    }
  }
  return acc;
}

function measureDir(dir) {
  const files = walkFiles(dir);
  let raw = 0;
  let deflated = 0;
  for (const p of files) {
    const buf = readFileSync(p);
    raw += buf.length;
    deflated += deflateRawSync(buf, { level: 9 }).length;
  }
  return { raw, deflated, files: files.length, paths: files };
}

const pubDir = resolve(root, 'public');
const pubStats = measureDir(pubDir);
const resStats = measureDir(resolve(root, 'android/app/src/main/res'));
const javaStats = measureDir(resolve(root, 'android/app/src/main/java'));

const fmtMb = (b) => `${(b / (1024 * 1024)).toFixed(2)} MB`;
const fmtKb = (b) => `${(b / 1024).toFixed(1)} KB`;

const errors = [];

const gradleTxt = readFileSync(resolve(root, 'android/app/build.gradle'), 'utf8');
if (/splits\s*\{[\s\S]*?\babi\b/m.test(gradleTxt)) {
  errors.push('android/app/build.gradle must build a single universal APK without ABI splits.');
}

const abiMatch = /abiFilters\s+([^\n\r}]+)/.exec(gradleTxt);
if (!abiMatch) {
  errors.push('android/app/build.gradle is missing ndk { abiFilters \'arm64-v8a\', \'armeabi-v7a\' }.');
} else {
  const abiLine = abiMatch[1];
  if (!abiLine.includes('arm64-v8a') || !abiLine.includes('armeabi-v7a')) {
    errors.push(`abiFilters must include both arm64-v8a and armeabi-v7a (got: ${abiLine.trim()}).`);
  }
  if (/\bx86(_64)?\b/.test(abiLine)) {
    errors.push(`abiFilters must strictly exclude x86/x86_64 (got: ${abiLine.trim()}).`);
  }
}

if (!/useLegacyPackaging\s*=?\s*true/.test(gradleTxt)) {
  errors.push('android/app/build.gradle must enable packaging { jniLibs { useLegacyPackaging = true } }.');
}

const manifestTxt = readFileSync(resolve(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
if (!/android:extractNativeLibs\s*=\s*"true"/.test(manifestTxt)) {
  errors.push('android/app/src/main/AndroidManifest.xml must declare android:extractNativeLibs="true" on <application>.');
}

for (const filePath of pubStats.paths) {
  const ext = extname(filePath).toLowerCase();
  if (!['.html', '.css', '.js', '.mjs', '.json', '.svg'].includes(ext)) continue;
  const txt = readFileSync(filePath, 'utf8');
  for (const rule of FORBIDDEN_PUBLIC_PATTERNS) {
    if (rule.re.test(txt)) {
      errors.push(`Forbidden ${rule.name} found in ${filePath}`);
    }
  }
}

if (pubStats.deflated > PUBLIC_DEFLATE_MAX) {
  errors.push(`public/ deflated payload (${fmtMb(pubStats.deflated)}) exceeds ${fmtMb(PUBLIC_DEFLATE_MAX)} efficiency budget.`);
}

console.log('=== Vexzha Design 2A+ Zero-Dead-Weight Efficiency Audit ===');
console.log(`public/ payload      : ${pubStats.files} files | raw ${fmtKb(pubStats.raw)} | deflate ${fmtKb(pubStats.deflated)} (limit ${fmtMb(PUBLIC_DEFLATE_MAX)})`);
console.log(`android/res/ payload : ${resStats.files} files | raw ${fmtKb(resStats.raw)} | deflate ${fmtKb(resStats.deflated)}`);
console.log(`android/java/ source : ${javaStats.files} files | raw ${fmtKb(javaStats.raw)}`);
console.log(`CI APK guard         : <= ${fmtMb(ANDROID_CI_APK_GUARD)} (Universal arm64-v8a + armeabi-v7a, NO x86/x86_64)`);
console.log(`CI iOS IPA guard     : <= ${fmtMb(IOS_CI_IPA_GUARD)} (Lite unsigned .ipa)`);

if (errors.length) {
  console.error('FAIL: Design 2A+ efficiency audit failed:\n- ' + errors.join('\n- '));
  process.exit(1);
}

console.log('PASS: Design 2A+ Zero-Dead-Weight efficiency & ABI packaging checks passed.');
