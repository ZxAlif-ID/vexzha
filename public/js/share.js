import { escapeHtml } from './utils/filename.js';
import { nativeDownloadUrl } from './bridge/nativeBridge.js';
import { addGalleryItem, addHistoryEntry, getCookiesForUrl, getSettings, isAgeConfirmed } from './utils/storage.js';

const titleEl = document.getElementById('sh-title');
const urlEl = document.getElementById('sh-url');
const formatsEl = document.getElementById('sh-formats');
const renameEl = document.getElementById('sh-rename');
const goBtn = document.getElementById('sh-go');
const closeBtn = document.getElementById('sh-close');

let extracted = null;
let selectedIdx = 0;

closeBtn.addEventListener('click', () => {
  globalThis.VexzhaShare?.closeShare?.();
});

async function initShare() {
  const params = new URLSearchParams(window.location.search);
  const sharedUrl = params.get('url') || globalThis.VexzhaShare?.getSharedUrl?.() || '';
  if (!sharedUrl) {
    urlEl.textContent = 'No URL received.';
    goBtn.disabled = true;
    return;
  }
  urlEl.textContent = sharedUrl;
  const api = globalThis.VexzhaScrapers;
  if (!api) {
    goBtn.disabled = true;
    return;
  }

  goBtn.disabled = true;
  try {
    const settings = getSettings();
    extracted = await api.extract(sharedUrl, {
      allowAdult: settings.showAdult && isAgeConfirmed(),
      waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
      waguriUrl: settings.waguriUrl,
      companionUrl: settings.companionUrl,
      cookies: getCookiesForUrl(sharedUrl)
    });
  } catch (err) {
    titleEl.textContent = err?.message || 'Extraction failed';
    formatsEl.innerHTML = `<div class="hairline-row tiny">Open main app &amp; use Live Sniffer.</div>`;
    return;
  }

  if (!extracted?.ok || !extracted.formats?.length) {
    titleEl.textContent = extracted?.error || 'Could not extract directly';
    formatsEl.innerHTML = `<div class="hairline-row tiny">${escapeHtml(extracted?.platform || 'Web')} · Open main app &amp; use Live Sniffer.</div>`;
    return;
  }
  goBtn.disabled = false;

  titleEl.textContent = `${extracted.platform} Ready`;
  renameEl.value = `${extracted.title || 'vexzha_media'}.${extracted.formats[0].ext || 'mp4'}`;
  formatsEl.innerHTML = extracted.formats.slice(0, 4).map((f, idx) => `
    <label class="hairline-row">
      <span class="cluster">
        <input type="radio" name="shfmt" value="${idx}" ${idx === 0 ? 'checked' : ''}>
        <span class="stack-xs">
          <strong>${escapeHtml(f.label)}</strong>
          <span class="tiny mono">${escapeHtml((f.ext || '').toUpperCase())}${f.quality ? ` · ${escapeHtml(f.quality)}` : ''}</span>
        </span>
      </span>
    </label>
  `).join('');

  formatsEl.querySelectorAll('input[name="shfmt"]').forEach((r) => {
    r.addEventListener('change', () => {
      selectedIdx = Number(r.value);
      const ext = extracted.formats[selectedIdx]?.ext || 'mp4';
      const stem = renameEl.value.replace(/\.[^.]+$/, '') || 'vexzha_media';
      renameEl.value = `${stem}.${ext}`;
    });
  });
}

goBtn.addEventListener('click', async () => {
  const fmt = extracted?.formats?.[selectedIdx];
  if (!fmt?.url) return;
  goBtn.disabled = true;
  try {
    const filename = renameEl.value.trim() || `vexzha_${Date.now()}.${fmt.ext || 'mp4'}`;
    const settings = getSettings();
    await nativeDownloadUrl(fmt.url, filename, fmt.headers || extracted.headers || {}, settings.storageFolder);
    const entry = {
      title: extracted.title || filename,
      url: extracted.sourceUrl,
      platform: extracted.platform,
      filename,
      category: fmt.hasVideo ? 'video' : (fmt.hasAudio ? 'audio' : 'image'),
      isAdult: Boolean(extracted.isAdult),
      status: 'done'
    };
    addHistoryEntry(entry);
    addGalleryItem({ ...entry, url: fmt.url, thumbnail: entry.category === 'image' ? fmt.url : (extracted.thumbnail || '') });
    globalThis.VexzhaShare?.closeShare?.();
  } catch (err) {
    titleEl.textContent = err?.message || 'Download failed';
    goBtn.disabled = false;
  }
});

initShare();
