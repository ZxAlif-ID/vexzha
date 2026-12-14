import test from 'node:test';
import assert from 'node:assert/strict';

import { formatFilename, sanitizeSegment, formatBytes } from '../public/js/utils/filename.js';
import { buildPdfFromJpegs, parseJpegDimensions } from '../public/js/utils/pdfWriter.js';
import { setPinCode, verifyPinCode, clearPinCode, hasPinConfigured } from '../public/js/utils/pinLock.js';
import { inspectJpegMetadataMarkers } from '../public/js/modules/tools/mediaTools.js';
import { parseM3u8Manifest, isTrackerBlocked } from '../public/js/modules/tools/networkTools.js';
import { TOOL_REGISTRY } from '../public/js/modules/tools/registry.js';
import { LOCALES } from '../public/js/i18n/locales.js';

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
