import { escapeHtml, formatBytes } from '../utils/filename.js';
import { getCookiesForUrl, getCookiesMap, getHistory, getSettings, saveSettings, setDomainCookie } from '../utils/storage.js';
import {
  attachImageFallback,
  extractFirstUrlFromText,
  getScraperTransport,
  getVexzhaEngine,
  openCookieLogin,
  openSavedFile,
  openSniffer,
  readClipboardText,
  shareSavedFile,
  triggerHaptic,
  writeClipboardText
} from '../bridge/nativeBridge.js';
import { fetchSimProfilePage, isSimUrl, resolveSimExtract } from '../bridge/nativeSimulator.js';
import { ACTIVE_STATES, RUNNING_TRANSFER_STATES, downloadManager } from './downloadManager.js';
import { iconSvg } from '../utils/icons.js';
import { t } from '../i18n/index.js';

function compactCount(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

function getDomainFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

export function initHomeView(container, openSheet, toast, hooks = {}) {
  let lastResult = null;
  let lastSavedTask = null;
  let clipboardCandidate = '';
  let dismissedClip = '';
  let lastExtractedUrl = '';
  let isExtracting = false;
  let activeSlide = 0;
  let inlineEditingTitle = false;
  let customFormatsExpanded = false;

  // Profile feed pagination state
  let profilePage = 1;
  let profileCursorStack = [''];
  let profileFeedLoading = false;
  const profileSelected = new Set();

  const getApi = () => globalThis.VexzhaScrapers;

  // Persistent DOM scaffold — #home-intake-slot is mounted ONCE and NEVER wiped
  container.innerHTML = `
    <div class="stack-lg">
      <div id="home-clip-slot"></div>
      <div id="home-intake-slot">
        <form class="home-intake-card" id="vx-thumb-intake">
          <div class="intake-row">
            <span class="intake-lead-icon">${iconSvg('link', 16)}</span>
            <input class="intake-input" id="vx-thumb-url" type="url" inputmode="url" placeholder="Paste link or @creator..." aria-label="Media link">
            <button type="button" class="intake-clear" id="vx-thumb-clear" aria-label="Clear URL" hidden>&times;</button>
          </div>
          <div class="intake-actions">
            <button type="button" class="intake-icon-btn" id="vx-thumb-paste" aria-label="${escapeHtml(t('paste'))}" title="${escapeHtml(t('paste'))}">${iconSvg('paste', 18)}</button>
            <button type="button" class="intake-icon-btn" id="home-btn-batch" aria-label="Batch URLs" title="Batch">${iconSvg('layers', 18)}</button>
            <button type="submit" class="btn btn--primary" id="vx-thumb-go">${iconSvg('download', 17)} <span>${escapeHtml(t('analyze'))}</span></button>
          </div>
        </form>
      </div>
      <div id="home-stage-slot"></div>
      <div id="home-discover-slot" class="stack-lg"></div>
      <div id="home-recent-slot"></div>
    </div>
  `;

  const clipSlot = container.querySelector('#home-clip-slot');
  const stageSlot = container.querySelector('#home-stage-slot');
  const discoverSlot = container.querySelector('#home-discover-slot');
  const recentSlot = container.querySelector('#home-recent-slot');
  const thumbInput = container.querySelector('#vx-thumb-url');
  const thumbForm = container.querySelector('#vx-thumb-intake');
  const thumbPaste = container.querySelector('#vx-thumb-paste');
  const thumbClear = container.querySelector('#vx-thumb-clear');
  const batchBtn = container.querySelector('#home-btn-batch');

  function syncClearBtn() {
    if (thumbClear && thumbInput) {
      thumbClear.hidden = !thumbInput.value.trim();
    }
  }

  function setUrl(u) {
    const val = String(u || '').trim();
    if (thumbInput) {
      thumbInput.value = val;
      thumbInput.removeAttribute('aria-invalid');
    }
    syncClearBtn();
  }

  function buildCtx(targetUrl) {
    const settings = getSettings();
    const ck = getCookiesForUrl(targetUrl);
    return {
      allowAdult: false,
      waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
      waguriUrl: settings.waguriUrl || '',
      companionUrl: settings.companionUrl || '',
      cookies: ck,
      cookieHeader: ck,
      cookiesByDomain: getCookiesMap(),
      nativeEngine: getVexzhaEngine(),
      transport: getScraperTransport()
    };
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
        renderClipSlot();
      }
    }
  }

  function renderClipSlot() {
    if (!clipboardCandidate) {
      clipSlot.innerHTML = '';
      return;
    }
    const det = getApi()?.detectPlatform?.(clipboardCandidate);
    const plat = (det && !det.adult) ? det.name : 'Link';
    clipSlot.innerHTML = `
      <div class="clipboard-peek">
        <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
          <span class="tiny">${escapeHtml(plat)} in clipboard</span>
          <span class="mono" style="font-size:0.78rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(clipboardCandidate)}</span>
        </div>
        <div class="cluster" style="flex-shrink:0;">
          <button type="button" class="btn btn--sm btn--primary" id="btn-clip-go">Extract</button>
          <button type="button" class="btn btn--square" id="btn-clip-dismiss" aria-label="Dismiss clipboard link">&times;</button>
        </div>
      </div>
    `;
    clipSlot.querySelector('#btn-clip-go')?.addEventListener('click', () => {
      const target = clipboardCandidate;
      clipboardCandidate = '';
      renderClipSlot();
      setUrl(target);
      runExtract(target);
    });
    clipSlot.querySelector('#btn-clip-dismiss')?.addEventListener('click', () => {
      dismissedClip = clipboardCandidate;
      clipboardCandidate = '';
      renderClipSlot();
    });
  }

  const HOME_PLATFORMS = [
    { id: 'youtube', name: 'YouTube', domain: 'youtube.com', sample: 'https://www.youtube.com/watch?v=', icon: 'youtube' },
    { id: 'tiktok', name: 'TikTok', domain: 'tiktok.com', sample: 'https://www.tiktok.com/@', icon: 'tiktok' },
    { id: 'instagram', name: 'Instagram', domain: 'instagram.com', sample: 'https://www.instagram.com/', icon: 'instagram' },
    { id: 'twitter', name: 'X', domain: 'x.com', sample: 'https://x.com/', icon: 'twitterx' },
    { id: 'reddit', name: 'Reddit', domain: 'reddit.com', sample: 'https://www.reddit.com/', icon: 'reddit' },
    { id: 'bluesky', name: 'Bluesky', domain: 'bsky.app', sample: 'https://bsky.app/profile/', icon: 'bluesky' },
    { id: 'telegram', name: 'Telegram', domain: 't.me', sample: 'https://t.me/s/', icon: 'telegram' },
    { id: 'pixiv', name: 'Pixiv', domain: 'pixiv.net', sample: 'https://www.pixiv.net/artworks/', icon: 'pixiv' },
    { id: 'pinterest', name: 'Pinterest', domain: 'pinterest.com', sample: 'https://www.pinterest.com/', icon: 'pinterest' },
    { id: 'soundcloud', name: 'SoundCloud', domain: 'soundcloud.com', sample: 'https://soundcloud.com/', icon: 'soundcloud' },
    { id: 'bilibili', name: 'Bilibili', domain: 'bilibili.com', sample: 'https://www.bilibili.com/video/', icon: 'bilibili' },
    { id: 'all', name: 'All', domain: '', sample: '', icon: 'grid' }
  ];

  function openPlatformQuickSheet(plat) {
    if (!plat || plat.id === 'all') {
      hooks.onOpenDomains?.();
      return;
    }
    openSheet(plat.name, (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <div class="exp-row" style="border-radius:var(--r-card);">
            <div class="exp-row-lead">
              <span class="exp-icon-badge">${iconSvg(plat.icon, 20)}</span>
              <div class="exp-row-text">
                <strong class="exp-row-title">${escapeHtml(plat.name)}</strong>
                <span class="exp-row-sub mono">${escapeHtml(plat.domain)}</span>
              </div>
            </div>
            <span class="platform-count-pill">Ready</span>
          </div>
          <div class="btn-pair-grid">
            <button type="button" class="btn btn--primary" id="pl-paste-go">${iconSvg('paste', 16)} Paste &amp; Extract</button>
            <button type="button" class="btn" id="pl-cookie-go">${iconSvg('cookie', 16)} Cookie Login</button>
          </div>
          <div class="btn-pair-grid">
            <button type="button" class="btn" id="pl-grab-go">${iconSvg('sniffer', 16)} Auto-Grab</button>
            <button type="button" class="btn" id="pl-fill-go">${iconSvg('link', 16)} Prefix URL</button>
          </div>
        </div>
      `;
      body.querySelector('#pl-paste-go')?.addEventListener('click', async () => {
        hooks.closeSheet?.();
        const rawClip = (await readClipboardText()).trim();
        const clip = extractFirstUrlFromText(rawClip);
        if (clip) {
          setUrl(clip);
          runExtract(clip);
        } else {
          setUrl(plat.sample);
          thumbInput?.focus();
          toast(`Paste a ${plat.name} link in the bar.`);
        }
      });
      body.querySelector('#pl-cookie-go')?.addEventListener('click', async () => {
        const res = await openCookieLogin(plat.domain);
        if (res?.ok) {
          hooks.closeSheet?.();
          toast(`Saved cookies for ${plat.domain}.`);
        } else {
          toast('Cookie Profile WebView login activates in Android/iOS APK, or import cookies.txt in Settings.', 'error');
        }
      });
      body.querySelector('#pl-grab-go')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        launchAutoGrab(`https://${plat.domain}/`);
      });
      body.querySelector('#pl-fill-go')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        setUrl(plat.sample);
        thumbInput?.focus();
      });
    });
  }

  function renderDiscoverSlot() {
    if (!discoverSlot) return;
    if (lastResult || isExtracting) {
      discoverSlot.innerHTML = '';
      discoverSlot.hidden = true;
      return;
    }
    discoverSlot.hidden = false;
    const catalogAll = getApi()?.PLATFORM_CATALOG || [];
    const catLen = catalogAll.filter((p) => !p.adult).length || 60;
    const FOUR_PLATFORMS = HOME_PLATFORMS.filter((p) => ['youtube', 'tiktok', 'instagram', 'twitter'].includes(p.id));
    discoverSlot.innerHTML = `
      <div class="home-quick-grid">
        <button type="button" class="quick-tile" id="hq-lens">
          <span class="quick-tile-badge">${iconSvg('lens', 19)}</span>
          <span class="quick-tile-label">Lens</span>
        </button>
        <button type="button" class="quick-tile" id="hq-sniffer">
          <span class="quick-tile-badge">${iconSvg('sniffer', 19)}</span>
          <span class="quick-tile-label">Sniffer</span>
        </button>
        <button type="button" class="quick-tile" id="hq-cookies">
          <span class="quick-tile-badge">${iconSvg('cookie', 19)}</span>
          <span class="quick-tile-label">Cookies</span>
        </button>
        <button type="button" class="quick-tile" id="hq-batch">
          <span class="quick-tile-badge">${iconSvg('layers', 19)}</span>
          <span class="quick-tile-label">Batch</span>
        </button>
      </div>

      <section class="platform-card" aria-label="Supported platforms">
        <div class="platform-head">
          <span class="platform-head-title">${iconSvg('globe', 15)} <span>Supported Platforms</span></span>
          <button type="button" class="text-link-btn mono" data-home-plat="all">${catLen}+ All &rarr;</button>
        </div>
        <div class="platform-row-4">
          ${FOUR_PLATFORMS.map((p) => `
            <button type="button" class="platform-chip-4" data-home-plat="${escapeHtml(p.id)}">
              <span class="platform-pill-icon">${iconSvg(p.icon, 16)}</span>
              <span>${escapeHtml(p.name)}</span>
            </button>
          `).join('')}
        </div>
      </section>
    `;
    discoverSlot.querySelector('#hq-lens')?.addEventListener('click', () => hooks.onOpenTool?.('origin-lens', thumbInput?.value?.trim() || ''));
    discoverSlot.querySelector('#hq-sniffer')?.addEventListener('click', () => hooks.onOpenTool?.('media-sniffer', thumbInput?.value?.trim() || ''));
    discoverSlot.querySelector('#hq-cookies')?.addEventListener('click', () => hooks.onOpenCookies?.());
    discoverSlot.querySelector('#hq-batch')?.addEventListener('click', openBatchSheet);
    discoverSlot.querySelectorAll('[data-home-plat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = HOME_PLATFORMS.find((x) => x.id === btn.dataset.homePlat);
        openPlatformQuickSheet(p);
      });
    });
  }

  function renderRecentSlot() {
    if (lastResult || isExtracting) {
      recentSlot.innerHTML = '';
      return;
    }
    const recent = getHistory().filter((h) => h.url).slice(0, 3);
    if (!recent.length) {
      recentSlot.innerHTML = '';
      return;
    }
    recentSlot.innerHTML = `
      <div class="stack-xs">
        <div class="row-between">
          <span class="group-label">Recent</span>
          <button type="button" class="text-link-btn" id="home-open-lib">${escapeHtml(t('navLibrary'))} &rarr;</button>
        </div>
        <div class="hairline-list">
          ${recent.map((h) => `
            <div class="hairline-row">
              <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:0.86rem;">${escapeHtml(h.title || h.filename)}</strong>
                <span class="tiny mono">${escapeHtml(h.platform)}${h.filesize ? ` · ${formatBytes(h.filesize)}` : ''}</span>
              </div>
              <button type="button" class="btn btn--pill-tonal" data-recent-re="${escapeHtml(h.url)}">Extract</button>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    recentSlot.querySelector('#home-open-lib')?.addEventListener('click', () => hooks.onOpenLibrary?.());
    recentSlot.querySelectorAll('[data-recent-re]').forEach((b) => {
      b.addEventListener('click', () => {
        setUrl(b.dataset.recentRe);
        runExtract(b.dataset.recentRe);
      });
    });
  }

  async function runExtract(rawUrl) {
    const rawInput = String(rawUrl || thumbInput?.value || '').trim();
    const extractedUrl = extractFirstUrlFromText(rawInput) || rawInput;
    if (!extractedUrl) {
      thumbInput?.setAttribute('aria-invalid', 'true');
      return toast('Paste a media URL or share link first.', 'error');
    }
    setUrl(extractedUrl);
    const api = getApi();
    if (!api) return toast('Extractor bundle not loaded.', 'error');

    isExtracting = true;
    clipboardCandidate = '';
    lastExtractedUrl = extractedUrl;
    lastSavedTask = null;
    inlineEditingTitle = false;
    customFormatsExpanded = false;
    profilePage = 1;
    profileCursorStack = [''];
    profileSelected.clear();
    triggerHaptic('light');
    renderClipSlot();
    renderDiscoverSlot();
    renderRecentSlot();
    renderStage(true, extractedUrl);

    try {
      const simRes = isSimUrl(extractedUrl) ? resolveSimExtract(extractedUrl) : null;
      const res = simRes || await api.extract(extractedUrl, buildCtx(extractedUrl));
      lastResult = res;
      activeSlide = 0;
      isExtracting = false;
      renderStage(false);
      if (!res.ok) {
        const errToast = res.code === 'ADULT_GATE_REQUIRED' ? 'This domain is not supported.' : (res.error || 'Extraction failed.');
        toast(errToast, 'error');
      } else if (shouldAutoConfigure(res, res.formats?.[0])) {
        openConfigureSheet(res, res.formats?.[0]);
      }
    } catch (err) {
      lastResult = { ok: false, error: err?.message || 'Unexpected extractor error', sourceUrl: extractedUrl, platform: 'Web' };
      isExtracting = false;
      renderStage(false);
      toast(lastResult.error, 'error');
    }
  }

  async function launchAutoGrab(targetUrl) {
    const res = await openSniffer({ url: targetUrl || 'https://', autoGrab: true });
    if (res?.cookies) {
      const dom = getDomainFromUrl(targetUrl);
      if (dom) setDomainCookie(dom, res.cookies);
    }
    if (res?.ok && res?.streamUrl) {
      setUrl(res.streamUrl);
      runExtract(res.streamUrl);
      return;
    }
    if (res?.webFallback) {
      hooks.onOpenTool?.('media-sniffer', targetUrl);
    }
  }

  function openBatchSheet() {
    openSheet('Batch Multi-URL Queue', (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <div>
            <label class="field-label" for="batch-urls">One link or cloud share per line (max 20)</label>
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
        const results = [];
        for (const u of lines) {
          try {
            const r = await getApi().extract(u, buildCtx(u));
            results.push(r);
          } catch (err) {
            results.push({ ok: false, sourceUrl: u, platform: 'Web', error: err?.message || 'Extract failed', formats: [] });
          }
        }
        listEl.innerHTML = `
          <div class="hairline-list">
            ${results.map((r, i) => {
              const masked = r.code === 'ADULT_GATE_REQUIRED';
              const rowPlat = masked ? 'Unsupported' : r.platform;
              const rowErr = masked ? 'This domain is not supported' : (r.error || 'Failed');
              return `
              <label class="hairline-row">
                <span class="cluster" style="min-inline-size:0;flex:1 1 auto;">
                  <input type="checkbox" class="batch-cb" data-idx="${i}" ${r.ok && r.formats?.length ? 'checked' : 'disabled'}>
                  <span class="stack-xs" style="min-inline-size:0;">
                    <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.title || r.sourceUrl)}</strong>
                    <span class="tiny">${escapeHtml(rowPlat)} · ${r.ok ? 'Ready' : escapeHtml(rowErr)}</span>
                  </span>
                </span>
              </label>
            `;
            }).join('')}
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
          toast(`Queued ${q} download(s).`);
        });
      });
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
    stageSlot.querySelector('#home-saved-open')?.addEventListener('click', () => openSavedFile(lastSavedTask.uri, lastSavedTask.mime || '*/*'));
    stageSlot.querySelector('#home-saved-share')?.addEventListener('click', () => shareSavedFile(lastSavedTask.uri, lastSavedTask.mime || '*/*', lastSavedTask.filename));
    stageSlot.querySelector('#home-saved-lib')?.addEventListener('click', () => hooks.onOpenLibrary?.());
  }

  function shouldAutoConfigure(meta, fmt) {
    if (!meta || !fmt) return false;
    return Boolean(meta.isPlaylist || meta.contentType === 'playlist' || fmt.engineOnly || fmt.ambiguous);
  }

  async function startCheckedDownload(meta, fmt, opts = {}) {
    if (!meta || !fmt) return;
    if (meta.isPlaylist && Array.isArray(meta.playlistEntries) && meta.playlistEntries.length) {
      downloadManager.enqueuePlaylist(meta, meta.playlistEntries, opts);
      toast(`Queued playlist (${meta.playlistEntries.length} items).`);
      syncFormatButtonStates();
      return;
    }
    const res = await downloadManager.enqueueChecked(meta, fmt, opts);
    if (res.duplicate) {
      openSheet('Already Saved / Queued', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <p class="section-sub">${escapeHtml(res.existing?.filename || meta.title || 'This media')} already exists (${escapeHtml(res.reason)}). Download another copy?</p>
            <div class="btn-pair-grid">
              <button type="button" class="btn" id="dup-skip">Skip</button>
              <button type="button" class="btn btn--primary" id="dup-force">Download Anyway</button>
            </div>
          </div>
        `;
        body.querySelector('#dup-skip').addEventListener('click', () => hooks.closeSheet?.());
        body.querySelector('#dup-force').addEventListener('click', () => {
          hooks.closeSheet?.();
          downloadManager.enqueue(meta, fmt, { ...opts, forceDuplicate: true });
          toast(`Downloading ${fmt.label}...`);
          syncFormatButtonStates();
        });
      });
      return;
    }
    toast(`Downloading ${fmt.label}...`);
    syncFormatButtonStates();
  }

  function openConfigureSheet(meta, initialFmt) {
    const fmts = meta?.formats || [];
    if (!fmts.length) return;
    const settings = getSettings();
    let selIdx = Math.max(0, fmts.indexOf(initialFmt));
    const domain = getDomainFromUrl(meta.sourceUrl || '');
    const hasDomainCookie = Boolean(getCookiesForUrl(meta.sourceUrl || ''));

    openSheet('Configure Download', (body) => {
      const f = fmts[selIdx] || fmts[0];
      const defaultSubdir = (!f.hasVideo && f.hasAudio) ? 'Music/Vexzha' : (settings.storageSubdir || 'Download/Vexzha');
      body.innerHTML = `
        <div class="stack-md">
          <div>
            <label class="field-label" for="cfg-fmt">Format / Quality</label>
            <select class="field-select" id="cfg-fmt">
              ${fmts.map((it, idx) => `<option value="${idx}" ${idx === selIdx ? 'selected' : ''}>${escapeHtml(it.label)}${it.filesize ? ` (${formatBytes(it.filesize)})` : ''}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="cfg-name">Custom Filename (optional)</label>
            <input class="field-input" id="cfg-name" type="text" placeholder="${escapeHtml(meta.title || 'Auto from template')}">
          </div>
          <div>
            <label class="field-label" for="cfg-subdir">Destination Bucket</label>
            <select class="field-select" id="cfg-subdir">
              <option value="Download/Vexzha" ${defaultSubdir === 'Download/Vexzha' ? 'selected' : ''}>Download/Vexzha</option>
              <option value="Music/Vexzha" ${defaultSubdir === 'Music/Vexzha' ? 'selected' : ''}>Music/Vexzha</option>
              <option value="Documents/Vexzha" ${defaultSubdir === 'Documents/Vexzha' ? 'selected' : ''}>Documents/Vexzha</option>
            </select>
          </div>
          <div class="hairline-list">
            <label class="hairline-row">
              <span>Use Cookies ${domain ? `(${escapeHtml(domain)})` : ''}</span>
              <input type="checkbox" id="cfg-cookies" ${(hasDomainCookie || meta.cookies) ? 'checked' : ''}>
            </label>
            <label class="hairline-row">
              <span>Embed Subtitles</span>
              <input type="checkbox" id="cfg-subs" ${settings.defaultEmbedSubs ? 'checked' : ''}>
            </label>
            <label class="hairline-row">
              <span>Embed Thumbnail</span>
              <input type="checkbox" id="cfg-thumb" ${settings.defaultEmbedThumb ? 'checked' : ''}>
            </label>
            <label class="hairline-row">
              <span>aria2c Multi-Connection</span>
              <input type="checkbox" id="cfg-aria2" ${settings.defaultUseAria2 ? 'checked' : ''}>
            </label>
            <label class="hairline-row">
              <span>Remember these settings</span>
              <input type="checkbox" id="cfg-remember" ${settings.rememberConfigure ? 'checked' : ''}>
            </label>
          </div>
          <button type="button" class="btn btn--primary" id="cfg-go">Start Download</button>
        </div>
      `;

      body.querySelector('#cfg-go').addEventListener('click', () => {
        const picked = fmts[Number(body.querySelector('#cfg-fmt').value) || 0] || fmts[0];
        const customNameRaw = body.querySelector('#cfg-name').value.trim();
        const subdir = body.querySelector('#cfg-subdir').value;
        const useCookies = body.querySelector('#cfg-cookies').checked;
        const embedSubs = body.querySelector('#cfg-subs').checked;
        const embedThumb = body.querySelector('#cfg-thumb').checked;
        const useAria2 = body.querySelector('#cfg-aria2').checked;
        const remember = body.querySelector('#cfg-remember').checked;

        if (remember) {
          saveSettings({
            rememberConfigure: true,
            defaultEmbedSubs: embedSubs,
            defaultEmbedThumb: embedThumb,
            defaultUseAria2: useAria2
          });
        }

        const ext = picked.ext || 'mp4';
        const customFilename = customNameRaw
          ? (/\.[a-z0-9]{2,5}$/i.test(customNameRaw) ? customNameRaw : `${customNameRaw}.${ext}`)
          : '';

        hooks.closeSheet?.();
        startCheckedDownload(meta, picked, {
          customFilename,
          subdir,
          useCookies,
          cookies: useCookies ? (getCookiesForUrl(meta.sourceUrl || '') || '') : '',
          embedSubs,
          embedThumb,
          useAria2
        });
      });
    });
  }

  function syncFormatButtonStates() {
    if (!lastResult?.ok || !Array.isArray(lastResult.formats)) return;
    stageSlot.querySelectorAll('[data-dl]').forEach((btn) => {
      const fmt = lastResult.formats[Number(btn.dataset.dl)];
      if (!fmt) return;
      const task = downloadManager.getTaskByUrl(fmt.url);
      if (!task) {
        btn.disabled = false;
        btn.textContent = fmt.needsMux ? 'Save Mux' : 'Save';
        delete btn.dataset.savedUri;
      } else if (task.state === 'idle' || task.state === 'fetching_info' || task.state === 'ready_with_info' || task.state === 'waiting_for_network') {
        btn.disabled = true;
        btn.textContent = task.state === 'waiting_for_network' ? 'Waiting' : 'Queued';
      } else if (RUNNING_TRANSFER_STATES.has(task.state)) {
        btn.disabled = true;
        btn.textContent = task.state === 'merging' ? 'Muxing' : `${task.percent || 0}%`;
      } else if (task.state === 'completed') {
        btn.disabled = false;
        btn.textContent = task.uri ? 'Open' : 'Saved';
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

  async function loadProfilePage(targetPage, cursor) {
    if (!lastResult || profileFeedLoading) return;
    const api = getApi();
    const isSim = isSimUrl(lastResult.sourceUrl);
    if (!isSim && typeof api?.fetchProfilePage !== 'function') {
      toast('Profile pagination unavailable in this bundle.', 'error');
      return;
    }
    profileFeedLoading = true;
    renderStage(false);
    try {
      const nextRes = isSim
        ? fetchSimProfilePage(lastResult.sourceUrl, { page: targetPage })
        : await api.fetchProfilePage(lastResult.sourceUrl, {
            cursor: cursor || '',
            page: targetPage,
            pageSize: 8
          }, buildCtx(lastResult.sourceUrl));
      if (nextRes?.ok) {
        profilePage = nextRes.page || targetPage;
        if (nextRes.nextCursor && !profileCursorStack[profilePage]) {
          profileCursorStack[profilePage] = nextRes.nextCursor;
        }
        lastResult = {
          ...lastResult,
          ...nextRes,
          profile: nextRes.profile || lastResult.profile,
          stats: nextRes.stats || lastResult.stats,
          items: (nextRes.items || []).slice(0, 8)
        };
        profileSelected.clear();
      } else {
        toast(nextRes?.error || 'Could not load profile page.', 'error');
      }
    } catch (err) {
      toast(err?.message || 'Profile pagination failed.', 'error');
    } finally {
      profileFeedLoading = false;
      renderStage(false);
    }
  }

  function renderProfileFeed(r) {
    const p = r.profile || {};
    const st = r.stats || {};
    const avatarUrl = p.avatarUrl || r.avatar || r.thumbnail || '';
    const displayName = p.displayName || r.author || r.title || 'Creator';
    const handleText = r.authorHandle || r.handle || '';
    const bioText = p.bio || r.bio || r.caption || '';
    const pageItems = (r.items || []).slice(0, 8);
    const domain = getDomainFromUrl(r.sourceUrl);
    const hasMore = Boolean(r.hasMore || r.nextCursor);
    const allSelected = pageItems.length > 0 && pageItems.every((_, i) => profileSelected.has(i));

    stageSlot.innerHTML = `
      <div class="stack-md">
        <div class="stage-card">
          <div class="stage-meta">
            <div class="row-between" style="align-items:flex-start;">
              <div class="cluster" style="flex-wrap:nowrap;min-inline-size:0;flex:1 1 auto;">
                ${avatarUrl ? `<div class="profile-avatar-box"><img id="vx-prof-avatar" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(displayName)}" referrerpolicy="no-referrer" decoding="async"></div>` : ''}
                <div class="stack-xs" style="min-inline-size:0;">
                  <h2 class="stage-title">${escapeHtml(displayName)}</h2>
                  <span class="tiny mono">${escapeHtml(handleText)}${p.verified ? ' · Verified' : ''}</span>
                </div>
              </div>
              <button type="button" class="btn btn--sm" id="btn-prof-clear">Clear</button>
            </div>

            ${(st.followers !== undefined || st.videos !== undefined || st.posts !== undefined) ? `
              <div class="profile-stats-grid">
                <div class="profile-stat-cell"><strong class="mono">${compactCount(st.followers)}</strong><span class="tiny">Followers</span></div>
                <div class="profile-stat-cell"><strong class="mono">${compactCount(st.following)}</strong><span class="tiny">Following</span></div>
                <div class="profile-stat-cell"><strong class="mono">${compactCount(st.likes)}</strong><span class="tiny">Likes</span></div>
                <div class="profile-stat-cell"><strong class="mono">${compactCount(st.videos ?? st.posts ?? pageItems.length)}</strong><span class="tiny">Posts</span></div>
              </div>
            ` : ''}

            ${bioText ? `<p class="section-sub" style="white-space:pre-line;">${escapeHtml(bioText)}</p>` : ''}

            <div class="cluster">
              ${(r.formats?.[0] || avatarUrl) ? `<button type="button" class="btn btn--sm" id="btn-prof-avatar">Save Avatar</button>` : ''}
              ${r.needsCookies ? `<button type="button" class="btn btn--sm btn--primary" id="btn-prof-cookie">Sign in with Cookie Profile</button>` : ''}
              <button type="button" class="btn btn--sm" id="btn-prof-sniffer">${iconSvg('sniffer', 14)} Auto-Grab</button>
            </div>
          </div>
        </div>

        ${profileFeedLoading ? `
          <div class="skeleton-card"><div class="skeleton-media" style="aspect-ratio:2/1;"></div><div class="skeleton-body"><div class="skeleton-line" style="inline-size:60%;"></div></div></div>
        ` : pageItems.length ? `
          <div class="stack-sm">
            <div class="row-between" style="flex-wrap:wrap;gap:6px;">
              <div class="cluster">
                <button type="button" class="btn btn--sm" id="prof-select-all">${allSelected ? 'Deselect' : `Select All (${pageItems.length})`}</button>
                <div class="range-picker-row">
                  <input class="field-input mono" id="prof-range-from" type="number" min="1" max="${pageItems.length}" value="1" aria-label="Range from">
                  <span class="tiny">to</span>
                  <input class="field-input mono" id="prof-range-to" type="number" min="1" max="${pageItems.length}" value="${pageItems.length}" aria-label="Range to">
                  <button type="button" class="btn btn--sm" id="prof-range-apply">Range</button>
                </div>
              </div>
              <button type="button" class="btn btn--sm btn--primary" id="prof-dl-selected">${profileSelected.size ? `Download Selected (${profileSelected.size})` : 'Download Page'}</button>
            </div>

            <div class="profile-feed-grid">
              ${pageItems.map((it, idx) => {
                const isSel = profileSelected.has(idx);
                const thumb = it.thumbnail || it.url || '';
                return `
                  <article class="profile-feed-card ${isSel ? 'is-selected' : ''}" data-pf-card="${idx}">
                    <div class="profile-feed-thumb" data-pf-toggle="${idx}">
                      ${thumb ? `<img data-pf-img="${idx}" src="${escapeHtml(thumb)}" alt="${escapeHtml(it.title || `Item ${idx + 1}`)}" loading="lazy" referrerpolicy="no-referrer" decoding="async">` : `<span class="tiny mono">MEDIA</span>`}
                      <span class="profile-feed-idx mono">${(profilePage - 1) * 8 + idx + 1}${isSel ? ' ✓' : ''}</span>
                    </div>
                    <div class="profile-feed-meta">
                      <span class="profile-feed-title">${escapeHtml(it.title || `Post ${idx + 1}`)}</span>
                      <button type="button" class="btn btn--square" data-pf-dl="${idx}" aria-label="Download item ${idx + 1}">${iconSvg('download', 15)}</button>
                    </div>
                  </article>
                `;
              }).join('')}
            </div>

            <div class="row-between">
              <button type="button" class="btn btn--sm" id="prof-prev" ${profilePage <= 1 ? 'disabled' : ''}>Prev</button>
              <span class="mono tiny" id="prof-page-label">Page ${profilePage}</span>
              <button type="button" class="btn btn--sm" id="prof-next" ${!hasMore ? 'disabled' : ''}>Next</button>
            </div>
          </div>
        ` : `
          <div class="empty-box">
            <strong>No feed items found on this page</strong>
            <p class="tiny">${r.needsCookies ? 'Sign in with Cookie Profile above to unlock private or gated feeds.' : 'Try Auto-Grab in WebView for JS-rendered feeds.'}</p>
          </div>
        `}
        ${renderSavedConfirmationHtml(lastSavedTask)}
      </div>
    `;

    wireSavedConfirmation();
    const avEl = stageSlot.querySelector('#vx-prof-avatar');
    if (avEl && avatarUrl) attachImageFallback(avEl, avatarUrl, r.sourceUrl, { compactLabel: true });
    stageSlot.querySelectorAll('[data-pf-img]').forEach((imgEl) => {
      const idx = Number(imgEl.dataset.pfImg);
      const it = pageItems[idx];
      if (it) attachImageFallback(imgEl, it.thumbnail || it.url, it.sourceUrl || r.sourceUrl, { compactLabel: true });
    });

    stageSlot.querySelector('#btn-prof-clear')?.addEventListener('click', () => {
      lastResult = null;
      lastSavedTask = null;
      renderStage(false);
      renderDiscoverSlot();
      renderRecentSlot();
    });

    stageSlot.querySelector('#btn-prof-avatar')?.addEventListener('click', () => {
      const fmt = r.formats?.[0] || { label: 'Avatar', ext: 'jpg', quality: 'HD', url: avatarUrl, hasVideo: false, hasAudio: false };
      downloadManager.enqueue({ ...r, title: `${r.author || 'creator'}_avatar` }, fmt);
      toast('Saving avatar...');
    });

    stageSlot.querySelector('#btn-prof-cookie')?.addEventListener('click', async () => {
      const res = await openCookieLogin(domain || r.sourceUrl);
      if (res?.ok) {
        toast(`Saved cookies for ${res.domain || domain}. Reloading feed...`);
        runExtract(r.sourceUrl);
      } else {
        toast('Sign in via Cookie Profile requires native Android/iOS APK, or import cookies.txt in Settings.', 'error');
      }
    });

    stageSlot.querySelector('#btn-prof-sniffer')?.addEventListener('click', () => launchAutoGrab(r.sourceUrl));

    stageSlot.querySelector('#prof-select-all')?.addEventListener('click', () => {
      if (allSelected) profileSelected.clear();
      else pageItems.forEach((_, i) => profileSelected.add(i));
      renderStage(false);
    });

    stageSlot.querySelector('#prof-range-apply')?.addEventListener('click', () => {
      const from = Math.max(1, Math.min(pageItems.length, Number(stageSlot.querySelector('#prof-range-from')?.value) || 1));
      const to = Math.max(from, Math.min(pageItems.length, Number(stageSlot.querySelector('#prof-range-to')?.value) || pageItems.length));
      profileSelected.clear();
      for (let i = from - 1; i < to; i++) profileSelected.add(i);
      renderStage(false);
    });

    stageSlot.querySelectorAll('[data-pf-toggle]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.pfToggle);
        if (profileSelected.has(idx)) profileSelected.delete(idx);
        else profileSelected.add(idx);
        renderStage(false);
      });
    });

    const enqueueProfileItem = async (it, idx) => {
      const directUrl = it.downloadUrl || (/\.(mp4|m4a|mp3|jpg|jpeg|png|webp|gif|webm|m3u8)(\?|$)/i.test(it.url || '') ? it.url : '');
      if (directUrl) {
        const isVid = it.mediaType === 'video' || it.type === 'video' || Boolean(it.hasVideo);
        const isAud = it.mediaType === 'audio' || it.type === 'audio';
        downloadManager.enqueue({
          ...r,
          title: it.title || `${r.author || 'creator'}_${(profilePage - 1) * 8 + idx + 1}`,
          sourceUrl: it.url || r.sourceUrl,
          thumbnail: it.thumbnail || ''
        }, {
          label: isVid ? 'Video' : (isAud ? 'Audio' : 'Image'),
          ext: it.ext || (isVid ? 'mp4' : (isAud ? 'm4a' : 'jpg')),
          quality: it.quality || 'Original',
          url: directUrl,
          headers: it.headers || r.headers || {},
          hasVideo: isVid,
          hasAudio: isVid || isAud
        });
        return true;
      }
      if (it.url && typeof getApi()?.extract === 'function') {
        const subRes = await getApi().extract(it.url, buildCtx(it.url));
        if (subRes?.ok && subRes.formats?.[0]) {
          downloadManager.enqueue(subRes, subRes.formats[0]);
          return true;
        }
      }
      return false;
    };

    stageSlot.querySelectorAll('[data-pf-dl]').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const idx = Number(btn.dataset.pfDl);
        const it = pageItems[idx];
        if (!it) return;
        btn.disabled = true;
        try {
          if (await enqueueProfileItem(it, idx)) toast(`Queued ${it.title || `item ${idx + 1}`}.`);
          else toast('Could not resolve media for this post.', 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });

    stageSlot.querySelector('#prof-dl-selected')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        const targets = profileSelected.size ? [...profileSelected].sort((a, b) => a - b) : pageItems.map((_, i) => i);
        let q = 0;
        for (const idx of targets) {
          if (pageItems[idx] && await enqueueProfileItem(pageItems[idx], idx)) q++;
        }
        toast(q ? `Queued ${q} item(s).` : 'No downloadable items selected.');
      } finally {
        btn.disabled = false;
      }
    });

    stageSlot.querySelector('#prof-prev')?.addEventListener('click', () => {
      if (profilePage <= 1) return;
      const prevIdx = Math.max(0, profilePage - 2);
      loadProfilePage(profilePage - 1, profileCursorStack[prevIdx] || '');
    });

    stageSlot.querySelector('#prof-next')?.addEventListener('click', () => {
      if (!hasMore) return;
      const nextCursor = r.nextCursor || profileCursorStack[profilePage] || '';
      loadProfilePage(profilePage + 1, nextCursor);
    });
  }

  function renderStage(loading = false, pendingUrl = '') {
    if (loading) {
      const det = getApi()?.detectPlatform?.(pendingUrl);
      const platName = (det && !det.adult) ? det.name : 'Media';
      stageSlot.innerHTML = `
        <div class="skeleton-card" aria-busy="true">
          <div class="skeleton-media"></div>
          <div class="skeleton-body">
            <div class="row-between">
              <span class="pill">Resolving ${escapeHtml(platName)}</span>
              <span class="tiny mono">On-device</span>
            </div>
            <div class="skeleton-line" style="inline-size:78%;"></div>
            <div class="skeleton-line" style="inline-size:48%;"></div>
            <span class="tiny mono" style="word-break:break-all;">${escapeHtml(pendingUrl)}</span>
          </div>
        </div>
      `;
      return;
    }

    if (!lastResult) {
      stageSlot.innerHTML = '';
      renderDiscoverSlot();
      return;
    }
    renderDiscoverSlot();

    if (!lastResult.ok) {
      const isRestricted = lastResult.code === 'ADULT_GATE_REQUIRED';
      const domain = getDomainFromUrl(lastResult.sourceUrl);
      const errHeading = isRestricted ? 'This domain is not supported' : (lastResult.error || 'Could not extract directly');
      stageSlot.innerHTML = `
        <div class="stage-card">
          <div class="stage-meta">
            <div class="row-between">
              <span class="pill pill--err">${escapeHtml(isRestricted ? 'Unsupported' : (lastResult.platform || 'Extraction Blocked'))}</span>
              <button type="button" class="btn btn--sm" id="stage-reset">Clear</button>
            </div>
            <h2 class="stage-title">${escapeHtml(errHeading)}</h2>
            <p class="tiny mono" style="word-break:break-all;">${escapeHtml(lastResult.sourceUrl || '')}</p>
            ${!isRestricted ? `
              <div class="cluster">
                <button type="button" class="btn btn--primary" id="stage-autograb">${iconSvg('sniffer', 16)} Auto-Grab in WebView</button>
                ${lastResult.needsCookies ? `<button type="button" class="btn" id="stage-cookie-login">Sign in with Cookie Profile</button>` : ''}
              </div>
            ` : ''}
          </div>
        </div>
      `;
      stageSlot.querySelector('#stage-reset')?.addEventListener('click', () => {
        lastResult = null;
        renderStage(false);
        renderDiscoverSlot();
        renderRecentSlot();
      });
      stageSlot.querySelector('#stage-autograb')?.addEventListener('click', () => launchAutoGrab(lastResult.sourceUrl));
      stageSlot.querySelector('#stage-cookie-login')?.addEventListener('click', async () => {
        const res = await openCookieLogin(domain || lastResult.sourceUrl);
        if (res?.ok) {
          toast('Cookies saved. Re-extracting...');
          runExtract(lastResult.sourceUrl);
        } else {
          toast('Open Cookie Profile login inside Android/iOS APK, or import cookies.txt in Settings.', 'error');
        }
      });
      return;
    }

    const r = lastResult;

    if (r.contentType === 'profile_feed' || r.contentType === 'profile') {
      renderProfileFeed(r);
      return;
    }

    const imgs = (r.items || []).filter((i) => i.type === 'image' && i.url);
    const activePreviewUrl = imgs[activeSlide]?.url || r.thumbnail || '';
    const hasVideoPreview = r.formats?.[0]?.hasVideo && r.formats?.[0]?.url && !imgs.length;
    const fmts = r.formats || [];
    const bestVidIdx = Math.max(0, fmts.findIndex((f) => f.hasVideo && (f.hasAudio || f.needsMux)) !== -1
      ? fmts.findIndex((f) => f.hasVideo && (f.hasAudio || f.needsMux))
      : fmts.findIndex((f) => f.hasVideo));
    const audioIdx = fmts.findIndex((f) => !f.hasVideo && f.hasAudio);

    stageSlot.innerHTML = `
      <div class="stack-md">
        <div class="stage-card">
          <div class="stage-preview" id="vx-stage-preview">
            ${activePreviewUrl
              ? `<img id="vx-stage-hero-img" src="${escapeHtml(activePreviewUrl)}" alt="${escapeHtml(r.title)}" referrerpolicy="no-referrer" decoding="async">`
              : hasVideoPreview
                ? `<video playsinline muted preload="metadata" src="${escapeHtml(fmts[0].url)}"></video>`
                : `<div class="tiny">No visual preview</div>`
            }
            <div class="stage-badge-row">
              <span class="stage-badge">${escapeHtml(r.platform)}</span>
              ${imgs.length > 1 ? `<span class="stage-badge mono">${activeSlide + 1} / ${imgs.length}</span>` : (hasVideoPreview && r.duration ? `<span class="stage-badge mono">${Math.round(r.duration)}s</span>` : '')}
            </div>
          </div>

          <div class="stage-meta">
            ${inlineEditingTitle ? `
              <div class="inline-rename-row">
                <input class="field-input" id="inline-title-inp" type="text" value="${escapeHtml(r.title)}" aria-label="Edit filename title">
                <button type="button" class="btn btn--sm btn--primary" id="inline-title-save">Save</button>
                <button type="button" class="btn btn--sm" id="inline-title-cancel">Cancel</button>
              </div>
            ` : `
              <div class="row-between" style="align-items:flex-start;">
                <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                  <h2 class="stage-title" id="stage-title-text">${escapeHtml(r.title)}</h2>
                  <span class="tiny">${escapeHtml(r.authorHandle || r.author || r.engine)}</span>
                </div>
                <div class="cluster" style="flex-shrink:0;">
                  <button type="button" class="btn btn--square" id="btn-rename-stage" aria-label="Rename title">${iconSvg('edit', 16)}</button>
                  <button type="button" class="btn btn--square" id="btn-copy-caption" aria-label="Copy caption">${iconSvg('copy', 16)}</button>
                  <button type="button" class="btn btn--square" id="btn-stage-lens" aria-label="Origin Lens">${iconSvg('lens', 16)}</button>
                </div>
              </div>
            `}

            ${imgs.length > 1 ? `
              <div class="carousel-strip">
                ${imgs.map((it, idx) => `
                  <button type="button" class="carousel-thumb" data-slide="${idx}" aria-pressed="${idx === activeSlide}" aria-label="Preview image ${idx + 1}">
                    <img data-carousel-img="${idx}" src="${escapeHtml(it.thumbnail || it.url)}" alt="${escapeHtml(it.title || '')}" loading="lazy" referrerpolicy="no-referrer" decoding="async">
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

        <div class="quick-format-grid">
          ${fmts[bestVidIdx] ? `
            <div class="split-btn-group">
              <button type="button" class="btn btn--primary split-btn-main" id="btn-quick-best">
                <span>${r.isPlaylist ? 'Download Playlist' : (fmts[bestVidIdx].hasVideo ? 'Best Video' : 'Best Quality')}</span>
                <span class="tiny" style="color:inherit;opacity:0.85;">${escapeHtml(fmts[bestVidIdx].quality || (fmts[bestVidIdx].ext || '').toUpperCase())}</span>
              </button>
              <button type="button" class="btn btn--primary split-btn-chev" id="btn-quick-config" aria-label="Configure download options">&#9662;</button>
            </div>
          ` : ''}
          ${audioIdx >= 0 ? `
            <button type="button" class="btn" id="btn-quick-audio">
              <span>Audio Only</span>
              <span class="tiny">${escapeHtml((fmts[audioIdx].ext || 'M4A').toUpperCase())}</span>
            </button>
          ` : `
            <button type="button" class="btn" id="btn-toggle-custom">
              <span>Custom Formats</span>
              <span class="tiny mono">${fmts.length}</span>
            </button>
          `}
          ${imgs.length > 1 ? `
            <button type="button" class="btn btn--primary" id="btn-save-all">Save All (${imgs.length})</button>
            <button type="button" class="btn" id="btn-build-pdf">Build PDF</button>
          ` : ''}
        </div>

        <div class="hairline-list">
          ${(audioIdx >= 0 || fmts.length > 2) ? `
            <button type="button" class="hairline-row" id="btn-toggle-custom-row">
              <strong>Custom Formats (${fmts.length})</strong>
              <span class="tiny">${customFormatsExpanded ? 'Hide' : 'Show all'}</span>
            </button>
          ` : ''}
          ${(customFormatsExpanded || fmts.length <= 2) ? fmts.map((f, idx) => `
            <div class="hairline-row">
              <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                <div class="cluster">
                  <strong>${escapeHtml(f.label)}</strong>
                  ${f.needsMux ? '<span class="pill">HD+Audio Mux</span>' : ''}
                </div>
                <span class="tiny mono">${escapeHtml((f.ext || '').toUpperCase())}${f.quality ? ` · ${escapeHtml(f.quality)}` : ''}${f.filesize ? ` · ${formatBytes(f.filesize)}` : ''}</span>
              </div>
              <button type="button" class="btn btn--sm" data-dl="${idx}">Save</button>
            </div>
          `).join('') : ''}

          <div class="hairline-row hairline-row--wrap">
            <span class="tiny">${escapeHtml(r.platform)} · Ready</span>
            <div class="cluster">
              <button type="button" class="btn btn--sm" id="btn-stage-clear">Clear</button>
            </div>
          </div>
        </div>
        ${renderSavedConfirmationHtml(lastSavedTask)}
      </div>
    `;

    wireSavedConfirmation();

    const imgReferer = r.headers?.Referer || r.headers?.referer || r.sourceUrl || '';
    const previewBox = stageSlot.querySelector('#vx-stage-preview');
    const heroImg = stageSlot.querySelector('#vx-stage-hero-img');
    if (heroImg && activePreviewUrl) {
      attachImageFallback(heroImg, activePreviewUrl, imgReferer, {
        onLoad: (el) => {
          if (previewBox && el.naturalWidth && el.naturalHeight) {
            const ratio = Math.max(0.75, Math.min(1.85, el.naturalWidth / el.naturalHeight));
            previewBox.style.setProperty('--stage-ar', ratio.toFixed(3));
          }
        },
        onRetry: () => {
          toast('Refreshing preview link...');
          runExtract(r.sourceUrl);
        }
      });
    }

    stageSlot.querySelectorAll('[data-carousel-img]').forEach((imgEl) => {
      const idx = Number(imgEl.dataset.carouselImg);
      const it = imgs[idx];
      if (it) attachImageFallback(imgEl, it.thumbnail || it.url, imgReferer, { compactLabel: true });
    });

    stageSlot.querySelectorAll('[data-slide]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSlide = Number(btn.dataset.slide);
        renderStage(false);
      });
    });

    stageSlot.querySelector('#btn-rename-stage')?.addEventListener('click', () => {
      inlineEditingTitle = true;
      renderStage(false);
      const inp = stageSlot.querySelector('#inline-title-inp');
      if (inp) { inp.focus(); inp.select(); }
    });
    stageSlot.querySelector('#inline-title-save')?.addEventListener('click', () => {
      const val = stageSlot.querySelector('#inline-title-inp')?.value?.trim();
      if (val) lastResult.title = val;
      inlineEditingTitle = false;
      renderStage(false);
    });
    stageSlot.querySelector('#inline-title-cancel')?.addEventListener('click', () => {
      inlineEditingTitle = false;
      renderStage(false);
    });

    stageSlot.querySelector('#btn-copy-caption')?.addEventListener('click', async () => {
      const ok = await writeClipboardText(r.caption || r.title);
      toast(ok ? 'Caption copied.' : 'Clipboard copy unavailable.', ok ? 'info' : 'error');
    });

    stageSlot.querySelector('#btn-stage-lens')?.addEventListener('click', () => {
      hooks.onOpenTool?.('origin-lens', activePreviewUrl || r.sourceUrl);
    });

    stageSlot.querySelector('#btn-quick-best')?.addEventListener('click', () => {
      const fmt = fmts[bestVidIdx];
      if (!fmt) return;
      if (shouldAutoConfigure(r, fmt)) {
        openConfigureSheet(r, fmt);
        return;
      }
      startCheckedDownload(r, fmt);
    });

    stageSlot.querySelector('#btn-quick-config')?.addEventListener('click', () => {
      const fmt = fmts[bestVidIdx] || fmts[0];
      if (fmt) openConfigureSheet(r, fmt);
    });

    stageSlot.querySelector('#btn-quick-audio')?.addEventListener('click', () => {
      const fmt = fmts[audioIdx];
      if (fmt) startCheckedDownload(r, fmt);
    });

    const toggleCustom = () => {
      customFormatsExpanded = !customFormatsExpanded;
      renderStage(false);
    };
    stageSlot.querySelector('#btn-toggle-custom')?.addEventListener('click', toggleCustom);
    stageSlot.querySelector('#btn-toggle-custom-row')?.addEventListener('click', toggleCustom);

    stageSlot.querySelector('#btn-save-all')?.addEventListener('click', () => {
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

    stageSlot.querySelector('#btn-build-pdf')?.addEventListener('click', async (ev) => {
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

    stageSlot.querySelectorAll('[data-dl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.savedUri) {
          openSavedFile(btn.dataset.savedUri, btn.dataset.savedMime || '*/*');
          return;
        }
        const fmt = fmts[Number(btn.dataset.dl)];
        if (fmt) {
          startCheckedDownload(r, fmt);
        }
      });
    });

    stageSlot.querySelector('#btn-stage-clear')?.addEventListener('click', () => {
      lastResult = null;
      lastSavedTask = null;
      renderStage(false);
      renderDiscoverSlot();
      renderRecentSlot();
    });

    syncFormatButtonStates();
  }

  thumbInput?.addEventListener('input', syncClearBtn);
  thumbClear?.addEventListener('click', () => {
    setUrl('');
    thumbInput?.focus();
  });

  thumbForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    runExtract();
  });

  batchBtn?.addEventListener('click', openBatchSheet);

  thumbPaste?.addEventListener('click', async () => {
    const rawClip = (await readClipboardText()).trim();
    const clip = extractFirstUrlFromText(rawClip) || (/^tiktok\.com|^[a-z0-9.-]+\.[a-z]{2,}/i.test(rawClip) ? rawClip : '');
    if (!clip) return toast('No URL found in clipboard.', 'error');
    setUrl(clip);
    clipboardCandidate = '';
    renderClipSlot();
    runExtract(clip);
  });

  downloadManager.subscribe(() => {
    syncFormatButtonStates();
  });

  syncClearBtn();
  renderClipSlot();
  renderStage(false);
  renderDiscoverSlot();
  renderRecentSlot();
  peekClipboard();

  return {
    setUrl,
    extractUrl: runExtract,
    peekClipboard,
    openBatch: openBatchSheet,
    notifyDownloadComplete: (task) => {
      if (lastResult?.ok && (!task.sourceUrl || task.sourceUrl === lastResult.sourceUrl)) {
        lastSavedTask = task;
        renderStage(false);
      } else {
        syncFormatButtonStates();
      }
    }
  };
}
