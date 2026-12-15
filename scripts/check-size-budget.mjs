#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const PUBLIC_DEFLATE_MAX = 1.5 * 1024 * 1024;
const PROJECTED_APK_MAX = 4.5 * 1024 * 1024;
const HARD_APK_CAP = 5.0 * 1024 * 1024;
const CAPACITOR_R8_BASE_BYTES = Math.round(2.55 * 1024 * 1024);

function walkSizes(dir, acc = { raw: 0, deflated: 0, files: 0 }) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) {
      walkSizes(p, acc);
    } else {
      const buf = readFileSync(p);
      acc.raw += buf.length;
      acc.deflated += deflateRawSync(buf, { level: 9 }).length;
      acc.files++;
    }
  }
  return acc;
}

const pubStats = walkSizes(resolve(root, 'public'));
const resStats = walkSizes(resolve(root, 'android/app/src/main/res'));
const javaStats = walkSizes(resolve(root, 'android/app/src/main/java'));
const projectedApk = CAPACITOR_R8_BASE_BYTES + pubStats.deflated + resStats.deflated;

const fmtMb = (b) => `${(b / (1024 * 1024)).toFixed(2)} MB`;
const fmtKb = (b) => `${(b / 1024).toFixed(1)} KB`;

const gradleTxt = readFileSync(resolve(root, 'android/app/build.gradle'), 'utf8');
if (/splits\s*\{[\s\S]*?\babi\b/m.test(gradleTxt)) {
  console.error('FAIL: android/app/build.gradle must build a single universal APK without ABI splits.');
  process.exit(1);
}

console.log('=== Vexzha Sub-5MB Universal APK Size Budget Audit ===');
console.log(`public/ payload      : ${pubStats.files} files | raw ${fmtKb(pubStats.raw)} | deflate ${fmtKb(pubStats.deflated)}`);
console.log(`android/res/ payload : ${resStats.files} files | raw ${fmtKb(resStats.raw)} | deflate ${fmtKb(resStats.deflated)}`);
console.log(`android/java/ source : ${javaStats.files} files | raw ${fmtKb(javaStats.raw)}`);
console.log(`Capacitor+OkHttp R8  : ~${fmtMb(CAPACITOR_R8_BASE_BYTES)} baseline`);
console.log(`Projected universal  : ${fmtMb(projectedApk)} (target <= ${fmtMb(PROJECTED_APK_MAX)}, hard cap ${fmtMb(HARD_APK_CAP)})`);

if (pubStats.deflated > PUBLIC_DEFLATE_MAX) {
  console.error(`FAIL: public/ deflated payload exceeds 1.50 MB budget.`);
  process.exit(1);
}
if (projectedApk > PROJECTED_APK_MAX) {
  console.error(`FAIL: Projected APK (${fmtMb(projectedApk)}) exceeds 4.50 MB safety ceiling.`);
  process.exit(1);
}
console.log('PASS: Size budget strictly within < 5.00 MB ceiling.');
