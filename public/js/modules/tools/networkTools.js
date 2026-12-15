import { escapeHtml } from '../../utils/filename.js';
import { getCookiesForUrl, getSettings, isAgeConfirmed } from '../../utils/storage.js';
import {
  attachImageFallback,
  dumpDeviceDiagnostics,
  fetchMediaBytes,
  getVexzhaNative,
  isCapacitorNative,
  openExternalUrl,
  openLiveSniffer,
  saveBytesToDevice,
  writeClipboardText
} from '../../bridge/nativeBridge.js';
import { downloadManager } from '../downloadManager.js';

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

async function fetchTextSafe(url) {
  const native = getVexzhaNative();
  if (native?.httpRequest) {
    try {
      const r = await native.httpRequest({ url, method: 'GET', headers: {}, followRedirects: true });
      if (r && r.status >= 200 && r.status < 300 && typeof r.body === 'string') return r.body;
    } catch {}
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

export function renderNetworkTool(toolId, container, toast, options = {}) {
  const settings = getSettings();
  const allowAdult = settings.showAdult && isAgeConfirmed();
  const prefill = typeof options.prefill === 'string'
    ? options.prefill
    : (options.prefill?.imageUrl || options.prefill?.url || '');

  if (toolId === 'origin-lens' || toolId === 'anime-search') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-ol-file">Pick local photo / frame (0ms MD5 + EXIF/C2PA + Auto-Upload)</label>
          <input class="field-input" id="t-ol-file" type="file" accept="image/*">
        </div>
        <div>
          <label class="field-label" for="t-ol-url">Or paste media URL for multi-engine lookup</label>
          <input class="field-input mono" id="t-ol-url" type="url" placeholder="https://..." value="${escapeHtml(prefill)}">
        </div>
        <div class="cluster">
          <button type="button" class="btn btn--primary" id="t-ol-run">Trace Source</button>
          <button type="button" class="btn" id="t-ol-engines">Visual Engines</button>
        </div>
        <div id="t-ol-out" class="stack-sm"></div>
      </div>
    `;

    const out = container.querySelector('#t-ol-out');
    const fileInput = container.querySelector('#t-ol-file');
    const urlInput = container.querySelector('#t-ol-url');
    const runBtn = container.querySelector('#t-ol-run');
    const engBtn = container.querySelector('#t-ol-engines');
    const api = getScrapersApi();
    let cachedUpload = { key: '', url: '', host: '', expires: '' };

    function setButtonsBusy(busy) {
      runBtn.disabled = busy;
      engBtn.disabled = busy;
    }

    async function resolveImageTarget(file, bytes, rawUrl) {
      if (rawUrl) {
        return { effectiveUrl: rawUrl, ephemeralUrl: '', ephemeralHost: '', uploadError: '' };
      }
      if (!file || !bytes?.length) {
        return { effectiveUrl: '', ephemeralUrl: '', ephemeralHost: '', uploadError: '' };
      }
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      if (cachedUpload.key === key && cachedUpload.url) {
        return { effectiveUrl: cachedUpload.url, ephemeralUrl: cachedUpload.url, ephemeralHost: cachedUpload.host, uploadError: '' };
      }
      if (typeof api?.uploadEphemeralImage === 'function') {
        out.innerHTML = '<div class="pill">Uploading ephemeral frame...</div>';
        try {
          const up = await api.uploadEphemeralImage(bytes, file.name, file.type || 'image/jpeg');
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
        btn.addEventListener('click', () => {
          options.onExtractUrl?.(btn.dataset.extract);
        });
      });
      scope.querySelector('#t-ol-copy-eph')?.addEventListener('click', async (ev) => {
        const u = ev.currentTarget.dataset.url || '';
        const ok = await writeClipboardText(u);
        toast(ok ? 'Ephemeral URL copied.' : 'Clipboard copy unavailable.', ok ? 'info' : 'error');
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
        attachImageFallback(imgEl, imgEl.getAttribute('src') || '', '');
      });
    }

    function renderEphemeralBadge(ephemeralUrl, ephemeralHost) {
      if (!ephemeralUrl) return '';
      return `
        <div class="ephemeral-badge">
          <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
            <span class="tiny">Ephemeral URL${ephemeralHost ? ` (${escapeHtml(ephemeralHost)})` : ''}</span>
            <span class="mono ephemeral-url">${escapeHtml(ephemeralUrl)}</span>
          </div>
          <button type="button" class="btn btn--sm" id="t-ol-copy-eph" data-url="${escapeHtml(ephemeralUrl)}">Copy</button>
        </div>
      `;
    }

    function renderEngineLinks(links, uploadError = '') {
      const direct = (links || []).filter((e) => e?.url && isDirectVisualSearchUrl(e.url));
      if (!direct.length) {
        return `<div class="hairline-list"><div class="hairline-row tiny">${escapeHtml(uploadError || 'Paste an image URL or upload online to launch direct visual search engines.')}</div></div>`;
      }
      return `
        <div class="cluster">
          ${direct.map((e) => `<a class="btn btn--sm" data-lens-ext="1" href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.name)}</a>`).join('')}
        </div>
      `;
    }

    async function runLens() {
      const f = fileInput.files?.[0];
      const rawUrl = urlInput.value.trim();
      if (!f && !rawUrl) return toast('Select an image file or paste an image URL.', 'error');
      setButtonsBusy(true);
      try {
        const bytes = f ? new Uint8Array(await f.arrayBuffer()) : new Uint8Array(0);
        const resolved = await resolveImageTarget(f, bytes, rawUrl);
        out.innerHTML = '<div class="pill">Querying Booru MD5 / IQDB / trace.moe...</div>';
        const res = await api.inspectMediaOrigin({
          bytes,
          filename: f?.name || '',
          imageUrl: resolved.effectiveUrl || rawUrl,
          imageBlob: f || null,
          mimeType: f?.type || 'image/jpeg',
          autoUpload: !resolved.effectiveUrl
        });

        const ephemeralUrl = resolved.ephemeralUrl || res?.ephemeralUrl || '';
        const effectiveUrl = resolved.effectiveUrl || res?.ephemeralUrl || rawUrl;
        const uploadError = resolved.uploadError || res?.uploadError || '';
        const rawLinks = res?.visualEngines?.length ? res.visualEngines : (effectiveUrl ? api.buildVisualEngineLinks(effectiveUrl) : []);
        const hints = res?.forensics?.hints || [];

        out.innerHTML = `
          ${renderEphemeralBadge(ephemeralUrl, resolved.ephemeralHost || res?.ephemeralHost || '')}
          <div class="hairline-list">
            ${res?.md5 ? `<div class="hairline-row"><span>MD5</span><span class="mono tiny">${escapeHtml(res.md5)}</span></div>` : ''}
            <div class="hairline-row"><span>Metadata</span><span class="pill ${res?.forensics?.hasExif ? '' : 'pill--ok'}">${escapeHtml(res?.forensics?.cleanState || 'Scanned')}</span></div>
            ${hints.map((h) => `
              <div class="hairline-row">
                <span class="tiny">${escapeHtml(h.source || 'Hint')}</span>
                ${h.url ? `<button type="button" class="btn btn--sm" data-extract="${escapeHtml(h.url)}">Extract</button>` : `<span class="tiny">${escapeHtml(h.note || '')}</span>`}
              </div>
            `).join('')}
            ${(res?.matches || []).map((m) => {
              const thumb = m.previewUrl || m.thumbnail || '';
              const metaParts = [m.engine, `${m.confidence || 0}%`];
              if (m.episode) metaParts.push(`Ep ${m.episode}`);
              if (m.atSec) metaParts.push(`${m.atSec}s`);
              if (m.resolution && m.resolution !== 'x') metaParts.push(m.resolution);
              const targetExtract = m.sourceUrl || m.postUrl || '';
              return `
                <div class="hairline-row hairline-row--wrap">
                  <div class="cluster" style="flex-wrap:nowrap;min-inline-size:0;flex:1 1 200px;">
                    ${thumb ? `<div class="lens-match-thumb"><img data-lens-thumb="1" src="${escapeHtml(thumb)}" alt="${escapeHtml(m.title || 'Match')}" referrerpolicy="no-referrer" decoding="async"></div>` : ''}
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
            }).join('') || '<div class="hairline-row tiny">No direct Booru/IQDB/trace.moe match; launch direct visual search engines below.</div>'}
          </div>
          ${renderEngineLinks(rawLinks, uploadError)}
        `;
        wireOutputEvents(out);
      } catch (err) {
        out.innerHTML = `<div class="hairline-list"><div class="hairline-row tiny">${escapeHtml(err?.message || 'Origin scan failed.')}</div></div>`;
        toast(err?.message || 'Origin scan failed.', 'error');
      } finally {
        setButtonsBusy(false);
      }
    }

    runBtn.addEventListener('click', runLens);
    engBtn.addEventListener('click', async () => {
      const f = fileInput.files?.[0];
      const rawUrl = urlInput.value.trim();
      if (!f && !rawUrl) return toast('Select an image file or paste an image URL.', 'error');
      setButtonsBusy(true);
      try {
        const bytes = f ? new Uint8Array(await f.arrayBuffer()) : new Uint8Array(0);
        const resolved = await resolveImageTarget(f, bytes, rawUrl);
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
          <label class="field-label" for="t-lr-url">Shortlink or tracking URL (Safelinku, Boost.ink, vt.tiktok)</label>
          <input class="field-input mono" id="t-lr-url" type="url" placeholder="https://sfl.gl/... or https://pin.it/..." value="${escapeHtml(prefill)}">
        </div>
        <button type="button" class="btn btn--primary" id="t-lr-run">Unwrap &amp; Strip Trackers</button>
        <div class="hairline-list" id="t-lr-out"><div class="hairline-row tiny">Waiting for URL</div></div>
      </div>
    `;
    container.querySelector('#t-lr-run').addEventListener('click', async () => {
      const raw = container.querySelector('#t-lr-url').value.trim();
      if (!raw) return toast('Enter a URL first.', 'error');
      const out = container.querySelector('#t-lr-out');
      out.innerHTML = '<div class="hairline-row tiny">Following hops &amp; decoding gateway...</div>';
      try {
        const res = await getScrapersApi().resolveLink(raw);
        const finalUrl = res?.finalUrl || '';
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
          <div class="hairline-row tiny">${(res?.hops || []).length} hop(s) · Trackers ${res?.strippedTrackers ? 'stripped' : 'clean'}</div>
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
        <div id="t-un-list" class="hairline-list"></div>
      </div>
    `;
    container.querySelector('#t-un-run').addEventListener('click', async () => {
      const handle = container.querySelector('#t-un-inp').value.trim().replace(/^@/, '');
      if (!handle) return toast('Enter a username first.', 'error');
      const list = container.querySelector('#t-un-list');
      list.innerHTML = '<div class="hairline-row tiny">Probing platforms &amp; Cloudflare DoH...</div>';
      try {
        const res = await getScrapersApi().checkUsernameAcrossPlatforms(handle);
        list.innerHTML = [
          ...(res?.domains || []).map((d) => `
            <div class="hairline-row">
              <span class="mono">${escapeHtml(d.domain)}</span>
              <span class="pill ${d.status === 'available' ? 'pill--ok' : ''}">${escapeHtml(d.status)}</span>
            </div>
          `),
          ...(res?.platforms || []).map((p) => `
            <div class="hairline-row">
              <a href="${escapeHtml(p.profileUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.name)}</a>
              <span class="pill ${p.status === 'available' ? 'pill--ok' : ''}">${escapeHtml(p.status)}</span>
            </div>
          `)
        ].join('') || '<div class="hairline-row tiny">No results returned.</div>';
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
          <label class="field-label" for="t-tt-user">TikTok username</label>
          <input class="field-input mono" id="t-tt-user" placeholder="e.g. tiktok">
        </div>
        <button type="button" class="btn btn--primary" id="t-tt-run">Lookup Profile</button>
        <div id="t-tt-out" class="hairline-list"></div>
      </div>
    `;
    container.querySelector('#t-tt-run').addEventListener('click', async () => {
      const handle = container.querySelector('#t-tt-user').value.trim().replace(/^@/, '');
      if (!handle) return toast('Enter a username.', 'error');
      const out = container.querySelector('#t-tt-out');
      out.innerHTML = '<div class="hairline-row tiny">Fetching profile...</div>';
      try {
        const profileUrl = `https://www.tiktok.com/@${handle}`;
        const res = await getScrapersApi().extract(profileUrl, { cookies: getCookiesForUrl(profileUrl) });
        const stats = res?.stats || {};
        const statText = [
          stats.followers ? `${stats.followers} followers` : '',
          stats.following ? `${stats.following} following` : '',
          stats.likes ? `${stats.likes} likes` : ''
        ].filter(Boolean).join(' · ');
        out.innerHTML = `
          <div class="hairline-row">
            <div class="cluster" style="flex-wrap:nowrap;min-inline-size:0;flex:1 1 auto;">
              ${res?.thumbnail ? `<div class="lens-match-thumb"><img id="t-tt-avatar" src="${escapeHtml(res.thumbnail)}" alt="@${escapeHtml(handle)}" referrerpolicy="no-referrer" decoding="async"></div>` : ''}
              <div class="stack-xs" style="min-inline-size:0;">
                <strong>${escapeHtml(res?.author || `@${handle}`)}</strong>
                ${statText ? `<span class="tiny mono">${escapeHtml(statText)}</span>` : ''}
              </div>
            </div>
            <span class="pill">${escapeHtml(res?.platform || 'TikTok')}</span>
          </div>
          <div class="hairline-row tiny">${escapeHtml(res?.caption || res?.error || 'Profile reachable via WebView Sniffer.')}</div>
        `;
        const avatarEl = out.querySelector('#t-tt-avatar');
        if (avatarEl && res?.thumbnail) attachImageFallback(avatarEl, res.thumbnail, profileUrl);
      } catch (err) {
        out.innerHTML = `<div class="hairline-row tiny">${escapeHtml(err?.message || 'Lookup failed')}</div>`;
      }
    });
    return;
  }

  if (toolId === 'media-sniffer') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-ms-url">Target webpage URL</label>
          <input class="field-input mono" id="t-ms-url" type="url" placeholder="https://..." value="${escapeHtml(prefill || 'https://')}">
        </div>
        <div class="cluster">
          <button type="button" class="btn btn--primary" id="t-ms-native">Launch Live WebView Sniffer</button>
          <button type="button" class="btn" id="t-ms-scan">Quick HTML Scan</button>
        </div>
        <div id="t-ms-out" class="hairline-list"><div class="hairline-row tiny">Live WebView intercepts .mp4 / .m3u8 / .mpd streams automatically and strips ad hosts.</div></div>
      </div>
    `;
    container.querySelector('#t-ms-native').addEventListener('click', async () => {
      const url = container.querySelector('#t-ms-url').value.trim();
      const res = await openLiveSniffer(url || 'https://');
      if (res?.ok && res?.streamUrl) {
        toast('Stream captured! Loading in Home...');
        options.onExtractUrl?.(res.streamUrl);
        return;
      }
      if (res?.webFallback) toast('Native Live WebView opens inside Android/iOS APK; using Quick Scan here.');
    });
    container.querySelector('#t-ms-scan').addEventListener('click', async () => {
      const url = container.querySelector('#t-ms-url').value.trim();
      if (!url) return toast('Enter URL first.', 'error');
      const out = container.querySelector('#t-ms-out');
      out.innerHTML = '<div class="hairline-row tiny">Scanning streams...</div>';
      try {
        const res = await getScrapersApi().extract(url, {
          allowAdult,
          waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
          waguriUrl: settings.waguriUrl,
          companionUrl: settings.companionUrl,
          cookies: getCookiesForUrl(url)
        });
        const cleanFormats = (res.formats || []).filter((f) => !isTrackerBlocked(f.url));
        out.innerHTML = cleanFormats.length
          ? cleanFormats.map((f, idx) => `
              <div class="hairline-row">
                <span class="mono tiny" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.label)}</span>
                <button type="button" class="btn btn--sm btn--primary" data-sn-dl="${idx}">Save</button>
              </div>
            `).join('')
          : `<div class="hairline-row tiny">${escapeHtml(res.error || 'No direct stream; use Native Live WebView Sniffer on Android/iOS.')}</div>`;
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
          <input class="field-input mono" id="t-hls-url" type="url" placeholder="https://.../playlist.m3u8">
        </div>
        <button type="button" class="btn btn--primary" id="t-hls-run">Download &amp; Fuse Segments</button>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-hls-log">Idle</div></div>
      </div>
    `;
    container.querySelector('#t-hls-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const url = container.querySelector('#t-hls-url').value.trim();
      if (!url) return toast('Enter a .m3u8 URL first.', 'error');
      const log = container.querySelector('#t-hls-log');
      btn.disabled = true;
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
          log.textContent = `Fetching segment ${i + 1}/${parsed.segments.length}`;
          const segBytes = await fetchMediaBytes(parsed.segments[i], { Referer: url });
          if (segBytes && segBytes.length) chunks.push(segBytes);
        }
        if (!chunks.length) throw new Error('All segment downloads failed.');
        const total = chunks.reduce((s, c) => s + c.length, 0);
        const merged = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { merged.set(c, off); off += c.length; }
        await saveBytesToDevice(merged, `vexzha_hls_${Date.now()}.ts`, 'video/mp2t');
        log.textContent = `Fused ${chunks.length} segments.`;
        toast('HLS stream saved.');
      } catch (err) {
        log.textContent = err.message || 'HLS fetch blocked';
        toast(log.textContent, 'error');
      } finally {
        btn.disabled = false;
      }
    });
    return;
  }

  if (toolId === 'waguri-diagnostics') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-cs-inp">Cloud Share Link + Access Code Decoder (12 drives)</label>
          <input class="field-input mono" id="t-cs-inp" placeholder="https://pan.quark.cn/s/... pwd=abcd">
        </div>
        <div class="cluster">
          <button type="button" class="btn btn--sm btn--primary" id="t-cs-decode">Decode Share</button>
          <button type="button" class="btn btn--sm" id="t-dg-probe">Check Optional Sidecars</button>
          <button type="button" class="btn btn--sm" id="t-dg-dump">Dump Crash Log</button>
        </div>
        <div class="hairline-list" id="t-dg-out"><div class="hairline-row tiny">Standalone device engines ready. Sidecars optional.</div></div>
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
      const wagOk = settings.waguriUrl ? await new (getScrapersApi().CloakWaguriClient)({ baseUrl: settings.waguriUrl }).health() : { ok: false };
      const compOk = settings.companionUrl ? await new (getScrapersApi().CompanionClient)({ baseUrl: settings.companionUrl, pin: settings.companionPin }).health() : { ok: false };
      out.innerHTML = `
        <div class="hairline-row"><span>Cloak-Waguri</span><span class="pill ${wagOk.ok ? 'pill--ok' : ''}">${wagOk.ok ? 'Connected' : 'Off / Unreachable'}</span></div>
        <div class="hairline-row"><span>Companion Server</span><span class="pill ${compOk.ok ? 'pill--ok' : ''}">${compOk.ok ? 'Connected' : 'Off / Unreachable'}</span></div>
      `;
    });
    container.querySelector('#t-dg-dump').addEventListener('click', async () => {
      const d = await dumpDeviceDiagnostics();
      if (d?.ok) return toast(`Saved diagnostic log: ${d.path}`);
      const payload = JSON.stringify({ version: '0.2.0-alpha.2', ua: navigator.userAgent, time: new Date().toISOString(), platforms: getScrapersApi()?.PLATFORM_CATALOG?.length || 72 }, null, 2);
      await saveBytesToDevice(new TextEncoder().encode(payload), `vexzha-diag-${Date.now()}.txt`, 'text/plain');
      toast('Exported diagnostic log.');
    });
  }
}
