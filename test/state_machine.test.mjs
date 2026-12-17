import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function makeLocalStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

test('storage addGalleryItem produces unique IDs on rapid batch saves and separates storageTreeUri', async () => {
  globalThis.localStorage = makeLocalStorageMock();
  const storage = await import('../public/js/utils/storage.js');

  for (let i = 0; i < 20; i++) {
    storage.addGalleryItem({ title: `Item ${i}`, filename: `item_${i}.jpg`, url: `https://example.com/${i}.jpg` });
  }
  const items = storage.getGalleryItems();
  assert.equal(items.length, 20);
  const ids = new Set(items.map((x) => x.id));
  assert.equal(ids.size, 20, 'Gallery item IDs must be strictly unique');

  const saved = storage.saveSettings({
    storageSubdir: 'Music/Vexzha',
    storageTreeUri: 'content://com.android.externalstorage.documents/tree/primary%3AMusic'
  });
  assert.equal(saved.storageSubdir, 'Music/Vexzha');
  assert.match(saved.storageTreeUri, /^content:\/\//);

  // Legacy migration: passing content:// in storageFolder must NOT overwrite storageSubdir
  const migrated = storage.saveSettings({
    storageFolder: 'content://com.android.externalstorage.documents/tree/primary%3ADownload'
  });
  assert.equal(migrated.storageSubdir, 'Music/Vexzha');
  assert.equal(migrated.storageTreeUri, 'content://com.android.externalstorage.documents/tree/primary%3ADownload');
});

test('nativeBridge cancelDownload cancels HTTP, Engine, and Media without early return, and forwards packUrl/sha256', async () => {
  const prevNative = globalThis.VexzhaNative;
  const prevEngine = globalThis.VexzhaEngine;
  const prevMedia = globalThis.VexzhaMedia;

  const called = [];
  try {
    globalThis.VexzhaNative = {
      cancelDownload: async ({ taskId }) => { called.push(`native:${taskId}`); return { ok: true }; },
      fileExists: async ({ uri }) => ({ exists: uri === 'content://exists/1' }),
      listJobs: async () => ({ jobs: [{ taskId: 'j1', state: 'completed', uri: 'content://done/1', filename: 'a.mp4' }] })
    };
    globalThis.VexzhaEngine = {
      cancelTask: async ({ taskId }) => { called.push(`engine:${taskId}`); return { ok: true }; },
      updateExtractors: async (opts) => opts,
      downloadWithYtDlp: async ({ taskId }) => ({ ok: true, taskId, bytes: 100 })
    };
    globalThis.VexzhaMedia = {
      cancelMux: async ({ taskId }) => { called.push(`media:${taskId}`); return { ok: true }; }
    };

    const bridge = await import('../public/js/bridge/nativeBridge.js');
    await bridge.cancelDownload('t-99');
    assert.deepEqual(called, ['native:t-99', 'engine:t-99', 'media:t-99']);

    const upd = await bridge.updateExtractors({ packUrl: 'https://cdn.example.com/pack.zip', sha256: 'abc123' });
    assert.equal(upd.packUrl, 'https://cdn.example.com/pack.zip');
    assert.equal(upd.sha256, 'abc123');

    assert.equal(await bridge.fileExists('content://exists/1'), true);
    assert.equal(await bridge.fileExists('content://missing/2'), false);
    const jobs = await bridge.listJobs();
    assert.equal(jobs[0].taskId, 'j1');
    assert.equal(jobs[0].state, 'completed');
  } finally {
    globalThis.VexzhaNative = prevNative;
    globalThis.VexzhaEngine = prevEngine;
    globalThis.VexzhaMedia = prevMedia;
  }
});

test('Public 18+ UI/Docs stealth, RTL capsule reposition, and CLI WebM mux flags hold', () => {
  const uiFiles = [
    'public/js/modules/home.js',
    'public/js/modules/tools/networkTools.js',
    'public/js/modules/settings.js',
    'public/js/share.js',
    'public/js/i18n/locales.js',
    'README.md',
    'GUIDE.md',
    'docs/DESIGN.md'
  ];
  for (const rel of uiFiles) {
    const src = readFileSync(join(ROOT_DIR, rel), 'utf8');
    assert.equal(src.includes('18+'), false, `${rel} must not contain public 18+ copy`);
  }
  const homeSrc = readFileSync(join(ROOT_DIR, 'public/js/modules/home.js'), 'utf8');
  assert.match(homeSrc, /allowAdult:\s*false/);
  assert.match(homeSrc, /ADULT_GATE_REQUIRED/);

  const netToolsSrc = readFileSync(join(ROOT_DIR, 'public/js/modules/tools/networkTools.js'), 'utf8');
  assert.match(netToolsSrc, /const allowAdult\s*=\s*false/);
  assert.match(netToolsSrc, /ADULT_GATE_REQUIRED/);

  const appSrc = readFileSync(join(ROOT_DIR, 'public/js/app.js'), 'utf8');
  assert.match(appSrc, /refreshI18nLabels\(\)[\s\S]{0,400}positionCapsuleAt\(/);

  const cliSrc = readFileSync(join(ROOT_DIR, 'cli/index.js'), 'utf8');
  assert.match(cliSrc, /ext === 'mp4'\s*\?\s*\['-movflags',\s*'\+faststart'\]/);
});

test('downloadManager state machine: reason non-retry, duplicate check, filename lock, playlist cascade, boot reconciliation, redaction', async () => {
  globalThis.localStorage = makeLocalStorageMock();
  const prevNative = globalThis.VexzhaNative;

  const mockJobs = [
    { taskId: 'boot-done', state: 'completed', uri: 'content://media/10', displayPath: 'Download/Vexzha/ok.mp4', filename: 'ok.mp4', mime: 'video/mp4', bytes: 2048 }
  ];

  try {
    globalThis.VexzhaNative = {
      listJobs: async () => ({ jobs: mockJobs }),
      fileExists: async ({ uri }) => ({ exists: uri === 'content://media/existing' }),
      cancelDownload: async () => ({ ok: true }),
      downloadFile: async ({ url, filename, subdir, taskId }) => {
        if (url.includes('403')) {
          return { ok: false, reason: 'http_403', error: 'HTTP 403', diag: 'Cookie: sid=SECRET123' };
        }
        return { ok: true, taskId, filename, uri: `content://media/${taskId}`, displayPath: `${subdir}/${filename}`, bytes: 4096, mime: 'video/mp4' };
      }
    };

    const storage = await import('../public/js/utils/storage.js');
    storage.savePersistedQueue([
      { id: 'boot-done', title: 'Done in FGS', filename: 'ok.mp4', subdir: 'Download/Vexzha', state: 'running', status: 'running', url: 'https://a.test/1.mp4', createdAt: 1 },
      { id: 'boot-dead', title: 'Killed mid run', filename: 'dead.mp4', subdir: 'Download/Vexzha', state: 'running', status: 'running', url: 'https://a.test/2.mp4', createdAt: 2 }
    ]);

    const dmMod = await import(`../public/js/modules/downloadManager.js?v=${Date.now()}`);
    const dm = dmMod.downloadManager;

    // 1. Boot reconciliation
    await dm.reconcileBootJobs();
    const doneTask = dm.tasks.find((t) => t.id === 'boot-done');
    const deadTask = dm.tasks.find((t) => t.id === 'boot-dead');
    assert.equal(doneTask.state, 'completed');
    assert.equal(doneTask.uri, 'content://media/10');
    assert.equal(deadTask.state, 'canceled');
    assert.equal(deadTask.reason, 'interrupted');
    assert.equal(deadTask.interrupted, true);

    // 2. Typed reason non-retry gate
    assert.equal(dmMod.isRetryableReason('user_cancel'), false);
    assert.equal(dmMod.isRetryableReason('notif_cancel'), false);
    assert.equal(dmMod.isRetryableReason('http_4xx'), false);
    assert.equal(dmMod.isRetryableReason('integrity_fail'), false);
    assert.equal(dmMod.isRetryableReason('mux_incompatible'), false);
    assert.equal(dmMod.isRetryableReason('stall'), true);

    // 3. Redaction of cookies, bearer tokens, and signed query strings
    const report = dmMod.formatErrorReport({
      id: 'err-1',
      title: 'Signed Video',
      sourceUrl: 'https://cdn.example.com/v.mp4?signature=ABC123&token=SECRET_TOK&v=1',
      error: 'Authorization: Bearer MY_JWT_SECRET',
      diag: 'Cookie: session_id=TOPSECRET; cf_clearance=XYZ'
    });
    assert.equal(report.includes('ABC123'), false);
    assert.equal(report.includes('SECRET_TOK'), false);
    assert.equal(report.includes('MY_JWT_SECRET'), false);
    assert.equal(report.includes('TOPSECRET'), false);
    assert.match(report, /\[REDACTED\]/);

    // 4. Duplicate check via url+formatId + fileExists
    dm.tasks.unshift({
      id: 'dup-1',
      title: 'Existing',
      filename: 'existing.mp4',
      subdir: 'Download/Vexzha',
      url: 'https://cdn.example.com/exist.mp4',
      sourceUrl: 'https://cdn.example.com/exist.mp4',
      formatId: '1080p',
      uri: 'content://media/existing',
      state: 'completed',
      status: 'completed'
    });
    const dupRes = await dm.enqueueChecked(
      { title: 'Existing', sourceUrl: 'https://cdn.example.com/exist.mp4' },
      { id: '1080p', formatId: '1080p', url: 'https://cdn.example.com/exist.mp4' }
    );
    assert.equal(dupRes.duplicate, true);

    // 5. Filename reservation lock disambiguates concurrent identical names
    const r1 = dm._reserveUniqueFilename('Download/Vexzha', 'same.mp4');
    const r2 = dm._reserveUniqueFilename('Download/Vexzha', 'same.mp4');
    assert.equal(r1.filename, 'same.mp4');
    assert.equal(r2.filename, 'same (2).mp4');

    // 6. Playlist parent cancel cascade
    const { parent, children } = dm.enqueuePlaylist(
      { title: 'My Mix', sourceUrl: 'https://youtube.com/playlist?list=1', platform: 'YouTube' },
      [
        { title: 'Clip 1', url: 'https://cdn.example.com/c1.mp4' },
        { title: 'Clip 2', url: 'https://cdn.example.com/c2.mp4' }
      ]
    );
    dm.cancelTask(parent.id, 'notif_cancel');
    assert.equal(parent.state, 'canceled');
    assert.equal(parent.reason, 'notif_cancel');
    assert.ok(children.every((c) => c.state === 'canceled' && c.reason === 'notif_cancel'));
    assert.equal(dm.retryTask(children[0].id, { manual: false }), false, 'Auto-retry must never restart notif_cancel');
  } finally {
    globalThis.VexzhaNative = prevNative;
  }
});

test('nativeBridge Neon P0 regressions: VexzhaMedia listeners/mux progress, cancelMediaTask, engine arg mapping, and state dedupe', async () => {
  const prevNative = globalThis.VexzhaNative;
  const prevEngine = globalThis.VexzhaEngine;
  const prevMedia = globalThis.VexzhaMedia;

  const listeners = { media: {}, native: {}, engine: {} };
  const called = [];
  let capturedYtdlp = null;
  let capturedMux = null;

  try {
    globalThis.VexzhaNative = {
      addListener: (ev, fn) => { listeners.native[ev] = fn; },
      cancelDownload: async ({ taskId }) => { called.push(`native:${taskId}`); return { ok: true }; }
    };
    globalThis.VexzhaEngine = {
      addListener: (ev, fn) => { listeners.engine[ev] = fn; },
      cancelTask: async ({ taskId }) => { called.push(`engine:${taskId}`); return { ok: true }; },
      downloadWithYtDlp: async (payload) => { capturedYtdlp = payload; return { ok: true }; }
    };
    globalThis.VexzhaMedia = {
      addListener: (ev, fn) => { listeners.media[ev] = fn; },
      cancelMediaTask: async ({ taskId }) => { called.push(`mediaTask:${taskId}`); return { ok: true }; },
      muxVideoAudio: async (payload) => {
        capturedMux = payload;
        listeners.media.downloadProgress?.({ taskId: payload.taskId, phase: 'merging', percent: 65, bytes: 650, total: 1000, engine: 'ffmpeg' });
        return { ok: true, uri: 'content://mux/out.mp4' };
      }
    };

    const bridge = await import(`../public/js/bridge/nativeBridge.js?neon=${Date.now()}`);

    // 1. State dedupe blocks duplicate (taskId, state, reason, uri) emissions
    const seenStates = [];
    const unsubState = bridge.onDownloadState((ev) => seenStates.push(ev));
    const dupPayload = { taskId: 'dedupe-1', state: 'canceled', reason: 'notif_cancel', uri: '' };
    listeners.native.downloadState?.(dupPayload);
    listeners.media.downloadState?.(dupPayload);
    listeners.engine.downloadState?.(dupPayload);
    assert.equal(seenStates.length, 1);
    unsubState();

    // 2. muxVideoAudio binds VexzhaMedia progress listener, strips onProgress, and emits live ticks
    const muxTicks = [];
    const muxRes = await bridge.muxVideoAudio({
      taskId: 'mux-p0',
      videoUrl: 'https://v.test/v.mp4',
      audioUrl: 'https://v.test/a.m4a',
      onProgress: (ev) => muxTicks.push(ev)
    });
    assert.equal(muxRes.ok, true);
    assert.equal('onProgress' in capturedMux, false);
    assert.equal(muxTicks.length, 1);
    assert.equal(muxTicks[0].phase, 'merging');
    assert.equal(muxTicks[0].percent, 65);

    // 3. cancelDownload hits cancelMediaTask on VexzhaMedia
    await bridge.cancelDownload('t-media-1');
    assert.deepEqual(called, ['native:t-media-1', 'engine:t-media-1', 'mediaTask:t-media-1']);

    // 4. downloadWithYtDlp forwards cookieHeader, useAria2c, embedSubs, embedThumb aliases
    await bridge.downloadWithYtDlp('https://yt.test/watch?v=1', {
      taskId: 'yt-p0',
      cookies: 'SID=abc',
      useAria2: false,
      embedSubs: true,
      embedThumb: true,
      onProgress: () => {}
    });
    assert.equal(capturedYtdlp.cookieHeader, 'SID=abc');
    assert.equal(capturedYtdlp.useAria2c, false);
    assert.equal(capturedYtdlp.embedSubs, true);
    assert.equal(capturedYtdlp.embedThumb, true);
    assert.equal('onProgress' in capturedYtdlp, false);
  } finally {
    globalThis.VexzhaNative = prevNative;
    globalThis.VexzhaEngine = prevEngine;
    globalThis.VexzhaMedia = prevMedia;
  }
});

test('Public 18+ UI/Docs stealth, RTL capsule reposition, and CLI WebM mux flags hold', () => {
  const uiFiles = [
    'public/js/modules/home.js',
    'public/js/modules/tools/networkTools.js',
    'public/js/modules/settings.js',
    'public/js/share.js',
    'public/js/i18n/locales.js',
    'README.md',
    'GUIDE.md',
    'docs/DESIGN.md'
  ];
  for (const rel of uiFiles) {
    const src = readFileSync(join(ROOT_DIR, rel), 'utf8');
    assert.equal(src.includes('18+'), false, `${rel} must not contain public 18+ copy`);
  }
  const homeSrc = readFileSync(join(ROOT_DIR, 'public/js/modules/home.js'), 'utf8');
  assert.match(homeSrc, /allowAdult:\s*false/);
  assert.match(homeSrc, /ADULT_GATE_REQUIRED/);

  const netToolsSrc = readFileSync(join(ROOT_DIR, 'public/js/modules/tools/networkTools.js'), 'utf8');
  assert.match(netToolsSrc, /const allowAdult\s*=\s*false/);
  assert.match(netToolsSrc, /ADULT_GATE_REQUIRED/);

  const appSrc = readFileSync(join(ROOT_DIR, 'public/js/app.js'), 'utf8');
  assert.match(appSrc, /refreshI18nLabels\(\)[\s\S]{0,400}positionCapsuleAt\(/);

  const cliSrc = readFileSync(join(ROOT_DIR, 'cli/index.js'), 'utf8');
  assert.match(cliSrc, /ext === 'mp4'\s*\?\s*\['-movflags',\s*'\+faststart'\]/);
});
