import { escapeHtml } from '../../utils/filename.js';
import { getSettings } from '../../utils/storage.js';
import { dumpDeviceDiagnostics, openLiveSniffer, saveBytesToDevice } from '../../bridge/nativeBridge.js';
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

export function renderNetworkTool(toolId, container, toast, options = {}) {
  const settings = getSettings();
  const prefill = typeof options.prefill === 'string'
    ? options.prefill
    : (options.prefill?.imageUrl || options.prefill?.url || '');

  if (toolId === 'origin-lens' || toolId === 'anime-search') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-ol-file">Pick local photo / frame (0ms MD5 + EXIF/C2PA)</label>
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
    const api = getScrapersApi();

    async function runLens() {
      const f = container.querySelector('#t-ol-file').files?.[0];
      const u = container.querySelector('#t-ol-url').value.trim();
      if (!f && !u) return toast('Select an image file or paste an image URL.', 'error');
      out.innerHTML = '<div class="tiny">Scanning MD5, EXIF, C2PA & Booru/Anime indices...</div>';
      const bytes = f ? new Uint8Array(await f.arrayBuffer()) : new Uint8Array(0);
      const res = await api.inspectMediaOrigin({
        bytes,
        filename: f?.name || '',
        imageUrl: u,
        imageBlob: f || null
      });
      const links = res.visualEngines || api.buildVisualEngineLinks(u);
      out.innerHTML = `
        <div class="hairline-list">
          ${res.md5 ? `<div class="hairline-row"><span>MD5</span><span class="mono tiny">${res.md5}</span></div>` : ''}
          <div class="hairline-row"><span>Metadata</span><span class="pill ${res.forensics?.hasExif ? '' : 'pill--ok'}">${escapeHtml(res.forensics?.cleanState || 'Scanned')}</span></div>
          ${(res.matches || []).map((m) => `
            <div class="hairline-row">
              <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                <strong>${escapeHtml(m.title)}</strong>
                <span class="tiny mono">${escapeHtml(m.engine)} · ${m.confidence || 0}% match</span>
              </div>
              ${m.sourceUrl || m.postUrl ? `<button type="button" class="btn btn--sm btn--primary" data-extract="${escapeHtml(m.sourceUrl || m.postUrl)}">Extract</button>` : ''}
            </div>
          `).join('') || '<div class="hairline-row tiny">No direct hash match; launch visual search engines below.</div>'}
        </div>
        <div class="cluster">
          ${links.map((e) => `<a class="btn btn--sm" href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.name)}</a>`).join('')}
        </div>
      `;
      out.querySelectorAll('[data-extract]').forEach((btn) => {
        btn.addEventListener('click', () => {
          options.onExtractUrl?.(btn.dataset.extract);
        });
      });
    }

    container.querySelector('#t-ol-run').addEventListener('click', runLens);
    container.querySelector('#t-ol-engines').addEventListener('click', () => {
      const u = container.querySelector('#t-ol-url').value.trim();
      const links = api.buildVisualEngineLinks(u);
      out.innerHTML = `<div class="cluster">${links.map((e) => `<a class="btn btn--sm" href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.name)}</a>`).join('')}</div>`;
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
      const res = await getScrapersApi().resolveLink(raw);
      out.innerHTML = `
        <div class="hairline-row"><strong style="word-break:break-all;" class="mono">${escapeHtml(res.finalUrl || res.error)}</strong></div>
        <div class="hairline-row tiny">${(res.hops || []).length} hop(s) · Trackers ${res.strippedTrackers ? 'stripped' : 'clean'}</div>
      `;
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
      const res = await getScrapersApi().checkUsernameAcrossPlatforms(handle);
      list.innerHTML = [
        ...res.domains.map((d) => `
          <div class="hairline-row">
            <span class="mono">${escapeHtml(d.domain)}</span>
            <span class="pill ${d.status === 'available' ? 'pill--ok' : ''}">${escapeHtml(d.status)}</span>
          </div>
        `),
        ...res.platforms.map((p) => `
          <div class="hairline-row">
            <a href="${escapeHtml(p.profileUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.name)}</a>
            <span class="pill ${p.status === 'available' ? 'pill--ok' : ''}">${escapeHtml(p.status)}</span>
          </div>
        `)
      ].join('');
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
      const res = await getScrapersApi().extract(`https://www.tiktok.com/@${handle}`);
      out.innerHTML = `
        <div class="hairline-row"><strong>${escapeHtml(res.author || `@${handle}`)}</strong><span class="pill">${escapeHtml(res.platform || 'TikTok')}</span></div>
        <div class="hairline-row tiny">${escapeHtml(res.caption || res.error || 'Profile reachable via WebView Sniffer.')}</div>
      `;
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
      if (res?.webFallback) toast('Native Live WebView opens inside Android/iOS APK; using Quick Scan here.');
    });
    container.querySelector('#t-ms-scan').addEventListener('click', async () => {
      const url = container.querySelector('#t-ms-url').value.trim();
      if (!url) return toast('Enter URL first.', 'error');
      const out = container.querySelector('#t-ms-out');
      out.innerHTML = '<div class="hairline-row tiny">Scanning streams...</div>';
      const res = await getScrapersApi().extract(url, { waguriEnabled: settings.waguriEnabled, waguriUrl: settings.waguriUrl, companionUrl: settings.companionUrl });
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
    container.querySelector('#t-hls-run').addEventListener('click', async () => {
      const url = container.querySelector('#t-hls-url').value.trim();
      if (!url) return toast('Enter a .m3u8 URL first.', 'error');
      const log = container.querySelector('#t-hls-log');
      log.textContent = 'Parsing playlist...';
      try {
        const res = await fetch(url);
        let parsed = parseM3u8Manifest(await res.text(), url);
        if (parsed.kind === 'master' && parsed.variants.length) {
          const top = [...parsed.variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
          const subRes = await fetch(top.url);
          parsed = parseM3u8Manifest(await subRes.text(), top.url);
        }
        const chunks = [];
        for (let i = 0; i < parsed.segments.length; i++) {
          log.textContent = `Fetching segment ${i + 1}/${parsed.segments.length}`;
          const sr = await fetch(parsed.segments[i]);
          if (sr.ok) chunks.push(new Uint8Array(await sr.arrayBuffer()));
        }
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
        ? `<div class="hairline-row"><strong>${escapeHtml(parsed.name)}</strong><span class="mono tiny">ID: ${escapeHtml(parsed.shareId)} ${parsed.accessCode ? `· PIN: ${escapeHtml(parsed.accessCode)}` : ''}</span></div>`
        : '<div class="hairline-row tiny">No recognized cloud share link detected.</div>';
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
      const payload = JSON.stringify({ version: '0.2.0-alpha.1', ua: navigator.userAgent, time: new Date().toISOString(), platforms: getScrapersApi()?.PLATFORM_CATALOG?.length || 0 }, null, 2);
      await saveBytesToDevice(new TextEncoder().encode(payload), `vexzha-diag-${Date.now()}.txt`, 'text/plain');
      toast('Exported diagnostic log.');
    });
  }
}
