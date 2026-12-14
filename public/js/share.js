import { escapeHtml } from './utils/filename.js';
import { getCookiesForUrl, getSettings, isAgeConfirmed } from './utils/storage.js';
import { downloadManager } from './modules/downloadManager.js';

const params = new URLSearchParams(location.search);
const sharedUrl = params.get('url') || '';
const statusEl = document.getElementById('share-status');
const actionsEl = document.getElementById('share-actions');

async function runShare() {
  if (!sharedUrl) {
    statusEl.textContent = 'No shared URL received.';
    return;
  }
  statusEl.textContent = `Resolving ${sharedUrl}...`;
  const settings = getSettings();
  const res = await globalThis.VexzhaScrapers.extract(sharedUrl, {
    allowAdult: settings.showAdult && isAgeConfirmed(),
    waguriEnabled: settings.waguriEnabled,
    waguriUrl: settings.waguriUrl,
    companionUrl: settings.companionUrl,
    cookies: getCookiesForUrl(sharedUrl)
  });

  if (!res.ok) {
    statusEl.textContent = res.error || 'Could not resolve shared URL.';
    return;
  }

  statusEl.innerHTML = `<strong>${escapeHtml(res.title)}</strong><div class="muted">${escapeHtml(res.platform)}</div>`;
  const best = res.formats[0];
  const audio = res.formats.find((f) => f.hasAudio && !f.hasVideo);
  const imgs = (res.items || []).filter((i) => i.type === 'image');

  actionsEl.innerHTML = `
    ${best ? `<button type="button" class="key key--primary" id="sh-best">Save ${escapeHtml(best.label)}</button>` : ''}
    ${audio ? `<button type="button" class="key" id="sh-audio">Audio (${escapeHtml(audio.ext)})</button>` : ''}
    ${imgs.length > 1 ? `<button type="button" class="key" id="sh-pdf">Export PDF (${imgs.length})</button>` : ''}
    <a class="key" href="./index.html?url=${encodeURIComponent(sharedUrl)}">Open full app</a>
  `;

  actionsEl.querySelector('#sh-best')?.addEventListener('click', () => {
    downloadManager.enqueue(res, best);
    statusEl.textContent = 'Queued best stream download.';
  });
  actionsEl.querySelector('#sh-audio')?.addEventListener('click', () => {
    downloadManager.enqueue(res, audio);
    statusEl.textContent = 'Queued audio download.';
  });
  actionsEl.querySelector('#sh-pdf')?.addEventListener('click', async () => {
    const out = await downloadManager.exportCarouselPdf(res, 'fit');
    statusEl.textContent = `Saved ${out.filename}`;
  });
}

runShare();
