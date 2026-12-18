import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { formatFilename, sanitizeSegment, formatBytes } from '../public/js/utils/filename.js';
import { buildPdfFromJpegs, parseJpegDimensions } from '../public/js/utils/pdfWriter.js';
import { setPinCode, verifyPinCode, clearPinCode, hasPinConfigured } from '../public/js/utils/pinLock.js';
import { patchMediaDuration } from '../public/js/utils/mp4Patcher.js';
import { fetchImageDataUrl, fetchMediaBytes, bytesToBase64, dataUrlToBytes, extractFirstUrlFromText } from '../public/js/bridge/nativeBridge.js';
import { inspectJpegMetadataMarkers } from '../public/js/modules/tools/mediaTools.js';
import { parseM3u8Manifest, isTrackerBlocked } from '../public/js/modules/tools/networkTools.js';
import { TOOL_REGISTRY } from '../public/js/modules/tools/registry.js';
import { LOCALES } from '../public/js/i18n/locales.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeLocalStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

// Minimal valid 1x1 JPEG bytes with SOF0 marker (width=16, height=12, components=3)
function makeFakeJpeg(w = 16, h = 12) {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // APP1 Exif
    0xff, 0xc0, 0x00, 0x0b, 0x08, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 0x03, 0x01, 0x11, 0x00, // SOF0
    0xff, 0xda, 0x00, 0x02, // SOS
    0xff, 0xd9 // EOI
  ]);
}

test('filename formatter sanitizes path traversal and Windows reserved names', () => {
  assert.equal(sanitizeSegment('../../../etc/passwd'), 'etc_passwd');
  assert.equal(sanitizeSegment('CON', 'safe'), 'safe');
  const out = formatFilename('{platform}_{title}_{quality}_{num}', {
    platformKey: 'youtube',
    title: 'Post: Q&A / 2026?',
    quality: '1080p',
    ext: 'mp4'
  }, 5);
  assert.equal(out, 'youtube_Post_ Q&A _ 2026_1080p_005.mp4');
  assert.equal(formatBytes(1536), '1.50 KB');
});

test('pure-JS pdfWriter builds valid %PDF-1.4 document with JPEG frames', () => {
  const jpg = makeFakeJpeg(640, 480);
  const dims = parseJpegDimensions(jpg);
  assert.deepEqual(dims, { width: 640, height: 480, components: 3 });

  const pdfBytes = buildPdfFromJpegs([{ bytes: jpg }, { bytes: jpg }], { preset: 'a4' });
  const text = new TextDecoder().decode(pdfBytes);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Count 2'));
  assert.ok(text.includes('/Filter /DCTDecode'));
  assert.ok(text.includes('/MediaBox [0 0 595.28 841.89]'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
});

test('inspectJpegMetadataMarkers detects APP1 EXIF marker', () => {
  const info = inspectJpegMetadataMarkers(makeFakeJpeg(320, 240));
  assert.equal(info.format, 'jpeg');
  assert.equal(info.hasExif, true);
});

test('pinLock hashes PINs with SHA-256 and locks out after 5 failed attempts', async () => {
  globalThis.localStorage = makeLocalStorageMock();
  clearPinCode();
  assert.equal(hasPinConfigured(), false);
  await setPinCode('2468');
  assert.equal(hasPinConfigured(), true);

  const okRes = await verifyPinCode('2468', 1000);
  assert.equal(okRes.ok, true);

  let last;
  for (let i = 0; i < 5; i++) {
    last = await verifyPinCode('0000', 2000 + i);
  }
  assert.equal(last.ok, false);
  assert.equal(last.locked, true);
  assert.ok(last.remainingMs >= 30000);

  const blocked = await verifyPinCode('2468', 3000);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.locked, true);
});

test('parseM3u8Manifest parses master variants and segment URLs', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080',
    '1080p/index.m3u8'
  ].join('\n');
  const mParsed = parseM3u8Manifest(master, 'https://cdn.example.com/master.m3u8');
  assert.equal(mParsed.kind, 'master');
  assert.equal(mParsed.variants[0].url, 'https://cdn.example.com/1080p/index.m3u8');

  const media = ['#EXTM3U', '#EXTINF:4.0,', 'seg0.ts', '#EXTINF:4.0,', 'seg1.ts'].join('\n');
  const sParsed = parseM3u8Manifest(media, 'https://cdn.example.com/1080p/index.m3u8');
  assert.equal(sParsed.kind, 'media');
  assert.deepEqual(sParsed.segments, [
    'https://cdn.example.com/1080p/seg0.ts',
    'https://cdn.example.com/1080p/seg1.ts'
  ]);
  assert.equal(isTrackerBlocked('https://pagead2.googlesyndication.com/ad.js'), true);
});

test('TOOL_REGISTRY provides all 15 tools and LOCALES covers 11 languages incl RTL', () => {
  assert.equal(TOOL_REGISTRY.length, 15);
  assert.equal(Object.keys(LOCALES).length, 11);
  assert.equal(LOCALES.ar.dir, 'rtl');
  assert.equal(LOCALES.ckb.dir, 'rtl');
});

test('nativeBridge fetchImageDataUrl & fetchMediaBytes rescue blocked URLs via Android/iOS bridges', async () => {
  const sample = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const b64 = bytesToBase64(sample);
  assert.deepEqual(dataUrlToBytes(`data:image/png;base64,${b64}`), sample);

  const prevNative = globalThis.VexzhaNative;
  try {
    let calls = 0;
    globalThis.VexzhaNative = {
      fetchImageDataUrl: async ({ url, referer }) => {
        calls++;
        return { ok: true, dataUrl: `data:image/png;base64,${b64}`, mime: 'image/png', bytes: sample.length, finalUrl: `${url}?ref=${referer}` };
      }
    };
    const r1 = await fetchImageDataUrl('https://yt3.ggpht.com/mock=s0', 'https://youtube.com/');
    const r2 = await fetchImageDataUrl('https://yt3.ggpht.com/mock=s0', 'https://youtube.com/');
    assert.equal(r1.ok, true);
    assert.equal(r2.dataUrl, r1.dataUrl);
    assert.equal(calls, 1);

    const bytes = await fetchMediaBytes('https://yt3.ggpht.com/mock=s0', { Referer: 'https://youtube.com/' });
    assert.deepEqual(bytes, sample);
  } finally {
    globalThis.VexzhaNative = prevNative;
  }
});

test('mp4Patcher patches WebM EBML duration cleanly', () => {
  const webm = new Uint8Array([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81,
    0x44, 0x89, 0x84, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
  ]);
  const patched = patchMediaDuration(webm, 12.5, 'video/webm');
  const dv = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
  assert.equal(dv.getFloat32(11, false), 12500);
});

test('Universal APK config, version parity, Capacitor sync parity, and native bridges hold', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'));
  const cliPkg = JSON.parse(readFileSync(join(ROOT_DIR, 'cli/package.json'), 'utf8'));
  const rpManifest = JSON.parse(readFileSync(join(ROOT_DIR, '.release-please-manifest.json'), 'utf8'));
  const gradle = readFileSync(join(ROOT_DIR, 'android/app/build.gradle'), 'utf8');
  const ciYml = readFileSync(join(ROOT_DIR, '.github/workflows/ci.yml'), 'utf8');
  const relYml = readFileSync(join(ROOT_DIR, '.github/workflows/release.yml'), 'utf8');

  assert.equal(cliPkg.version, pkg.version);
  assert.equal(rpManifest['.'], pkg.version);
  assert.match(gradle, new RegExp(`versionName\\s+"${pkg.version.replace(/\./g, '\\.')}"`));
  assert.equal(/\bsplits\s*\{/.test(gradle), false, 'Gradle must not configure ABI splits');
  assert.match(gradle, /vexzha-v\$\{variant\.versionName\}-universal\.apk/);
  assert.match(ciYml, /vexzha-v\{version\}-universal\.apk/);
  assert.match(relYml, /vexzha-v\$\{VERSION\}-universal\.apk/);

  const mainAct = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/MainActivity.java'), 'utf8');
  assert.match(mainAct, /MIXED_CONTENT_COMPATIBILITY_MODE/);
  assert.match(mainAct, /--safe-bottom/);
  assert.match(mainAct, /POST_NOTIFICATIONS/);
  assert.match(mainAct, /vexzhaWindowFocus/);

  const nativeJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaNativePlugin.java'), 'utf8');
  assert.match(nativeJava, /public void fetchImageDataUrl\(/);
  assert.match(nativeJava, /public void httpMultipartUpload\(/);
  assert.match(nativeJava, /public void readClipboard\(/);
  assert.match(nativeJava, /public void writeClipboard\(/);
  assert.match(nativeJava, /public void openFile\(/);
  assert.match(nativeJava, /public void shareFile\(/);
  assert.match(nativeJava, /displayPath/);

  const notifJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaNotifications.java'), 'utf8');
  assert.match(notifJava, /showComplete\(/);
  assert.match(notifJava, /showFailed\(/);

  const iosSwift = readFileSync(join(ROOT_DIR, 'ios/App/App/AppDelegate.swift'), 'utf8');
  assert.match(iosSwift, /fetchImageDataUrl/);
  assert.match(iosSwift, /httpMultipartUpload/);

  // Extract clean URL from noisy share captions
  assert.equal(
    extractFirstUrlFromText('Cek video lucu ini! https://vt.tiktok.com/ZSYabc123/ #fyp'),
    'https://vt.tiktok.com/ZSYabc123/'
  );
  assert.equal(
    extractFirstUrlFromText('Look at https://youtube.com/post/Ugkx123.'),
    'https://youtube.com/post/Ugkx123'
  );

  // Verify public/ is in sync with android and ios assets whenever Capacitor sync directories exist
  function walk(dir, base = dir, acc = []) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p, base, acc);
      else acc.push(p.slice(base.length + 1));
    }
    return acc;
  }
  const androidAssetsDir = join(ROOT_DIR, 'android/app/src/main/assets/public');
  const iosAssetsDir = join(ROOT_DIR, 'ios/App/App/public');
  const checkAndroid = existsSync(androidAssetsDir);
  const checkIos = existsSync(iosAssetsDir);
  if (checkAndroid || checkIos) {
    const pubFiles = walk(join(ROOT_DIR, 'public'));
    for (const rel of pubFiles) {
      if (checkAndroid) {
        const aPath = join(androidAssetsDir, rel);
        assert.ok(existsSync(aPath), `Missing in android assets: ${rel}`);
        assert.equal(readFileSync(aPath).equals(readFileSync(join(ROOT_DIR, 'public', rel))), true, `Stale android asset: ${rel}`);
      }
      if (checkIos) {
        const iPath = join(iosAssetsDir, rel);
        assert.ok(existsSync(iPath), `Missing in ios assets: ${rel}`);
        assert.equal(readFileSync(iPath).equals(readFileSync(join(ROOT_DIR, 'public', rel))), true, `Stale ios asset: ${rel}`);
      }
    }
  }
});

test('Release APK R8 ProGuard, lifecycle guards, FileProvider notifications, and lazy engine init hold', () => {
  const proguard = readFileSync(join(ROOT_DIR, 'android/app/proguard-rules.pro'), 'utf8');
  assert.match(proguard, /-keep\s+class\s+com\.yausername\.\*\*/);
  assert.match(proguard, /-keep\s+class\s+com\.getcapacitor\.\*\*/);
  assert.match(proguard, /@com\.getcapacitor\.annotation\.ActivityCallback/);
  assert.match(proguard, /@com\.getcapacitor\.annotation\.CapacitorPlugin/);
  assert.match(proguard, /@android\.webkit\.JavascriptInterface/);
  assert.match(proguard, /androidx\.startup\.Initializer/);
  assert.match(proguard, /-keep\s+class\s+kotlin\.\*\*/);
  assert.match(proguard, /Signature,InnerClasses,EnclosingMethod/);

  const mainAct = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/MainActivity.java'), 'utf8');
  assert.match(mainAct, /getBridge\(\)\.setWebViewClient\(/);
  assert.match(mainAct, /isFinishing\(\)\s*\|\|\s*isDestroyed\(\)/);

  const engineJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaEnginePlugin.java'), 'utf8');
  assert.match(engineJava, /catch\s*\(Throwable\b/);
  assert.match(engineJava, /isManifestUrl/);
  assert.match(engineJava, /getInitError\(\)/);
  assert.match(engineJava, /boolean serviceAcquired\s*=\s*false/);
  assert.match(engineJava, /final JobRegistry activeReg\s*=\s*reg/);
  assert.match(engineJava, /Engine status error:\s*"\s*\+\s*describeThrowable\(e\)/);
  assert.match(engineJava, /yt-dlp extract failed:\s*"\s*\+\s*describeThrowable\(e\)/);
  assert.match(engineJava, /yt-dlp download failed:\s*"\s*\+\s*describeThrowable\(e\)/);
  assert.match(engineJava, /Extractor update failed:\s*"\s*\+\s*describeThrowable\(e\)/);
  assert.match(engineJava, /YoutubeDL engine failed to initialize" \+ \(!initError\.isEmpty\(\)/);

  const fgsJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/DownloadForegroundService.java'), 'utf8');
  assert.match(fgsJava, /killTaskProcessTree[\s\S]*catch\s*\(Throwable/);

  const nativeJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaNativePlugin.java'), 'utf8');
  assert.match(nativeJava, /fileExists[\s\S]*catch\s*\(Throwable/);
  assert.match(nativeJava, /getInitError\(\)/);
  assert.match(nativeJava, /final JobRegistry activeReg\s*=\s*reg/);
  assert.doesNotMatch(nativeJava, /redactDiagnostic\s*\(\s*\w+\.getMessage\(\)\s*\)/);
  assert.doesNotMatch(nativeJava, /call\.reject\([^;]*\.getMessage\(\)/);

  const mediaJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaMediaPlugin.java'), 'utf8');
  assert.match(mediaJava, /final JobRegistry activeReg\s*=\s*reg/);
  assert.doesNotMatch(mediaJava, /redactDiagnostic\s*\(\s*\w+\.getMessage\(\)\s*\)/);
  assert.match(mediaJava, /catch\s*\(Publisher\.CanceledException\b/);

  const shareJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/ShareActivity.java'), 'utf8');
  assert.match(shareJava, /VexzhaMediaPlugin\.cancelTaskInternal/);
  assert.match(shareJava, /embedSubs/);
  assert.match(shareJava, /final JobRegistry activeReg\s*=\s*reg/);
  assert.match(shareJava, /final Call activeCall\s*=\s*okCall/);
  assert.match(shareJava, /boolean serviceAcquired\s*=\s*false/);
  assert.doesNotMatch(shareJava, /CookieManager\.getInstance\(\)[\s\S]{0,160}catch\s*\(\s*Exception\b/);
  assert.match(shareJava, /RejectedExecutionException/);
  assert.match(shareJava, /webView\.stopLoading\(\)/);

  const snifferJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaSnifferActivity.java'), 'utf8');
  assert.match(snifferJava, /shouldOverrideUrlLoading[\s\S]{0,160}isFinishing\(\)\s*\|\|\s*isDestroyed\(\)/);
  assert.match(snifferJava, /webView\.stopLoading\(\)/);

  const cookieJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaCookieActivity.java'), 'utf8');
  assert.doesNotMatch(cookieJava, /CookieManager\.getInstance\(\)[\s\S]{0,220}catch\s*\(\s*Exception\b/);
  assert.match(cookieJava, /onPageFinished[\s\S]{0,160}isFinishing\(\)\s*\|\|\s*isDestroyed\(\)/);
  assert.match(cookieJava, /shouldOverrideUrlLoading[\s\S]{0,160}isFinishing\(\)\s*\|\|\s*isDestroyed\(\)/);

  const notifJava = readFileSync(join(ROOT_DIR, 'android/app/src/main/java/com/vexzha/app/VexzhaNotifications.java'), 'utf8');
  assert.match(notifJava, /FileProvider\.getUriForFile/);

  const settingsJs = readFileSync(join(ROOT_DIR, 'public/js/modules/settings.js'), 'utf8');
  assert.match(settingsJs, /return\s*\{[\s\S]*?\brefreshEngineStatus\b/);
  assert.doesNotMatch(settingsJs, /toast\('Exported diagnostic log\.'\);\s*\r?\n\s*\}\);\s*\r?\n\s*refreshEngineStatus\(\);/);
  assert.match(settingsJs, /Extractor update failed\./);
  assert.match(settingsJs, /Failed to export diagnostic log\./);

  const appJs = readFileSync(join(ROOT_DIR, 'public/js/app.js'), 'utf8');
  assert.match(appJs, /tabName === 'settings'.*refreshEngineStatus/);
});
