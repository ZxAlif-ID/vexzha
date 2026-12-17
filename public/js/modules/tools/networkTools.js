import { escapeHtml, formatBytes } from '../../utils/filename.js';
import { APP_VERSION, getCookiesForUrl, getCookiesMap, getSettings } from '../../utils/storage.js';
import {
  attachImageFallback,
  dumpDeviceDiagnostics,
  fetchMediaBytes,
  getEngineStatus,
  getScraperTransport,
  getVexzhaEngine,
  getVexzhaNative,
  isCapacitorNative,
  openExternalUrl,
  openSniffer,
  saveBytesToDevice,
  writeClipboardText
} from '../../bridge/nativeBridge.js';
import { downloadManager } from '../downloadManager.js';
import { readWebFileBytesCapped, renderFileDropHtml, renderSavedBanner, wireFileDrop, wirePasteButton } from './fileDrop.js';
import { iconSvg } from '../../utils/icons.js';

function getScrapersApi() {
  return globalThis.VexzhaScrapers;
}

const AD_BLOCK_HOSTS = [
  'doubleclick.net', 'googlesyndication.com', 'googletagmanager.com', 'adservice.google.com',
  'facebook.net', 'analytics.tiktok.com', 'scorecardresearch.com', 'popads.net', 'exoclick.com'
];

export function isTrackerBlocked(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return AD_BLOCK_HOSTS.some((bad) => h === bad || h.endsWith('.' + bad));
  } catch {
    return false;
  }
}

export function parseM3u8Manifest(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  if (isMaster) {
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1] && !lines[i + 1].startsWith('#')) {
        const resM = /RESOLUTION=(\d+x\d+)/i.exec(lines[i]);
        const bwM = /BANDWIDTH=(\d+)/i.exec(lines[i]);
        variants.push({
          resolution: resM?.[1] || 'Auto',
          bandwidth: Number(bwM?.[1]) || 0,
          url: new URL(lines[i + 1], baseUrl).toString()
        });
      }
    }
    return { kind: 'master', variants, segments: [] };
  }
  const segments = lines
    .filter((l) => !l.startsWith('#'))
    .map((l) => new URL(l, baseUrl).toString());
  return { kind: 'media', variants: [], segments };
}

function isDirectVisualSearchUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.search && u.search.length > 1) return true;
    const p = u.pathname.replace(/\/+$/, '');
    return p.includes('/search/url/');
  } catch {
    return false;
  }
}

function compactNum(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

async function fetchTextSafe(url) {
  const native = getVexzhaNative();
  if (native?.httpRequest) {
    try {
      const r = await native.httpRequest({ url, method: 'GET', headers: {}, followRedirects: true });
      if (r && r.status >= 200 && r.status < 300 && typeof r.body === 'string') return r.body;
    } catch {}
  }
  const transport = getScraperTransport();
  if (transport) {
    const r = await transport(url, { method: 'GET' });
    if (r?.ok && r.body) return r.body;
  }
  const api = getScrapersApi();
  if (api?.fetchText) {
    try {
      const r = await api.fetchText(url);
      if (r?.ok && r.body) return r.body;
    } catch {}
  }
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.text();
}

async function downscaleImageForUpload(file, rawBytes, maxDim = 1280, quality = 0.86) {
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined' || !(file instanceof Blob)) {
      return { bytes: rawBytes, filename: file.name || 'frame.jpg', mime: file.type || file.mime || 'image/jpeg', width: 0, height: 0 };
    }
    const bmp = await createImageBitmap(file);
    const w = bmp.width || 0;
    const h = bmp.height || 0;
    if (w <= maxDim && h <= maxDim && rawBytes.length <= 900 * 1024) {
      bmp.close();
      return { bytes: rawBytes, filename: file.name, mime: file.type || 'image/jpeg', width: w, height: h };
    }
    const scale = Math.min(1, maxDim / Math.max(w || 1, h || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) {
      return { bytes: rawBytes, filename: file.name, mime: file.type || 'image/jpeg', width: w, height: h };
    }
    const outBytes = new Uint8Array(await blob.arrayBuffer());
    const stem = (file.name || 'frame').replace(/\.[^.]+$/, '');
    return { bytes: outBytes, filename: `${stem}_lens.jpg`, mime: 'image/jpeg', width: w, height: h };
  } catch {
    return { bytes: rawBytes, filename: file.name || 'frame.jpg', mime: file.type || 'image/jpeg', width: 0, height: 0 };
  }
}

export function renderNetworkTool(toolId, container, toast, options = {}) {
  const settings = getSettings();
  const allowAdult = false;
  const transport = getScraperTransport();
  const prefill = typeof options.prefill === 'string'
    ? options.prefill
    : (options.prefill?.imageUrl || options.prefill?.url || '');

  if (toolId === 'origin-lens' || toolId === 'anime-search') {
    container.innerHTML = `
      <div class="stack-md">
        ${renderFileDropHtml({
          id: 't-ol-file',
          label: 'Pick local photo / frame (MD5 + EXIF/C2PA + Auto-Upload)',
          accept: 'image/*',
          previewImage: true,
          hint: 'Select photo or screenshot'
        })}
        <div>
          <label class="field-label" for="t-ol-url">Or paste media URL for multi-engine lookup</label>
          <div class="input-with-btn">
            <input class="field-input mono" id="t-ol-url" type="url" placeholder="https://..." value="${escapeHtml(prefill)}">
            <button type="button" class="btn btn--sm" id="t-ol-paste">Paste</button>
          </div>
        </div>
        <div class="btn-pair-grid">
          <button type="button" class="btn btn--primary" id="t-ol-run">${iconSvg('lens', 16)} Trace Source</button>
          <button type="button" class="btn" id="t-ol-engines">${iconSvg('globe', 16)} Visual Engines</button>
        </div>
        <div id="t-ol-out" class="stack-sm"></div>
      </div>
    `;

    const out = container.querySelector('#t-ol-out');
    const fileDrop = wireFileDrop(container, 't-ol-file');
    const urlInput = container.querySelector('#t-ol-url');
    wirePasteButton(container.querySelector('#t-ol-paste'), urlInput, toast);
    const runBtn = container.querySelector('#t-ol-run');
    const engBtn = container.querySelector('#t-ol-engines');
    const api = getScrapersApi();
    let cachedUpload = { key: '', url: '', host: '', expires: '' };

    function setButtonsBusy(busy) {
      runBtn.disabled = busy;
      engBtn.disabled = busy;
    }

    async function readSelectedFileBytes(f) {
      if (!f) return new Uint8Array(0);
      if (f.uri && !(f instanceof Blob)) {
        const resp = await fetch(globalThis.Capacitor?.convertFileSrc?.(f.uri) || f.uri);
        return new Uint8Array(await resp.arrayBuffer());
      }
      return (await readWebFileBytesCapped(f)) || new Uint8Array(0);
    }

    async function resolveImageTarget(file, rawBytes, rawUrl) {
      if (rawUrl) {
        return { effectiveUrl: rawUrl, ephemeralUrl: '', ephemeralHost: '', uploadError: '' };
      }
      if (!file || !rawBytes?.length) {
        return { effectiveUrl: '', ephemeralUrl: '', ephemeralHost: '', uploadError: '' };
      }
      const key = `${file.name}:${file.size}:${file.lastModified || ''}`;
      if (cachedUpload.key === key && cachedUpload.url) {
        return { effectiveUrl: cachedUpload.url, ephemeralUrl: cachedUpload.url, ephemeralHost: cachedUpload.host, uploadError: '' };
      }
      if (typeof api?.uploadEphemeralImage === 'function') {
        const prepared = await downscaleImageForUpload(file, rawBytes, 1280, 0.86);
        try {
          const up = await api.uploadEphemeralImage(prepared.bytes, prepared.filename, prepared.mime, { transport });
          const upUrl = typeof up === 'string' ? up : (up?.url || up?.ephemeralUrl || '');
          if (upUrl) {
            cachedUpload = { key, url: upUrl, host: up?.host || '', expires: up?.expires || '1h' };
            return { effectiveUrl: upUrl, ephemeralUrl: upUrl, ephemeralHost: up?.host || '', uploadError: '' };
          }
          return { effectiveUrl: '', ephemeralUrl: '', ephemeralHost: '', uploadError: up?.error || 'Ephemeral upload failed' };
        } catch (err) {
          return { effectiveUrl: '', ephemeralUrl: '', ephemeralHost: '', uploadError: err?.message || 'Ephemeral upload failed' };
        }
      }
      return { effectiveUrl: '', ephemeralUrl: '', ephemeralHost: '', uploadError: '' };
    }

    function wireOutputEvents(scope) {
      scope.querySelectorAll('[data-extract]').forEach((btn) => {
        btn.addEventListener('click', () => options.onExtractUrl?.(btn.dataset.extract));
      });
      scope.querySelector('#t-ol-copy-eph')?.addEventListener('click', async (ev) => {
        const u = ev.currentTarget.dataset.url || '';
        const ok = await writeClipboardText(u);
        toast(ok ? 'Ephemeral URL copied.' : 'Clipboard copy unavailable.', ok ? 'info' : 'error');
      });
      scope.querySelector('#t-ol-retry-up')?.addEventListener('click', () => {
        cachedUpload = { key: '', url: '', host: '', expires: '' };
        runLens();
      });
      scope.querySelectorAll('[data-lens-ext]').forEach((a) => {
        if (isCapacitorNative()) {
          a.addEventListener('click', (ev) => {
            ev.preventDefault();
            openExternalUrl(a.href);
          });
        }
      });
      scope.querySelectorAll('[data-lens-thumb]').forEach((imgEl) => {
        attachImageFallback(imgEl, imgEl.getAttribute('src') || '', '', { compactLabel: true });
      });
    }

    function renderEphemeralBadge(ephemeralUrl, ephemeralHost) {
      if (!ephemeralUrl) return '';
      return `
        <div class="ephemeral-badge">
          <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
            <span class="tiny">Uploaded Host${ephemeralHost ? ` (${escapeHtml(ephemeralHost)})` : ''}</span>
            <span class="mono ephemeral-url">${escapeHtml(ephemeralUrl)}</span>
          </div>
          <button type="button" class="btn btn--sm" id="t-ol-copy-eph" data-url="${escapeHtml(ephemeralUrl)}">Copy</button>
        </div>
      `;
    }

    function renderEngineLinks(links, uploadError = '') {
      const direct = (links || []).filter((e) => e?.url && isDirectVisualSearchUrl(e.url));
      if (!direct.length) {
        return `
          <div class="hairline-list">
            <div class="hairline-row hairline-row--wrap">
              <span class="tiny">${escapeHtml(uploadError || 'Paste an image URL or upload online to launch 7 direct visual search engines.')}</span>
              ${uploadError ? '<button type="button" class="btn btn--sm btn--primary" id="t-ol-retry-up">Retry Upload</button>' : ''}
            </div>
          </div>
        `;
      }
      return `
        <div class="stack-xs">
          <span class="group-label">Direct Visual Search Engines</span>
          <div class="cluster">
            ${direct.map((e) => `<a class="btn btn--sm" data-lens-ext="1" href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.name)}</a>`).join('')}
          </div>
        </div>
      `;
    }

    async function runLens() {
      const f = fileDrop.getFiles()[0];
      const rawUrl = urlInput.value.trim();
      if (!f && !rawUrl) return toast('Select an image file or paste an image URL.', 'error');
      setButtonsBusy(true);
      try {
        const rawBytes = await readSelectedFileBytes(f);
        const md5 = rawBytes.length ? api.computeMd5Hex(rawBytes) : '';
        const forensics = api.inspectExifC2pa(rawBytes, f?.name || '');
        const hints = forensics?.hints || [];

        out.innerHTML = `
          <div class="hairline-list">
            ${md5 ? `<div class="hairline-row"><span>MD5</span><span class="mono tiny">${escapeHtml(md5)}</span></div>` : ''}
            <div class="hairline-row"><span>Metadata</span><span class="pill ${forensics?.hasExif ? '' : 'pill--ok'}">${escapeHtml(forensics?.cleanState || 'Scanned')}</span></div>
            ${hints.map((h) => `
              <div class="hairline-row">
                <span class="tiny">${escapeHtml(h.source || 'Hint')}</span>
                ${h.url ? `<button type="button" class="btn btn--sm" data-extract="${escapeHtml(h.url)}">Extract</button>` : `<span class="tiny">${escapeHtml(h.note || '')}</span>`}
              </div>
            `).join('')}
          </div>
          <div id="t-ol-engines-slot">
            <div class="scanner-bar" aria-hidden="true"></div>
            <div class="pill">Uploading frame &amp; generating direct search links...</div>
          </div>
          <div id="t-ol-matches-slot" class="hairline-list">
            <div class="hairline-row tiny">Querying Booru MD5 / IQDB / trace.moe...</div>
          </div>
        `;
        wireOutputEvents(out);

        const resolved = await resolveImageTarget(f, rawBytes, rawUrl);
        const effectiveUrl = resolved.effectiveUrl || rawUrl;
        const engSlot = out.querySelector('#t-ol-engines-slot');
        const directLinks = effectiveUrl ? api.buildVisualEngineLinks(effectiveUrl) : [];
        if (engSlot) {
          engSlot.innerHTML = `
            <div class="stack-sm">
              ${renderEphemeralBadge(resolved.ephemeralUrl, resolved.ephemeralHost)}
              ${renderEngineLinks(directLinks, resolved.uploadError)}
            </div>
          `;
          wireOutputEvents(engSlot);
        }

        const matchesSlot = out.querySelector('#t-ol-matches-slot');
        const res = await api.inspectMediaOrigin({
          bytes: rawBytes,
          filename: f?.name || '',
          imageUrl: effectiveUrl,
          imageBlob: f instanceof Blob ? f : null,
          mimeType: f?.type || f?.mime || 'image/jpeg',
          autoUpload: false,
          transport
        });

        if (matchesSlot) {
          matchesSlot.innerHTML = (res?.matches || []).map((m) => {
            const thumb = m.previewUrl || m.thumbnail || '';
            const metaParts = [m.engine, `${m.confidence || 0}%`];
            if (m.episode) metaParts.push(`Ep ${m.episode}`);
            if (m.atSec) metaParts.push(`${m.atSec}s`);
            if (m.resolution && m.resolution !== 'x') metaParts.push(m.resolution);
            const targetExtract = m.sourceUrl || m.postUrl || '';
            return `
              <div class="hairline-row hairline-row--wrap">
                <div class="cluster" style="flex-wrap:nowrap;min-inline-size:0;flex:1 1 200px;">
                  ${thumb ? `<div class="lens-match-thumb"><img data-lens-thumb="1" src="${escapeHtml(thumb)}" alt="${escapeHtml(m.title || 'Match')}" loading="lazy" referrerpolicy="no-referrer" decoding="async"></div>` : ''}
                  <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                    <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(m.title || 'Visual Match')}</strong>
                    <span class="tiny mono">${escapeHtml(metaParts.join(' · '))}</span>
                  </div>
                </div>
                <div class="cluster">
                  ${targetExtract ? `<button type="button" class="btn btn--sm btn--primary" data-extract="${escapeHtml(targetExtract)}">Extract</button>` : ''}
                  ${m.postUrl ? `<a class="btn btn--sm" data-lens-ext="1" href="${escapeHtml(m.postUrl)}" target="_blank" rel="noopener noreferrer">Open</a>` : ''}
                </div>
              </div>
            `;
          }).join('') || '<div class="hairline-row tiny">No direct Booru/IQDB/trace.moe match — use the direct Visual Engines above.</div>';
          wireOutputEvents(matchesSlot);
        }
      } catch (err) {
        out.innerHTML = `<div class="hairline-list"><div class="hairline-row tiny">${escapeHtml(err?.message || 'Origin scan failed.')}</div></div>`;
        toast(err?.message || 'Origin scan failed.', 'error');
      } finally {
        setButtonsBusy(false);
      }
    }

    runBtn.addEventListener('click', runLens);
    engBtn.addEventListener('click', async () => {
      const f = fileDrop.getFiles()[0];
      const rawUrl = urlInput.value.trim();
      if (!f && !rawUrl) return toast('Select an image file or paste an image URL.', 'error');
      setButtonsBusy(true);
      out.innerHTML = '<div class="scanner-bar" aria-hidden="true"></div><div class="pill">Preparing direct search URLs...</div>';
      try {
        const rawBytes = await readSelectedFileBytes(f);
        const resolved = await resolveImageTarget(f, rawBytes, rawUrl);
        const effectiveUrl = resolved.effectiveUrl || rawUrl;
        const links = effectiveUrl ? api.buildVisualEngineLinks(effectiveUrl) : [];
        out.innerHTML = `
          ${renderEphemeralBadge(resolved.ephemeralUrl, resolved.ephemeralHost)}
          ${renderEngineLinks(links, resolved.uploadError)}
        `;
        wireOutputEvents(out);
      } catch (err) {
        toast(err?.message || 'Could not build visual engine links.', 'error');
      } finally {
        setButtonsBusy(false);
      }
    });
    if (prefill) runLens();
    return;
  }

  if (toolId === 'link-resolver') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-lr-url">Shortlink or tracking URL</label>
          <div class="input-with-btn">
            <input class="field-input mono" id="t-lr-url" type="url" placeholder="https://sfl.gl/... or https://pin.it/..." value="${escapeHtml(prefill)}">
            <button type="button" class="btn btn--sm" id="t-lr-paste">Paste</button>
          </div>
        </div>
        <button type="button" class="btn btn--primary" id="t-lr-run">Unwrap &amp; Strip Trackers</button>
        <div class="hairline-list" id="t-lr-out"><div class="hairline-row tiny">Waiting for URL</div></div>
      </div>
    `;
    const urlInp = container.querySelector('#t-lr-url');
    wirePasteButton(container.querySelector('#t-lr-paste'), urlInp, toast);
    container.querySelector('#t-lr-run').addEventListener('click', async () => {
      const raw = urlInp.value.trim();
      if (!raw) return toast('Enter a URL first.', 'error');
      const out = container.querySelector('#t-lr-out');
      out.innerHTML = '<div class="hairline-row tiny">Following hops &amp; decoding gateway...</div>';
      try {
        const res = await getScrapersApi().resolveLink(raw, { transport });
        const finalUrl = res?.finalUrl || '';
        const hops = res?.hops || [];
        out.innerHTML = `
          <div class="hairline-row hairline-row--wrap">
            <strong style="word-break:break-all;min-inline-size:0;flex:1 1 auto;" class="mono">${escapeHtml(finalUrl || res?.error || 'Could not resolve')}</strong>
            ${finalUrl ? `
              <div class="cluster">
                <button type="button" class="btn btn--sm" id="t-lr-copy">Copy</button>
                <button type="button" class="btn btn--sm btn--primary" id="t-lr-ext">Extract</button>
              </div>
            ` : ''}
          </div>
          <div class="hairline-row tiny">${hops.length} hop(s) · Trackers ${res?.strippedTrackers ? 'stripped' : 'clean'}</div>
          ${hops.map((h, i) => `<div class="hairline-row tiny mono">${i + 1}. [${escapeHtml(h.step)}] ${escapeHtml(h.url)}</div>`).join('')}
        `;
        out.querySelector('#t-lr-copy')?.addEventListener('click', async () => {
          const ok = await writeClipboardText(finalUrl);
          toast(ok ? 'URL copied.' : 'Clipboard unavailable.', ok ? 'info' : 'error');
        });
        out.querySelector('#t-lr-ext')?.addEventListener('click', () => options.onExtractUrl?.(finalUrl));
      } catch (err) {
        out.innerHTML = `<div class="hairline-row tiny">${escapeHtml(err?.message || 'Link resolution failed')}</div>`;
      }
    });
    return;
  }

  if (toolId === 'username-checker') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-un-inp">Handle or brand keyword</label>
          <input class="field-input mono" id="t-un-inp" placeholder="e.g. vexzha">
        </div>
        <button type="button" class="btn btn--primary" id="t-un-run">Scan 25 Sites + 9 Domains</button>
        <div id="t-un-summary" class="chip-strip" hidden></div>
        <div id="t-un-list" class="hairline-list"></div>
      </div>
    `;
    let lastScan = null;
    let statusFilter = 'all';

    function paintUsernameResults() {
      if (!lastScan) return;
      const summary = container.querySelector('#t-un-summary');
      const list = container.querySelector('#t-un-list');
      const allRows = [
        ...(lastScan.domains || []).map((d) => ({ kind: 'domain', label: d.domain, url: '', status: d.status })),
        ...(lastScan.platforms || []).map((p) => ({ kind: 'site', label: p.name, url: p.profileUrl, status: p.status }))
      ];
      const availCount = allRows.filter((r) => r.status === 'available').length;
      const takenCount = allRows.filter((r) => r.status === 'taken' || r.status === 'registered').length;

      summary.hidden = false;
      summary.innerHTML = `
        <button type="button" class="chip" data-uf="all" aria-pressed="${statusFilter === 'all'}">All (${allRows.length})</button>
        <button type="button" class="chip" data-uf="available" aria-pressed="${statusFilter === 'available'}">Available (${availCount})</button>
        <button type="button" class="chip" data-uf="taken" aria-pressed="${statusFilter === 'taken'}">Taken (${takenCount})</button>
      `;
      summary.querySelectorAll('[data-uf]').forEach((b) => {
        b.addEventListener('click', () => { statusFilter = b.dataset.uf; paintUsernameResults(); });
      });

      const filtered = allRows.filter((r) => {
        if (statusFilter === 'available') return r.status === 'available';
        if (statusFilter === 'taken') return r.status === 'taken' || r.status === 'registered';
        return true;
      });
      list.innerHTML = filtered.map((r) => `
        <div class="hairline-row">
          ${r.url
            ? `<a href="${escapeHtml(r.url)}" data-un-ext="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.label)}</a>`
            : `<span class="mono">${escapeHtml(r.label)}</span>`
          }
          <span class="pill ${r.status === 'available' ? 'pill--ok' : ''}">${escapeHtml(r.status)}</span>
        </div>
      `).join('') || '<div class="hairline-row tiny">No matching items.</div>';

      list.querySelectorAll('[data-un-ext]').forEach((a) => {
        if (isCapacitorNative()) {
          a.addEventListener('click', (ev) => { ev.preventDefault(); openExternalUrl(a.href); });
        }
      });
    }

    container.querySelector('#t-un-run').addEventListener('click', async () => {
      const handle = container.querySelector('#t-un-inp').value.trim().replace(/^@/, '');
      if (!handle) return toast('Enter a username first.', 'error');
      const list = container.querySelector('#t-un-list');
      container.querySelector('#t-un-summary').hidden = true;
      list.innerHTML = '<div class="hairline-row tiny">Probing 25 platforms &amp; 9 Cloudflare DoH TLDs...</div>';
      try {
        lastScan = await getScrapersApi().checkUsernameAcrossPlatforms(handle, { transport });
        paintUsernameResults();
      } catch (err) {
        list.innerHTML = `<div class="hairline-row tiny">${escapeHtml(err?.message || 'Probe failed')}</div>`;
      }
    });
    return;
  }

  if (toolId === 'tiktok-finder') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-tt-user">TikTok @username or profile URL</label>
          <div class="input-with-btn">
            <input class="field-input mono" id="t-tt-user" placeholder="e.g. username or https://www.tiktok.com/@..." value="${escapeHtml(prefill)}">
            <button type="button" class="btn btn--sm" id="t-tt-paste">Paste</button>
          </div>
        </div>
        <button type="button" class="btn btn--primary" id="t-tt-run">Lookup Profile</button>
        <div id="t-tt-out" class="stack-sm"></div>
      </div>
    `;
    const userInp = container.querySelector('#t-tt-user');
    wirePasteButton(container.querySelector('#t-tt-paste'), userInp, toast, { extractUrl: false });

    async function runTikTokLookup() {
      const raw = userInp.value.trim();
      if (!raw) return toast('Enter a TikTok username or profile URL.', 'error');
      const out = container.querySelector('#t-tt-out');
      out.innerHTML = '<div class="scanner-bar" aria-hidden="true"></div><div class="pill">Resolving TikTok profile...</div>';
      try {
        const res = await getScrapersApi().lookupTikTokProfile(raw, { cookies: getCookiesForUrl('https://www.tiktok.com/'), transport });
        if (!res?.ok) {
          out.innerHTML = `
            <div class="hairline-list">
              <div class="hairline-row hairline-row--wrap">
                <span class="tiny">${escapeHtml(res?.error || 'Lookup failed')}</span>
                <button type="button" class="btn btn--sm" id="t-tt-sniff">Open in Home / Sniffer</button>
              </div>
            </div>
          `;
          out.querySelector('#t-tt-sniff')?.addEventListener('click', () => options.onExtractUrl?.(res?.sourceUrl || `https://www.tiktok.com/@${raw.replace(/^@/, '')}`));
          return;
        }
        const p = res.profile || {};
        const st = res.stats || {};
        const avatarUrl = p.avatarUrl || res.thumbnail || '';
        const profileUrl = p.profileUrl || res.sourceUrl || '';
        const created = p.createdAt ? String(p.createdAt).slice(0, 10) : '';

        out.innerHTML = `
          <div class="stage-card">
            <div class="stage-meta">
              <div class="cluster" style="flex-wrap:nowrap;">
                ${avatarUrl ? `<div class="profile-avatar-box"><img id="t-tt-avatar" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(p.displayName || 'Avatar')}" referrerpolicy="no-referrer" decoding="async"></div>` : ''}
                <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                  <strong style="font-size:1.05rem;">${escapeHtml(p.displayName || res.author)}</strong>
                  <span class="tiny mono">${escapeHtml(res.authorHandle || `@${p.username || ''}`)}${p.verified ? ' · Verified' : ''}${p.isPrivate ? ' · Private' : ''}</span>
                </div>
              </div>

              <div class="profile-stats-grid">
                <div class="profile-stat-cell"><strong class="mono">${compactNum(st.followers)}</strong><span class="tiny">Followers</span></div>
                <div class="profile-stat-cell"><strong class="mono">${compactNum(st.following)}</strong><span class="tiny">Following</span></div>
                <div class="profile-stat-cell"><strong class="mono">${compactNum(st.likes)}</strong><span class="tiny">Likes</span></div>
                <div class="profile-stat-cell"><strong class="mono">${compactNum(st.videos)}</strong><span class="tiny">Videos</span></div>
              </div>

              ${p.bio ? `<p class="section-sub" style="white-space:pre-line;">${escapeHtml(p.bio)}</p>` : ''}

              <div class="hairline-list">
                ${p.userId ? `<div class="hairline-row"><span>User ID</span><span class="mono tiny">${escapeHtml(p.userId)}</span></div>` : ''}
                ${p.region || p.language ? `<div class="hairline-row"><span>Region / Lang</span><span class="mono tiny">${escapeHtml([p.region, p.language].filter(Boolean).join(' · '))}</span></div>` : ''}
                ${created ? `<div class="hairline-row"><span>Created</span><span class="mono tiny">${escapeHtml(created)}</span></div>` : ''}
                ${p.bioLink ? `<div class="hairline-row"><span>Bio Link</span><a href="${escapeHtml(p.bioLink)}" data-tt-ext="1" class="mono tiny" target="_blank" rel="noopener noreferrer">${escapeHtml(p.bioLink)}</a></div>` : ''}
              </div>

              <div class="cluster">
                ${res.formats?.[0] ? `<button type="button" class="btn btn--sm btn--primary" id="t-tt-save-av">Save HD Avatar</button>` : ''}
                ${profileUrl ? `<button type="button" class="btn btn--sm" id="t-tt-open-feed">Open Paginated Feed</button>` : ''}
                ${p.bio ? `<button type="button" class="btn btn--sm" id="t-tt-copy-bio">Copy Bio</button>` : ''}
                ${profileUrl ? `<button type="button" class="btn btn--sm" id="t-tt-sniff-vid">${iconSvg('sniffer', 14)} Auto-Grab</button>` : ''}
              </div>
            </div>
          </div>
        `;
        const avatarEl = out.querySelector('#t-tt-avatar');
        if (avatarEl && avatarUrl) attachImageFallback(avatarEl, avatarUrl, profileUrl, { compactLabel: true });
        out.querySelector('#t-tt-save-av')?.addEventListener('click', () => {
          downloadManager.enqueue(res, res.formats[0]);
          toast('Saving HD avatar...');
        });
        out.querySelector('#t-tt-open-feed')?.addEventListener('click', () => options.onExtractUrl?.(profileUrl));
        out.querySelector('#t-tt-copy-bio')?.addEventListener('click', async () => {
          const ok = await writeClipboardText(p.bio);
          toast(ok ? 'Bio copied.' : 'Clipboard unavailable.', ok ? 'info' : 'error');
        });
        out.querySelector('#t-tt-sniff-vid')?.addEventListener('click', async () => {
          const sn = await openSniffer({ url: profileUrl, autoGrab: true });
          if (sn?.ok && sn?.streamUrl) {
            options.onExtractUrl?.(sn.streamUrl);
          } else if (sn?.webFallback) {
            toast('Live WebView Sniffer runs on Android/iOS APK.');
          }
        });
        out.querySelectorAll('[data-tt-ext]').forEach((a) => {
          if (isCapacitorNative()) {
            a.addEventListener('click', (ev) => { ev.preventDefault(); openExternalUrl(a.href); });
          }
        });
      } catch (err) {
        out.innerHTML = `<div class="hairline-list"><div class="hairline-row tiny">${escapeHtml(err?.message || 'Lookup failed')}</div></div>`;
      }
    }

    container.querySelector('#t-tt-run').addEventListener('click', runTikTokLookup);
    if (prefill) runTikTokLookup();
    return;
  }

  if (toolId === 'media-sniffer') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-ms-url">Target webpage URL</label>
          <div class="input-with-btn">
            <input class="field-input mono" id="t-ms-url" type="url" placeholder="https://..." value="${escapeHtml(prefill || 'https://')}">
            <button type="button" class="btn btn--sm" id="t-ms-paste">Paste</button>
          </div>
        </div>
        <div class="btn-pair-grid">
          <button type="button" class="btn btn--primary" id="t-ms-native">${iconSvg('sniffer', 16)} Auto-Grab</button>
          <button type="button" class="btn" id="t-ms-scan">${iconSvg('search', 16)} Quick Scan</button>
        </div>
        <div id="t-ms-out" class="hairline-list"><div class="hairline-row tiny">Live WebView loads JS-rendered pages and captures .mp4 / .m3u8 / .mpd streams while stripping ads.</div></div>
      </div>
    `;
    const urlInp = container.querySelector('#t-ms-url');
    wirePasteButton(container.querySelector('#t-ms-paste'), urlInp, toast);

    const launchNative = async () => {
      const url = urlInp.value.trim();
      const res = await openSniffer({ url: url || 'https://', autoGrab: true });
      if (res?.ok && res?.streamUrl) {
        toast('Stream captured! Loading in Home...');
        options.onExtractUrl?.(res.streamUrl);
        return;
      }
      if (res?.webFallback) toast('Native Live WebView opens inside Android/iOS APK; using Quick Scan here.');
    };

    container.querySelector('#t-ms-native').addEventListener('click', launchNative);
    container.querySelector('#t-ms-scan').addEventListener('click', async () => {
      const url = urlInp.value.trim();
      if (!url) return toast('Enter URL first.', 'error');
      const out = container.querySelector('#t-ms-out');
      out.innerHTML = '<div class="hairline-row tiny">Scanning streams...</div>';
      try {
        const ck = getCookiesForUrl(url);
        const res = await getScrapersApi().extract(url, {
          allowAdult,
          waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
          waguriUrl: settings.waguriUrl,
          companionUrl: settings.companionUrl,
          cookies: ck,
          cookieHeader: ck,
          cookiesByDomain: getCookiesMap(),
          nativeEngine: getVexzhaEngine(),
          transport
        });
        const cleanFormats = (res.formats || []).filter((f) => !isTrackerBlocked(f.url));
        out.innerHTML = cleanFormats.length
          ? cleanFormats.map((f, idx) => `
              <div class="hairline-row">
                <span class="mono tiny" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.label)}</span>
                <button type="button" class="btn btn--sm btn--primary" data-sn-dl="${idx}">Save</button>
              </div>
            `).join('')
          : (res.code === 'ADULT_GATE_REQUIRED'
              ? `<div class="hairline-row"><span class="tiny">This domain is not supported.</span></div>`
              : `<div class="hairline-row hairline-row--wrap"><span class="tiny">${escapeHtml(res.error || 'No direct stream found statically.')}</span><button type="button" class="btn btn--sm btn--primary" id="t-ms-retry-wv">Open WebView Sniffer</button></div>`);
        out.querySelector('#t-ms-retry-wv')?.addEventListener('click', launchNative);
        out.querySelectorAll('[data-sn-dl]').forEach((b) => {
          b.addEventListener('click', () => {
            downloadManager.enqueue(res, cleanFormats[Number(b.dataset.snDl)]);
            toast('Queued sniffed stream.');
          });
        });
      } catch (err) {
        out.innerHTML = `<div class="hairline-row tiny">${escapeHtml(err?.message || 'Scan failed')}</div>`;
      }
    });
    return;
  }

  if (toolId === 'hls-merger') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-hls-url">.m3u8 playlist URL</label>
          <div class="input-with-btn">
            <input class="field-input mono" id="t-hls-url" type="url" placeholder="https://.../playlist.m3u8" value="${escapeHtml(prefill)}">
            <button type="button" class="btn btn--sm" id="t-hls-paste">Paste</button>
          </div>
        </div>
        <button type="button" class="btn btn--primary" id="t-hls-run">Download &amp; Fuse Segments</button>
        <div class="queue-track" id="t-hls-bar" hidden><div class="queue-fill" id="t-hls-fill" style="transform:scaleX(0);"></div></div>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-hls-log">Idle</div></div>
        <div id="t-hls-saved"></div>
      </div>
    `;
    const urlInp = container.querySelector('#t-hls-url');
    wirePasteButton(container.querySelector('#t-hls-paste'), urlInp, toast);

    container.querySelector('#t-hls-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const url = urlInp.value.trim();
      if (!url) return toast('Enter a .m3u8 URL first.', 'error');
      const log = container.querySelector('#t-hls-log');
      const bar = container.querySelector('#t-hls-bar');
      const fill = container.querySelector('#t-hls-fill');
      const savedSlot = container.querySelector('#t-hls-saved');
      btn.disabled = true;
      savedSlot.innerHTML = '';
      bar.hidden = false;
      fill.style.transform = 'scaleX(0.05)';
      log.textContent = 'Parsing playlist...';
      try {
        const manifestText = await fetchTextSafe(url);
        let parsed = parseM3u8Manifest(manifestText, url);
        if (parsed.kind === 'master' && parsed.variants.length) {
          const top = [...parsed.variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
          const subText = await fetchTextSafe(top.url);
          parsed = parseM3u8Manifest(subText, top.url);
        }
        if (!parsed.segments.length) {
          throw new Error('No media segments found in playlist.');
        }
        const chunks = [];
        for (let i = 0; i < parsed.segments.length; i++) {
          const pct = Math.round(((i + 1) / parsed.segments.length) * 100);
          log.textContent = `Fetching segment ${i + 1}/${parsed.segments.length} (${pct}%)`;
          fill.style.transform = `scaleX(${Math.max(0.05, (i + 1) / parsed.segments.length)})`;
          const segBytes = await fetchMediaBytes(parsed.segments[i], { Referer: url });
          if (segBytes && segBytes.length) chunks.push(segBytes);
        }
        if (!chunks.length) throw new Error('All segment downloads failed.');
        const total = chunks.reduce((s, c) => s + c.length, 0);
        const merged = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { merged.set(c, off); off += c.length; }
        const saved = await saveBytesToDevice(merged, `vexzha_hls_${Date.now()}.ts`, 'video/mp2t', settings.storageFolder, { saveToPhotos: false, notify: true });
        log.textContent = `Fused ${chunks.length} segments (${formatBytes(merged.length)}).`;
        renderSavedBanner(savedSlot, saved, `${chunks.length} segments`);
        toast('HLS stream saved.');
      } catch (err) {
        log.textContent = err.message || 'HLS fetch blocked';
        toast(log.textContent, 'error');
      } finally {
        bar.hidden = true;
        btn.disabled = false;
      }
    });
    return;
  }

  if (toolId === 'waguri-diagnostics') {
    const hasNative = Boolean(getVexzhaNative());
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-cs-inp">Cloud Share Link + Access Code Decoder (12 drives)</label>
          <input class="field-input mono" id="t-cs-inp" placeholder="https://pan.quark.cn/s/... pwd=abcd">
        </div>
        <div class="cluster">
          <button type="button" class="btn btn--sm btn--primary" id="t-cs-decode">Decode Share</button>
          <button type="button" class="btn btn--sm" id="t-dg-probe">Check Engines &amp; Sidecars</button>
          <button type="button" class="btn btn--sm" id="t-dg-dump">Dump Crash Log</button>
        </div>
        <div class="hairline-list" id="t-dg-out">
          <div class="hairline-row"><span>Version</span><span class="pill mono">${escapeHtml(APP_VERSION)}</span></div>
          <div class="hairline-row"><span>Native Bridge</span><span class="pill ${hasNative ? 'pill--ok' : ''}">${hasNative ? 'Active' : 'Web Mode'}</span></div>
        </div>
        <div id="t-dg-saved"></div>
      </div>
    `;
    const out = container.querySelector('#t-dg-out');
    container.querySelector('#t-cs-decode').addEventListener('click', () => {
      const txt = container.querySelector('#t-cs-inp').value.trim();
      const parsed = getScrapersApi()?.parseCloudShareText?.(txt);
      out.innerHTML = parsed?.matched
        ? `<div class="hairline-row">
             <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
               <strong>${escapeHtml(parsed.name)}</strong>
               <span class="mono tiny">ID: ${escapeHtml(parsed.shareId)}${parsed.accessCode ? ` · PIN: ${escapeHtml(parsed.accessCode)}` : ''}</span>
             </div>
             ${parsed.cleanLink ? `<button type="button" class="btn btn--sm btn--primary" id="t-cs-ext">Extract</button>` : ''}
           </div>`
        : '<div class="hairline-row tiny">No recognized cloud share link detected.</div>';
      out.querySelector('#t-cs-ext')?.addEventListener('click', () => options.onExtractUrl?.(txt));
    });
    container.querySelector('#t-dg-probe').addEventListener('click', async () => {
      const eng = await getEngineStatus();
      const wagOk = settings.waguriUrl ? await new (getScrapersApi().CloakWaguriClient)({ baseUrl: settings.waguriUrl, transport }).health() : { ok: false };
      const compOk = settings.companionUrl ? await new (getScrapersApi().CompanionClient)({ baseUrl: settings.companionUrl, pin: settings.companionPin, transport }).health() : { ok: false };
      out.innerHTML = `
        <div class="hairline-row"><span>Embedded yt-dlp / gallery-dl</span><span class="pill ${eng?.engines?.ytDlp ? 'pill--ok' : ''}">${eng?.engines?.ytDlp ? 'Ready' : 'JS Fast-Path Only'}</span></div>
        <div class="hairline-row"><span>Cloak-Waguri</span><span class="pill ${wagOk.ok ? 'pill--ok' : ''}">${wagOk.ok ? 'Connected' : 'Off / Unreachable'}</span></div>
        <div class="hairline-row"><span>Companion Server</span><span class="pill ${compOk.ok ? 'pill--ok' : ''}">${compOk.ok ? 'Connected' : 'Off / Unreachable'}</span></div>
      `;
    });
    container.querySelector('#t-dg-dump').addEventListener('click', async () => {
      const savedSlot = container.querySelector('#t-dg-saved');
      const d = await dumpDeviceDiagnostics();
      if (d?.ok) {
        renderSavedBanner(savedSlot, { filename: 'Diagnostic Report', displayPath: d.path, uri: d.path, mime: 'text/plain' });
        return toast(`Saved diagnostic log: ${d.path}`);
      }
      const payload = JSON.stringify({ version: APP_VERSION, ua: navigator.userAgent, time: new Date().toISOString(), platforms: getScrapersApi()?.PLATFORM_CATALOG?.length || 72 }, null, 2);
      const saved = await saveBytesToDevice(new TextEncoder().encode(payload), `vexzha-diag-${Date.now()}.txt`, 'text/plain', settings.storageFolder, { saveToPhotos: false, notify: true });
      renderSavedBanner(savedSlot, saved);
      toast('Exported diagnostic log.');
    });
  }
}
