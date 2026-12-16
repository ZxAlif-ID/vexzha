import { escapeHtml, formatBytes } from '../utils/filename.js';
import { getCookiesForUrl, getHistory, getSettings, isAgeConfirmed } from '../utils/storage.js';
import {
  attachImageFallback,
  extractFirstUrlFromText,
  openSavedFile,
  readClipboardText,
  shareSavedFile,
  triggerHaptic,
  writeClipboardText
} from '../bridge/nativeBridge.js';
import { downloadManager } from './downloadManager.js';
import { iconSvg } from '../utils/icons.js';

const FEATURED_PLATFORMS = [
  { key: 'youtube', label: 'YouTube', sample: 'https://youtube.com/watch?v=...' },
  { key: 'tiktok', label: 'TikTok', sample: 'https://www.tiktok.com/@username' },
  { key: 'instagram', label: 'Instagram', sample: 'https://www.instagram.com/reel/...' },
  { key: 'twitter', label: 'X / Twitter', sample: 'https://x.com/user/status/...' },
  { key: 'pinterest', label: 'Pinterest', sample: 'https://pin.it/...' },
  { key: 'reddit', label: 'Reddit', sample: 'https://www.reddit.com/r/...' },
  { key: 'bilibili', label: 'Bilibili', sample: 'https://www.bilibili.com/video/...' },
  { key: 'pixiv', label: 'Pixiv', sample: 'https://www.pixiv.net/artworks/...' },
  { key: 'soundcloud', label: 'SoundCloud', sample: 'https://soundcloud.com/...' },
  { key: 'mangadex', label: 'MangaDex', sample: 'https://mangadex.org/chapter/...' }
];

function compactCount(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

export function initHomeView(container, openSheet, toast, hooks = {}) {
  let lastResult = null;
  let lastSavedTask = null;
  let clipboardCandidate = '';
  let dismissedClip = '';
  let lastExtractedUrl = '';
  let isExtracting = false;
  let activeSlide = 0;

  const getApi = () => globalThis.VexzhaScrapers;
  const thumbInput = document.getElementById('vx-thumb-url');
  const thumbForm = document.getElementById('vx-thumb-intake');
  const thumbPaste = document.getElementById('vx-thumb-paste');
  const thumbClear = document.getElementById('vx-thumb-clear');

  function syncClearBtn() {
    if (thumbClear && thumbInput) {
      thumbClear.hidden = !thumbInput.value.trim();
    }
  }

  async function peekClipboard() {
    const settings = getSettings();
    if (!settings.autoClipboard) return;
    const raw = await readClipboardText();
    const clipUrl = extractFirstUrlFromText(raw);
    const currentInput = thumbInput?.value?.trim() || '';
    if (clipUrl && clipUrl !== lastExtractedUrl && clipUrl !== dismissedClip && clipUrl !== currentInput) {
      if (clipUrl !== clipboardCandidate) {
        clipboardCandidate = clipUrl;
        if (!isExtracting) render(false);
      }
    }
  }

  async function runExtract(rawUrl) {
    const rawInput = String(rawUrl || thumbInput?.value || '').trim();
    const extractedUrl = extractFirstUrlFromText(rawInput) || rawInput;
    if (!extractedUrl) {
      thumbInput?.setAttribute('aria-invalid', 'true');
      return toast('Paste a media URL or share link first.', 'error');
    }
    if (thumbInput && thumbInput.value.trim() !== extractedUrl) {
      thumbInput.value = extractedUrl;
    }
    syncClearBtn();
    thumbInput?.removeAttribute('aria-invalid');
    const api = getApi();
    if (!api) return toast('Extractor bundle not loaded.', 'error');

    isExtracting = true;
    clipboardCandidate = '';
    lastExtractedUrl = extractedUrl;
    lastSavedTask = null;
    triggerHaptic('light');
    render(true, extractedUrl);

    const settings = getSettings();
    const allowAdult = settings.showAdult && isAgeConfirmed();

    try {
      const res = await api.extract(extractedUrl, {
        allowAdult,
        waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
        waguriUrl: settings.waguriUrl || '',
        companionUrl: settings.companionUrl || '',
        cookies: getCookiesForUrl(extractedUrl)
      });
      lastResult = res;
      activeSlide = 0;
      isExtracting = false;
      render(false);
      if (!res.ok) toast(res.error || 'Extraction failed.', 'error');
    } catch (err) {
      lastResult = { ok: false, error: err?.message || 'Unexpected extractor error', sourceUrl: extractedUrl, platform: 'Web' };
      isExtracting = false;
      render(false);
      toast(lastResult.error, 'error');
    }
  }

  function openBatchSheet() {
    openSheet('Batch Multi-URL Queue', (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <div>
            <label class="field-label" for="batch-urls">One link or cloud share per line</label>
            <textarea class="field-area mono" id="batch-urls" placeholder="https://youtube.com/post/...\nhttps://bsky.app/profile/...\nhttps://www.tiktok.com/@..."></textarea>
          </div>
          <button type="button" class="btn btn--primary" id="batch-scan">Scan Links</button>
          <div id="batch-preview" class="stack-sm"></div>
        </div>
      `;
      body.querySelector('#batch-scan').addEventListener('click', async () => {
        const lines = body.querySelector('#batch-urls').value.split(/\r?\n/).map((l) => extractFirstUrlFromText(l) || l.trim()).filter(Boolean).slice(0, 20);
        if (!lines.length) return toast('Add at least one URL.', 'error');
        const listEl = body.querySelector('#batch-preview');
        listEl.innerHTML = '<div class="scanner-bar" aria-hidden="true"></div><div class="tiny">Scanning links...</div>';
        const settings = getSettings();
        const allowAdult = settings.showAdult && isAgeConfirmed();
        const results = [];
        for (const u of lines) {
          try {
            const r = await getApi().extract(u, {
              allowAdult,
              waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
              waguriUrl: settings.waguriUrl,
              companionUrl: settings.companionUrl,
              cookies: getCookiesForUrl(u)
            });
            results.push(r);
          } catch (err) {
            results.push({ ok: false, sourceUrl: u, platform: 'Web', error: err?.message || 'Extract failed', formats: [] });
          }
        }
        listEl.innerHTML = `
          <div class="hairline-list">
            ${results.map((r, i) => `
              <label class="hairline-row">
                <span class="cluster" style="min-inline-size:0;flex:1 1 auto;">
                  <input type="checkbox" class="batch-cb" data-idx="${i}" ${r.ok && r.formats?.length ? 'checked' : 'disabled'}>
                  <span class="stack-xs" style="min-inline-size:0;">
                    <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.title || r.sourceUrl)}</strong>
                    <span class="tiny">${escapeHtml(r.platform)} · ${r.ok ? 'Ready' : escapeHtml(r.error || 'Failed')}</span>
                  </span>
                </span>
              </label>
            `).join('')}
          </div>
          <button type="button" class="btn btn--primary" id="batch-start">Queue Selected</button>
        `;
        listEl.querySelector('#batch-start').addEventListener('click', () => {
          let q = 0;
          listEl.querySelectorAll('.batch-cb:checked').forEach((cb) => {
            const r = results[Number(cb.dataset.idx)];
            if (r?.formats?.[0]) {
              downloadManager.enqueue(r, r.formats[0]);
              q++;
            }
          });
          if (q > 0) hooks.closeSheet?.();
          toast(`Queued ${q} downloads.`);
        });
      });
    });
  }

  function renderClipboardBannerHtml() {
    if (!clipboardCandidate) return '';
    const plat = getApi()?.detectPlatform?.(clipboardCandidate)?.name || 'Link';
    return `
      <div class="clipboard-peek">
        <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
          <span class="tiny">${escapeHtml(plat)} detected in clipboard</span>
          <span class="mono" style="font-size:0.78rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(clipboardCandidate)}</span>
        </div>
        <div class="cluster" style="flex-shrink:0;">
          <button type="button" class="btn btn--sm btn--primary" id="btn-clip-go">Extract</button>
          <button type="button" class="btn btn--sm" id="btn-clip-dismiss" aria-label="Dismiss clipboard link">&times;</button>
        </div>
      </div>
    `;
  }

  function wireClipboardBanner() {
    container.querySelector('#btn-clip-go')?.addEventListener('click', () => {
      const target = clipboardCandidate;
      clipboardCandidate = '';
      if (thumbInput) thumbInput.value = target;
      syncClearBtn();
      runExtract(target);
    });
    container.querySelector('#btn-clip-dismiss')?.addEventListener('click', () => {
      dismissedClip = clipboardCandidate;
      clipboardCandidate = '';
      render(false);
    });
  }

  function renderSavedConfirmationHtml(task) {
    if (!task) return '';
    return `
      <div class="saved-banner">
        <div class="row-between">
          <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
            <strong>Saved ${escapeHtml(task.filename)}</strong>
            <span class="tiny mono">${escapeHtml(task.displayPath || task.filename)}${task.total ? ` · ${formatBytes(task.total)}` : ''}</span>
          </div>
          <span class="pill pill--ok">Done</span>
        </div>
        <div class="cluster">
          ${task.uri ? `<button type="button" class="btn btn--sm btn--primary" id="home-saved-open">Open File</button>` : ''}
          ${task.uri ? `<button type="button" class="btn btn--sm" id="home-saved-share">Share</button>` : ''}
          <button type="button" class="btn btn--sm" id="home-saved-lib">View Library</button>
        </div>
      </div>
    `;
  }

  function wireSavedConfirmation() {
    if (!lastSavedTask) return;
    container.querySelector('#home-saved-open')?.addEventListener('click', () => openSavedFile(lastSavedTask.uri, lastSavedTask.mime || '*/*'));
    container.querySelector('#home-saved-share')?.addEventListener('click', () => shareSavedFile(lastSavedTask.uri, lastSavedTask.mime || '*/*', lastSavedTask.filename));
    container.querySelector('#home-saved-lib')?.addEventListener('click', () => hooks.onOpenLibrary?.());
  }

  function syncFormatButtonStates() {
    if (!lastResult?.ok || !Array.isArray(lastResult.formats)) return;
    container.querySelectorAll('[data-dl]').forEach((btn) => {
      const fmt = lastResult.formats[Number(btn.dataset.dl)];
      if (!fmt) return;
      const task = downloadManager.getTaskByUrl(fmt.url);
      if (!task) {
        btn.disabled = false;
        btn.textContent = 'Save';
        delete btn.dataset.savedUri;
      } else if (task.status === 'queued') {
        btn.disabled = true;
        btn.textContent = 'Queued';
      } else if (task.status === 'downloading') {
        btn.disabled = true;
        btn.textContent = `${task.percent || 0}%`;
      } else if (task.status === 'done') {
        btn.disabled = false;
        btn.textContent = task.uri ? 'Open ✓' : 'Saved ✓';
        if (task.uri) {
          btn.dataset.savedUri = task.uri;
          btn.dataset.savedMime = task.mime || fmt.mime || '*/*';
        }
      } else {
        btn.disabled = false;
        btn.textContent = 'Retry';
      }
    });
  }

  function render(loading = false, pendingUrl = '') {
    if (loading) {
      const platName = getApi()?.detectPlatform?.(pendingUrl)?.name || 'Media';
      container.innerHTML = `
        <div class="home-hero">
          <div class="pill"><span class="live-pulse-dot" aria-hidden="true"></span> Resolving ${escapeHtml(platName)}</div>
          <h1 class="hero-display">Extracting on-device</h1>
          <div class="scanner-bar" aria-hidden="true" style="max-inline-size:240px;"></div>
          <p class="section-sub mono" style="max-inline-size:100%;word-break:break-all;">${escapeHtml(pendingUrl)}</p>
        </div>
      `;
      return;
    }

    if (!lastResult) {
      const catalogLen = getApi()?.PLATFORM_CATALOG?.length || 72;
      const recent = getHistory().slice(0, 3);
      container.innerHTML = `
        <div class="stack-lg">
          ${renderClipboardBannerHtml()}

          <div class="home-hero" style="min-block-size:34dvh;">
            <div class="pill"><span class="live-pulse-dot" aria-hidden="true"></span> Omni Media Engine</div>
            <h1 class="hero-display">Drop any link.</h1>
            <p class="section-sub">${catalogLen}+ platforms on-device · Zero ads · Instant studio labs</p>
            <div class="cluster" style="justify-content:center;">
              <button type="button" class="btn btn--sm btn--primary" id="home-sc-batch">${iconSvg('layers', 15)} Batch Queue</button>
              <button type="button" class="btn btn--sm" id="home-sc-lens">${iconSvg('lens', 15)} Origin Lens</button>
              <button type="button" class="btn btn--sm" id="home-sc-sniffer">${iconSvg('sniffer', 15)} Live Sniffer</button>
              <button type="button" class="btn btn--sm" id="home-sc-tiktok">${iconSvg('search', 15)} TikTok Profile</button>
            </div>
          </div>

          <div class="stack-xs">
            <div class="row-between">
              <span class="group-label">Omni Platforms</span>
              <button type="button" class="btn btn--sm" id="home-all-domains">${catalogLen}+ All &rarr;</button>
            </div>
            <div class="chip-strip">
              ${FEATURED_PLATFORMS.map((p) => `<button type="button" class="chip" data-hplat="${escapeHtml(p.key)}" data-hsample="${escapeHtml(p.sample)}">${escapeHtml(p.label)}</button>`).join('')}
            </div>
          </div>

          ${recent.length ? `
            <div class="stack-xs">
              <div class="row-between">
                <span class="group-label">Recent Activity</span>
                <button type="button" class="btn btn--sm" id="home-open-lib">Library</button>
              </div>
              <div class="hairline-list">
                ${recent.map((h) => `
                  <div class="hairline-row">
                    <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                      <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(h.title || h.filename)}</strong>
                      <span class="tiny mono">${escapeHtml(h.platform)}${h.filesize ? ` · ${formatBytes(h.filesize)}` : ''}${h.displayPath ? ` · ${escapeHtml(h.displayPath)}` : ''}</span>
                    </div>
                    ${h.url ? `<button type="button" class="btn btn--sm" data-recent-re="${escapeHtml(h.url)}">Extract</button>` : ''}
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      `;
      wireClipboardBanner();
      container.querySelector('#home-sc-lens')?.addEventListener('click', () => hooks.onOpenTool?.('origin-lens'));
      container.querySelector('#home-sc-sniffer')?.addEventListener('click', () => hooks.onOpenTool?.('media-sniffer'));
      container.querySelector('#home-sc-tiktok')?.addEventListener('click', () => hooks.onOpenTool?.('tiktok-finder'));
      container.querySelector('#home-sc-batch')?.addEventListener('click', openBatchSheet);
      container.querySelector('#home-all-domains')?.addEventListener('click', () => hooks.onOpenDomains?.());
      container.querySelector('#home-open-lib')?.addEventListener('click', () => hooks.onOpenLibrary?.());
      container.querySelectorAll('[data-hplat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          triggerHaptic('light');
          if (btn.dataset.hplat === 'tiktok') {
            if (thumbInput) {
              thumbInput.placeholder = btn.dataset.hsample;
              thumbInput.focus();
            }
            toast('Paste any TikTok video, photo slide, or @username link below.');
            return;
          }
          if (thumbInput) {
            thumbInput.placeholder = btn.dataset.hsample || 'Paste link...';
            thumbInput.focus();
          }
        });
      });
      container.querySelectorAll('[data-recent-re]').forEach((b) => {
        b.addEventListener('click', () => {
          if (thumbInput) thumbInput.value = b.dataset.recentRe;
          syncClearBtn();
          runExtract(b.dataset.recentRe);
        });
      });
      return;
    }

    if (!lastResult.ok) {
      container.innerHTML = `
        <div class="stack-md">
          ${renderClipboardBannerHtml()}
          <div class="stage-card">
            <div class="stage-meta">
              <div class="row-between">
                <span class="pill pill--err">${escapeHtml(lastResult.platform || 'Extraction Blocked')}</span>
                <button type="button" class="btn btn--sm" id="stage-reset">Clear</button>
              </div>
              <h2 class="stage-title">${escapeHtml(lastResult.error || 'Could not extract directly')}</h2>
              <p class="tiny mono" style="word-break:break-all;">${escapeHtml(lastResult.sourceUrl || '')}</p>
              <div class="cluster">
                <button type="button" class="btn btn--primary" id="stage-open-sniffer">${iconSvg('sniffer', 16)} Open Live Sniffer</button>
                <button type="button" class="btn" id="stage-open-batch">Batch</button>
              </div>
            </div>
          </div>
        </div>
      `;
      wireClipboardBanner();
      container.querySelector('#stage-reset').addEventListener('click', () => { lastResult = null; render(false); });
      container.querySelector('#stage-open-sniffer').addEventListener('click', () => hooks.onOpenTool?.('media-sniffer', lastResult.sourceUrl));
      container.querySelector('#stage-open-batch').addEventListener('click', openBatchSheet);
      return;
    }

    const r = lastResult;

    // Dedicated Rich Creator Profile Card (e.g. TikTok Profile)
    if (r.contentType === 'profile') {
      const p = r.profile || {};
      const st = r.stats || {};
      const avatarUrl = p.avatarUrl || r.thumbnail || '';
      container.innerHTML = `
        <div class="stack-md">
          ${renderClipboardBannerHtml()}
          <div class="stage-card">
            <div class="stage-meta">
              <div class="row-between" style="align-items:flex-start;">
                <div class="cluster" style="flex-wrap:nowrap;min-inline-size:0;flex:1 1 auto;">
                  ${avatarUrl ? `<div class="profile-avatar-box"><img id="vx-prof-avatar" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(r.author)}" referrerpolicy="no-referrer" decoding="async"></div>` : ''}
                  <div class="stack-xs" style="min-inline-size:0;">
                    <h2 class="stage-title">${escapeHtml(p.displayName || r.author || 'Profile')}</h2>
                    <span class="tiny mono">${escapeHtml(r.authorHandle || '')}${p.verified ? ' · Verified' : ''}${p.isPrivate ? ' · Private' : ''}</span>
                  </div>
                </div>
                <button type="button" class="btn btn--sm" id="btn-prof-clear">Clear</button>
              </div>

              <div class="profile-stats-grid">
                <div class="profile-stat-cell" title="${escapeHtml(String(st.followers ?? 0))}">
                  <strong class="mono">${compactCount(st.followers)}</strong>
                  <span class="tiny">Followers</span>
                </div>
                <div class="profile-stat-cell" title="${escapeHtml(String(st.following ?? 0))}">
                  <strong class="mono">${compactCount(st.following)}</strong>
                  <span class="tiny">Following</span>
                </div>
                <div class="profile-stat-cell" title="${escapeHtml(String(st.likes ?? 0))}">
                  <strong class="mono">${compactCount(st.likes)}</strong>
                  <span class="tiny">Likes</span>
                </div>
                <div class="profile-stat-cell" title="${escapeHtml(String(st.videos ?? 0))}">
                  <strong class="mono">${compactCount(st.videos)}</strong>
                  <span class="tiny">Videos</span>
                </div>
              </div>

              ${(p.bio || r.caption) ? `<p class="section-sub" style="white-space:pre-line;">${escapeHtml(p.bio || r.caption)}</p>` : ''}
              <div class="cluster">
                ${r.formats?.[0] ? `<button type="button" class="btn btn--sm btn--primary" data-dl="0">Save HD Avatar</button>` : ''}
                <button type="button" class="btn btn--sm" id="btn-prof-sniffer">${iconSvg('sniffer', 15)} Sniff Videos</button>
                ${(p.bio || r.caption) ? `<button type="button" class="btn btn--sm" id="btn-prof-copy">Copy Bio</button>` : ''}
              </div>
            </div>
          </div>
          ${renderSavedConfirmationHtml(lastSavedTask)}
        </div>
      `;
      wireClipboardBanner();
      wireSavedConfirmation();
      const avEl = container.querySelector('#vx-prof-avatar');
      if (avEl && avatarUrl) attachImageFallback(avEl, avatarUrl, r.sourceUrl);
      container.querySelector('#btn-prof-clear')?.addEventListener('click', () => { lastResult = null; lastSavedTask = null; render(false); });
      container.querySelector('#btn-prof-sniffer')?.addEventListener('click', () => hooks.onOpenTool?.('media-sniffer', r.sourceUrl));
      container.querySelector('#btn-prof-copy')?.addEventListener('click', async () => {
        const ok = await writeClipboardText(p.bio || r.caption || '');
        toast(ok ? 'Bio copied.' : 'Clipboard unavailable.', ok ? 'info' : 'error');
      });
      container.querySelectorAll('[data-dl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.dataset.savedUri) return openSavedFile(btn.dataset.savedUri, btn.dataset.savedMime || '*/*');
          const fmt = r.formats[Number(btn.dataset.dl)];
          if (fmt) { downloadManager.enqueue(r, fmt); syncFormatButtonStates(); }
        });
      });
      syncFormatButtonStates();
      return;
    }

    const imgs = (r.items || []).filter((i) => i.type === 'image' && i.url);
    const activePreviewUrl = imgs[activeSlide]?.url || r.thumbnail || '';
    const hasVideoPreview = r.formats?.[0]?.hasVideo && r.formats?.[0]?.url && !imgs.length;

    container.innerHTML = `
      <div class="stack-md">
        ${renderClipboardBannerHtml()}
        <div class="stage-card">
          <div class="stage-preview">
            ${hasVideoPreview
              ? `<video controls playsinline preload="metadata" poster="${escapeHtml(r.thumbnail || '')}" src="${escapeHtml(r.formats[0].url)}"></video>`
              : activePreviewUrl
                ? `<img id="vx-stage-hero-img" src="${escapeHtml(activePreviewUrl)}" alt="${escapeHtml(r.title)}" referrerpolicy="no-referrer" decoding="async">`
                : `<div style="display:flex;align-items:center;justify-content:center;block-size:100%;" class="tiny">No visual preview</div>`
            }
            <div class="stage-badge-row">
              <span class="stage-badge">${escapeHtml(r.platform)}</span>
              ${imgs.length > 1 ? `<span class="stage-badge mono">${activeSlide + 1} / ${imgs.length}</span>` : ''}
            </div>
          </div>

          <div class="stage-meta">
            <div class="row-between" style="align-items:flex-start;">
              <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                <h2 class="stage-title" id="stage-title-text">${escapeHtml(r.title)}</h2>
                <span class="tiny">${escapeHtml(r.authorHandle || r.author || r.engine)}</span>
              </div>
              <div class="cluster" style="flex-shrink:0;">
                <button type="button" class="btn btn--square" id="btn-rename-stage" aria-label="Rename title">${iconSvg('edit', 16)}</button>
                <button type="button" class="btn btn--square" id="btn-copy-caption" aria-label="Copy caption">${iconSvg('copy', 16)}</button>
                <button type="button" class="btn btn--square" id="btn-stage-lens" aria-label="Find original source">${iconSvg('lens', 16)}</button>
              </div>
            </div>

            ${imgs.length > 1 ? `
              <div class="carousel-strip">
                ${imgs.map((it, idx) => `
                  <button type="button" class="carousel-thumb" data-slide="${idx}" aria-pressed="${idx === activeSlide}" aria-label="Preview image ${idx + 1}">
                    <img data-carousel-img="${idx}" src="${escapeHtml(it.thumbnail || it.url)}" alt="${escapeHtml(it.title || '')}" referrerpolicy="no-referrer" decoding="async">
                  </button>
                `).join('')}
              </div>
            ` : ''}

            ${r.poll?.choices?.length ? `
              <div class="stack-xs">
                <span class="group-label">Poll (${escapeHtml(r.poll.totalVotes || 'votes')})</span>
                ${r.poll.choices.map((c) => `
                  <div class="poll-bar row-between">
                    <span>${escapeHtml(c.text)}</span>
                    <span class="mono tiny">${escapeHtml(c.votes || '')}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        </div>

        <div class="hairline-list">
          ${imgs.length > 1 ? `
            <div class="hairline-row">
              <div class="stack-xs">
                <strong>Original Images (${imgs.length})</strong>
                <span class="tiny">Save every item in full resolution</span>
              </div>
              <button type="button" class="btn btn--sm btn--primary" id="btn-save-all">Save All</button>
            </div>
            <div class="hairline-row">
              <div class="stack-xs">
                <strong>Multi-Page Document</strong>
                <span class="tiny">Combine PNG/JPG/WebP into one PDF</span>
              </div>
              <button type="button" class="btn btn--sm" id="btn-build-pdf">Build PDF</button>
            </div>
          ` : ''}

          ${(r.formats || []).slice(0, 10).map((f, idx) => `
            <div class="hairline-row">
              <div class="stack-xs" style="min-inline-size:0;">
                <strong>${escapeHtml(f.label)}</strong>
                <span class="tiny mono">${escapeHtml((f.ext || '').toUpperCase())}${f.quality ? ` · ${escapeHtml(f.quality)}` : ''}${f.filesize ? ` · ${formatBytes(f.filesize)}` : ''}</span>
              </div>
              <button type="button" class="btn btn--sm ${idx === 0 && imgs.length <= 1 ? 'btn--primary' : ''}" data-dl="${idx}">Save</button>
            </div>
          `).join('')}

          <div class="hairline-row hairline-row--wrap">
            <span class="tiny">Want clean slate or multi-URL batch?</span>
            <div class="cluster">
              <button type="button" class="btn btn--sm" id="btn-stage-batch">Batch</button>
              <button type="button" class="btn btn--sm" id="btn-stage-clear">Clear</button>
            </div>
          </div>
        </div>
        ${renderSavedConfirmationHtml(lastSavedTask)}
      </div>
    `;

    wireClipboardBanner();
    wireSavedConfirmation();

    const imgReferer = r.headers?.Referer || r.headers?.referer || r.sourceUrl || '';
    const heroImg = container.querySelector('#vx-stage-hero-img');
    if (heroImg && activePreviewUrl) attachImageFallback(heroImg, activePreviewUrl, imgReferer);
    container.querySelectorAll('[data-carousel-img]').forEach((imgEl) => {
      const idx = Number(imgEl.dataset.carouselImg);
      const it = imgs[idx];
      if (it) attachImageFallback(imgEl, it.thumbnail || it.url, imgReferer);
    });

    container.querySelectorAll('[data-slide]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSlide = Number(btn.dataset.slide);
        render(false);
      });
    });

    container.querySelector('#btn-rename-stage').addEventListener('click', () => {
      openSheet('Edit Filename Title', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <input class="field-input" id="edit-title-inp" type="text" value="${escapeHtml(r.title)}">
            <button type="button" class="btn btn--primary" id="edit-title-save">Apply Title</button>
          </div>
        `;
        body.querySelector('#edit-title-save').addEventListener('click', () => {
          const val = body.querySelector('#edit-title-inp').value.trim();
          if (val) {
            lastResult.title = val;
            hooks.closeSheet?.();
            toast('Title updated for filename & PDF export.');
            render(false);
          }
        });
      });
    });

    container.querySelector('#btn-copy-caption').addEventListener('click', async () => {
      const ok = await writeClipboardText(r.caption || r.title);
      toast(ok ? 'Caption copied.' : 'Clipboard copy unavailable.', ok ? 'ok' : 'error');
    });

    container.querySelector('#btn-stage-lens').addEventListener('click', () => {
      hooks.onOpenTool?.('origin-lens', activePreviewUrl || r.sourceUrl);
    });

    container.querySelector('#btn-save-all')?.addEventListener('click', () => {
      imgs.forEach((it, idx) => {
        downloadManager.enqueue({ ...r, title: `${r.title}_${idx + 1}` }, {
          label: `Image ${idx + 1}`,
          ext: it.ext || 'png',
          quality: 'Original',
          url: it.url,
          headers: r.headers || {},
          hasVideo: false,
          hasAudio: false
        });
      });
      toast(`Queued ${imgs.length} images.`);
      syncFormatButtonStates();
    });

    container.querySelector('#btn-build-pdf')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        toast('Building multi-page PDF...');
        await downloadManager.exportCarouselPdf(r, 'fit');
      } catch (err) {
        toast(err.message || 'PDF export failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    container.querySelectorAll('[data-dl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.savedUri) {
          openSavedFile(btn.dataset.savedUri, btn.dataset.savedMime || '*/*');
          return;
        }
        const fmt = r.formats[Number(btn.dataset.dl)];
        if (fmt) {
          downloadManager.enqueue(r, fmt);
          toast(`Downloading ${fmt.label}...`);
          syncFormatButtonStates();
        }
      });
    });

    container.querySelector('#btn-stage-batch')?.addEventListener('click', openBatchSheet);
    container.querySelector('#btn-stage-clear')?.addEventListener('click', () => { lastResult = null; lastSavedTask = null; render(false); });
    syncFormatButtonStates();
  }

  thumbInput?.addEventListener('input', syncClearBtn);
  thumbClear?.addEventListener('click', () => {
    if (thumbInput) {
      thumbInput.value = '';
      thumbInput.focus();
    }
    syncClearBtn();
  });

  thumbForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    runExtract();
  });

  thumbPaste?.addEventListener('click', async () => {
    const rawClip = (await readClipboardText()).trim();
    const clip = extractFirstUrlFromText(rawClip) || (/^tiktok\.com|^[a-z0-9.-]+\.[a-z]{2,}/i.test(rawClip) ? rawClip : '');
    if (!clip) return toast('No URL found in clipboard.', 'error');
    if (thumbInput) thumbInput.value = clip;
    syncClearBtn();
    clipboardCandidate = '';
    runExtract(clip);
  });

  downloadManager.subscribe(() => {
    syncFormatButtonStates();
  });

  syncClearBtn();
  render(false);
  peekClipboard();

  return {
    extractUrl: runExtract,
    peekClipboard,
    openBatch: openBatchSheet,
    notifyDownloadComplete: (task) => {
      if (lastResult?.ok && (!task.sourceUrl || task.sourceUrl === lastResult.sourceUrl)) {
        lastSavedTask = task;
        render(false);
      } else {
        syncFormatButtonStates();
      }
    }
  };
}
