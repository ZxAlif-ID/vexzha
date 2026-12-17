import { escapeHtml, formatBytes } from './utils/filename.js';
import { getScraperTransport, getVexzhaEngine, muxVideoAudio, nativeDownloadUrl, openSniffer } from './bridge/nativeBridge.js';
import { isSimUrl, resolveSimExtract } from './bridge/nativeSimulator.js';
import { applyResolvedAppearance } from './modules/settings.js';
import { addGalleryItem, addHistoryEntry, getCookiesForUrl, getCookiesMap, getSettings } from './utils/storage.js';

applyResolvedAppearance(getSettings());
window.addEventListener('storage', (ev) => {
  if (ev.key === 'vexzha_settings_v1') applyResolvedAppearance(getSettings());
});
window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
  applyResolvedAppearance(getSettings());
});

const titleEl = document.getElementById('sh-title');
const urlEl = document.getElementById('sh-url');
const presetsEl = document.getElementById('sh-presets');
const formatsEl = document.getElementById('sh-formats');
const renameEl = document.getElementById('sh-rename');
const goBtn = document.getElementById('sh-go');
const closeBtn = document.getElementById('sh-close');

let extracted = null;
let selectedIdx = 0;
let sharedUrl = '';

closeBtn.addEventListener('click', () => {
  if (globalThis.VexzhaShare?.closeShare) {
    globalThis.VexzhaShare.closeShare();
  } else if (window.opener) {
    window.close();
  } else if (window.history.length > 1) {
    window.history.back();
  }
});

function pickBestVideoIndex(formats = []) {
  const idx = formats.findIndex((f) => f.hasVideo && f.hasAudio);
  if (idx >= 0) return idx;
  const muxIdx = formats.findIndex((f) => f.hasVideo && f.needsMux);
  if (muxIdx >= 0) return muxIdx;
  const vIdx = formats.findIndex((f) => f.hasVideo);
  return vIdx >= 0 ? vIdx : 0;
}

function pickAudioOnlyIndex(formats = []) {
  const idx = formats.findIndex((f) => !f.hasVideo && f.hasAudio);
  return idx >= 0 ? idx : -1;
}

function updateSelectedFormat(idx) {
  if (!extracted?.formats?.[idx]) return;
  selectedIdx = idx;
  const fmt = extracted.formats[idx];
  const ext = fmt.ext || 'mp4';
  const stem = renameEl.value.replace(/\.[^.]+$/, '') || extracted.title || 'vexzha_media';
  renameEl.value = `${stem}.${ext}`;
  const radio = formatsEl.querySelector(`input[name="shfmt"][value="${idx}"]`);
  if (radio) radio.checked = true;
}

async function runExtraction() {
  const api = globalThis.VexzhaScrapers;
  if (!api || !sharedUrl) {
    goBtn.disabled = true;
    return;
  }

  titleEl.textContent = 'Extracting...';
  presetsEl.innerHTML = '<div class="scanner-bar" aria-hidden="true"></div>';
  formatsEl.innerHTML = '';
  goBtn.disabled = true;

  try {
    const simRes = isSimUrl(sharedUrl) ? resolveSimExtract(sharedUrl) : null;
    if (simRes) {
      extracted = simRes;
    } else {
      const settings = getSettings();
      const ck = getCookiesForUrl(sharedUrl);
      extracted = await api.extract(sharedUrl, {
        allowAdult: false,
        waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
        waguriUrl: settings.waguriUrl,
        companionUrl: settings.companionUrl,
        cookies: ck,
        cookieHeader: ck,
        cookiesByDomain: getCookiesMap(),
        nativeEngine: getVexzhaEngine(),
        transport: getScraperTransport()
      });
    }
  } catch (err) {
    titleEl.textContent = err?.message || 'Extraction failed';
    presetsEl.innerHTML = '';
    formatsEl.innerHTML = `<div class="hairline-row tiny">Tap Auto-Grab below or open main app.</div>`;
    return;
  }

  if (!extracted?.ok && extracted?.code === 'ADULT_GATE_REQUIRED') {
    titleEl.textContent = 'This domain is not supported';
    presetsEl.innerHTML = '';
    formatsEl.innerHTML = `<div class="hairline-row tiny">No downloadable formats found for this link.</div>`;
    return;
  }

  if (!extracted?.ok || !extracted.formats?.length) {
    titleEl.textContent = extracted?.error || 'Could not extract directly';
    presetsEl.innerHTML = `
      <button type="button" class="btn btn--primary" id="sh-autograb" style="inline-size:100%;">Auto-Grab in WebView</button>
    `;
    formatsEl.innerHTML = `<div class="hairline-row tiny">${escapeHtml(extracted?.platform || 'Web')} · No direct formats returned.</div>`;
    presetsEl.querySelector('#sh-autograb').addEventListener('click', async () => {
      const sn = await openSniffer({ url: sharedUrl, autoGrab: true });
      if (sn?.ok && sn?.streamUrl) {
        sharedUrl = sn.streamUrl;
        urlEl.textContent = sharedUrl;
        runExtraction();
      }
    });
    return;
  }

  goBtn.disabled = false;
  const fmts = extracted.formats;
  const bestVidIdx = pickBestVideoIndex(fmts);
  const audioIdx = pickAudioOnlyIndex(fmts);

  titleEl.textContent = `${extracted.platform} Ready`;
  selectedIdx = bestVidIdx;
  renameEl.value = `${extracted.title || 'vexzha_media'}.${fmts[selectedIdx].ext || 'mp4'}`;

  presetsEl.innerHTML = `
    <div class="quick-format-grid">
      <button type="button" class="btn btn--sm btn--primary" id="sh-preset-video">Best Video <span class="tiny">${escapeHtml(fmts[bestVidIdx]?.quality || '')}</span></button>
      ${audioIdx >= 0
        ? `<button type="button" class="btn btn--sm" id="sh-preset-audio">Audio Only <span class="tiny">${escapeHtml((fmts[audioIdx]?.ext || 'M4A').toUpperCase())}</span></button>`
        : `<button type="button" class="btn btn--sm" id="sh-preset-all">All (${fmts.length})</button>`}
    </div>
  `;

  formatsEl.innerHTML = fmts.map((f, idx) => `
    <label class="hairline-row">
      <span class="cluster" style="min-inline-size:0;flex:1 1 auto;">
        <input type="radio" name="shfmt" value="${idx}" ${idx === selectedIdx ? 'checked' : ''}>
        <span class="stack-xs" style="min-inline-size:0;">
          <strong>${escapeHtml(f.label)}</strong>
          <span class="tiny mono">${escapeHtml((f.ext || '').toUpperCase())}${f.quality ? ` · ${escapeHtml(f.quality)}` : ''}${f.filesize ? ` · ${formatBytes(f.filesize)}` : ''}</span>
        </span>
      </span>
      ${f.needsMux ? '<span class="pill">HD+Audio Mux</span>' : ''}
    </label>
  `).join('');

  presetsEl.querySelector('#sh-preset-video')?.addEventListener('click', () => {
    updateSelectedFormat(bestVidIdx);
    goBtn.click();
  });
  presetsEl.querySelector('#sh-preset-audio')?.addEventListener('click', () => {
    updateSelectedFormat(audioIdx);
    goBtn.click();
  });
  presetsEl.querySelector('#sh-preset-all')?.addEventListener('click', () => {
    formatsEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  formatsEl.querySelectorAll('input[name="shfmt"]').forEach((r) => {
    r.addEventListener('change', () => updateSelectedFormat(Number(r.value)));
  });
}

async function initShare() {
  const params = new URLSearchParams(window.location.search);
  sharedUrl = params.get('url') || globalThis.VexzhaShare?.getSharedUrl?.() || '';
  if (!sharedUrl) {
    urlEl.textContent = 'No URL received.';
    goBtn.disabled = true;
    return;
  }
  urlEl.textContent = sharedUrl;
  await runExtraction();
}

goBtn.addEventListener('click', async () => {
  const fmt = extracted?.formats?.[selectedIdx];
  if (!fmt?.url) return;
  goBtn.disabled = true;
  goBtn.textContent = fmt.needsMux && fmt.audioUrl ? 'Muxing HD+Audio...' : 'Downloading...';
  try {
    const filename = renameEl.value.trim() || `vexzha_${Date.now()}.${fmt.ext || 'mp4'}`;
    const settings = getSettings();
    const hdrs = fmt.headers || extracted.headers || {};
    let res = null;
    if (fmt.needsMux && fmt.audioUrl) {
      const muxRes = await muxVideoAudio({
        videoUrl: fmt.url,
        audioUrl: fmt.audioUrl,
        filename,
        headers: hdrs
      });
      if (muxRes?.ok) res = muxRes;
    }
    if (!res) {
      res = await nativeDownloadUrl(fmt.url, filename, hdrs, settings.storageFolder);
    }
    const entry = {
      title: extracted.title || filename,
      url: extracted.sourceUrl,
      platform: extracted.platform,
      filename: res?.filename || filename,
      displayPath: res?.displayPath || '',
      uri: res?.uri || '',
      mime: res?.mime || fmt.mime || '',
      filesize: res?.bytes || fmt.filesize || 0,
      category: fmt.hasVideo ? 'video' : (fmt.hasAudio ? 'audio' : 'image'),
      isAdult: Boolean(extracted.isAdult),
      status: 'done'
    };
    addHistoryEntry(entry);
    addGalleryItem({ ...entry, url: res?.uri || fmt.url, thumbnail: entry.category === 'image' ? (res?.uri || fmt.url) : (extracted.thumbnail || '') });
    globalThis.VexzhaShare?.closeShare?.();
  } catch (err) {
    titleEl.textContent = err?.message || 'Download failed';
    goBtn.disabled = false;
    goBtn.textContent = 'Download Selected';
  }
});

initShare();
