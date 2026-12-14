import { escapeHtml, formatBytes } from '../../utils/filename.js';
import { getSettings } from '../../utils/storage.js';
import { saveBytesToDevice } from '../../bridge/nativeBridge.js';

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

export function renderNetworkTool(toolId, container, toast) {
  const settings = getSettings();

  if (toolId === 'link-resolver') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-lr-url">Shortlink or tracking URL</label>
          <input class="input mono" id="t-lr-url" type="url" placeholder="https://vt.tiktok.com/... or https://pin.it/...">
        </div>
        <button type="button" class="key key--primary" id="t-lr-run">Resolve &amp; strip trackers</button>
        <div class="cut cut--subtle cut-pad mono" id="t-lr-out">Waiting for URL</div>
      </div>
    `;
    container.querySelector('#t-lr-run').addEventListener('click', async () => {
      const raw = container.querySelector('#t-lr-url').value.trim();
      if (!raw) return toast('Enter a URL first.', 'error');
      const out = container.querySelector('#t-lr-out');
      out.textContent = 'Resolving...';
      try {
        let finalUrl = raw;
        if (globalThis.VexzhaNative?.httpRequest) {
          const r = await globalThis.VexzhaNative.httpRequest({ url: raw, method: 'GET', followRedirects: true });
          finalUrl = r.finalUrl || raw;
        } else {
          const r = await fetch(raw);
          finalUrl = r.url || raw;
        }
        out.textContent = getScrapersApi()?.cleanUrl(finalUrl) || finalUrl;
      } catch {
        out.textContent = getScrapersApi()?.cleanUrl(raw) || raw;
      }
    });
    return;
  }

  if (toolId === 'media-sniffer') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-snf-url">Target page URL (Ad &amp; tracker filter active)</label>
          <input class="input mono" id="t-snf-url" type="url" placeholder="https://example.com/watch">
        </div>
        <button type="button" class="key key--primary" id="t-snf-run">Sniff media streams</button>
        <div id="t-snf-list" class="row-list"></div>
      </div>
    `;
    container.querySelector('#t-snf-run').addEventListener('click', async () => {
      const target = container.querySelector('#t-snf-url').value.trim();
      const list = container.querySelector('#t-snf-list');
      if (!target) return toast('Enter a target URL.', 'error');
      list.innerHTML = '<div class="muted">Inspecting streams...</div>';
      try {
        const html = globalThis.VexzhaNative?.httpRequest
          ? (await globalThis.VexzhaNative.httpRequest({ url: target, method: 'GET' })).body
          : await (await fetch(target)).text();
        const found = [...new Set([...html.matchAll(/https?:\/\/[^"'\s<>\\]+\.(?:mp4|m3u8|mpd|webm|mp3|m4a)(?:\?[^"'\s<>\\]*)?/gi)].map((m) => m[0]))]
          .filter((u) => !isTrackerBlocked(u));
        list.innerHTML = found.length
          ? found.map((u) => `<div class="row-item"><span class="mono" style="word-break:break-all">${escapeHtml(u)}</span><a class="key key--sm" href="${escapeHtml(u)}" target="_blank" rel="noopener">Open</a></div>`).join('')
          : '<div class="muted">No direct stream URLs exposed in static HTML. Use Cloak-Waguri or Native WebView Sniffer.</div>';
      } catch (err) {
        list.innerHTML = `<div class="field-error">Sniffer error: ${err.message}</div>`;
      }
    });
    return;
  }

  if (toolId === 'hls-merger') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-hls-url">HLS Playlist URL (.m3u8)</label>
          <input class="input mono" id="t-hls-url" type="url" placeholder="https://cdn.example.com/master.m3u8">
        </div>
        <button type="button" class="key key--primary" id="t-hls-run">Parse &amp; merge segments</button>
        <p class="muted" id="t-hls-status">Parses master variants, fetches segments concurrently, and outputs merged .ts stream.</p>
      </div>
    `;
    container.querySelector('#t-hls-run').addEventListener('click', async () => {
      const m3u8Url = container.querySelector('#t-hls-url').value.trim();
      const status = container.querySelector('#t-hls-status');
      if (!m3u8Url) return toast('Enter an .m3u8 URL.', 'error');
      try {
        let txt = await (await fetch(m3u8Url)).text();
        let parsed = parseM3u8Manifest(txt, m3u8Url);
        let activeBase = m3u8Url;
        if (parsed.kind === 'master' && parsed.variants.length) {
          const best = [...parsed.variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
          activeBase = best.url;
          txt = await (await fetch(activeBase)).text();
          parsed = parseM3u8Manifest(txt, activeBase);
        }
        if (!parsed.segments.length) return toast('No media segments found in playlist.', 'error');
        status.textContent = `Fetching ${parsed.segments.length} segments...`;
        const parts = [];
        let total = 0;
        for (const segUrl of parsed.segments) {
          const seg = new Uint8Array(await (await fetch(segUrl)).arrayBuffer());
          parts.push(seg);
          total += seg.length;
        }
        const merged = new Uint8Array(total);
        let off = 0;
        for (const p of parts) { merged.set(p, off); off += p.length; }
        await saveBytesToDevice(merged, `vexzha_hls_${Date.now()}.ts`, 'video/mp2t');
        status.textContent = `Merged ${parsed.segments.length} segments (${formatBytes(total)})`;
        toast('HLS stream merged and saved.', 'success');
      } catch (err) {
        status.textContent = `Error: ${err.message}`;
        toast('HLS merge failed.', 'error');
      }
    });
    return;
  }

  if (toolId === 'username-checker') {
    const sites = [
      ['GitHub', 'https://github.com/'],
      ['YouTube', 'https://www.youtube.com/@'],
      ['TikTok', 'https://www.tiktok.com/@'],
      ['Instagram', 'https://www.instagram.com/'],
      ['Reddit', 'https://www.reddit.com/user/'],
      ['Bluesky', 'https://bsky.app/profile/'],
      ['SoundCloud', 'https://soundcloud.com/'],
      ['Twitch', 'https://www.twitch.tv/'],
      ['Pinterest', 'https://www.pinterest.com/']
    ];
    container.innerHTML = `
      <div class="stack-md">
        <div class="intake-bar">
          <input class="input mono" id="t-uc-handle" placeholder="username (without @)">
          <button type="button" class="key key--primary" id="t-uc-run">Check</button>
        </div>
        <div id="t-uc-out" class="row-list"></div>
      </div>
    `;
    container.querySelector('#t-uc-run').addEventListener('click', async () => {
      const handle = container.querySelector('#t-uc-handle').value.trim().replace(/^@/, '');
      const out = container.querySelector('#t-uc-out');
      if (!handle) return toast('Enter a username.', 'error');
      out.innerHTML = '<div class="muted">Checking handles...</div>';
      const rows = await Promise.all(sites.map(async ([name, base]) => {
        const target = name === 'Bluesky' ? `${base}${handle}.bsky.social` : `${base}${handle}`;
        let status = 'Check link';
        try {
          if (globalThis.VexzhaNative?.httpRequest) {
            const r = await globalThis.VexzhaNative.httpRequest({ url: target, method: 'HEAD' });
            status = r.status === 404 ? 'Likely available' : `HTTP ${r.status}`;
          }
        } catch {}
        return `<div class="row-item"><strong>${escapeHtml(name)}</strong><a class="mono" href="${escapeHtml(target)}" target="_blank" rel="noopener">${escapeHtml(status)}</a></div>`;
      }));
      out.innerHTML = rows.join('');
    });
    return;
  }

  if (toolId === 'anime-search') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-an-url">Screenshot image URL (or upload below)</label>
          <input class="input mono" id="t-an-url" type="url" placeholder="https://...">
        </div>
        <input class="input" id="t-an-file" type="file" accept="image/*">
        <button type="button" class="key key--primary" id="t-an-run">Search via trace.moe</button>
        <div id="t-an-out" class="stack-xs"></div>
      </div>
    `;
    container.querySelector('#t-an-run').addEventListener('click', async () => {
      const url = container.querySelector('#t-an-url').value.trim();
      const file = container.querySelector('#t-an-file').files?.[0];
      const out = container.querySelector('#t-an-out');
      if (!url && !file) return toast('Provide an image URL or upload a screenshot.', 'error');
      out.innerHTML = '<div class="muted">Querying api.trace.moe...</div>';
      try {
        const resp = file
          ? await fetch('https://api.trace.moe/search', { method: 'POST', body: file })
          : await fetch(`https://api.trace.moe/search?url=${encodeURIComponent(url)}`);
        const data = await resp.json();
        const top = data.result?.[0];
        if (!top) {
          out.innerHTML = '<div class="muted">No matching anime scene found.</div>';
          return;
        }
        out.innerHTML = `
          <div class="cut cut--subtle cut-pad stack-xs">
            <strong>${escapeHtml(top.filename)}</strong>
            <span>Episode ${escapeHtml(top.episode ?? '?')} | Similarity ${(top.similarity * 100).toFixed(1)}%</span>
          </div>
        `;
      } catch (err) {
        out.innerHTML = `<div class="field-error">${err.message}</div>`;
      }
    });
    return;
  }

  if (toolId === 'tiktok-finder') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="intake-bar">
          <input class="input mono" id="t-tt-user" placeholder="@handle">
          <button type="button" class="key key--primary" id="t-tt-run">Lookup</button>
        </div>
        <div id="t-tt-out" class="cut cut--subtle cut-pad muted">Enter a public TikTok handle to inspect profile metadata.</div>
      </div>
    `;
    container.querySelector('#t-tt-run').addEventListener('click', async () => {
      const handle = container.querySelector('#t-tt-user').value.trim().replace(/^@/, '');
      const out = container.querySelector('#t-tt-out');
      if (!handle) return toast('Enter a handle.', 'error');
      out.textContent = 'Querying TikTok profile...';
      try {
        const target = `https://www.tiktok.com/@${handle}`;
        const html = globalThis.VexzhaNative?.httpRequest
          ? (await globalThis.VexzhaNative.httpRequest({ url: target, method: 'GET' })).body
          : await (await fetch(target)).text();
        const followers = /"followerCount":(\d+)/.exec(html)?.[1] || 'unknown';
        const likes = /"heartCount":(\d+)/.exec(html)?.[1] || 'unknown';
        out.textContent = `@${handle} | Followers: ${followers} | Total likes: ${likes}`;
      } catch (err) {
        out.textContent = `Lookup blocked or CORS-restricted in browser (${err.message}). Use Android APK or Cloak-Waguri.`;
      }
    });
    return;
  }

  if (toolId === 'waguri-diagnostics') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="cluster">
          <button type="button" class="key key--primary" id="t-diag-run">Run live probe</button>
          <button type="button" class="key" id="t-diag-copy">Copy report JSON</button>
        </div>
        <pre class="diag-pre" id="t-diag-pre">Click "Run live probe" to check Cloak-Waguri, Companion Server, and scraper bundle integrity.</pre>
      </div>
    `;
    let lastReport = {};
    container.querySelector('#t-diag-run').addEventListener('click', async () => {
      const api = getScrapersApi();
      const waguri = new api.CloakWaguriClient({ baseUrl: settings.waguriUrl });
      const companion = new api.CompanionClient({ baseUrl: settings.companionUrl });
      const [wHealth, cHealth] = await Promise.all([waguri.health(), companion.health()]);
      let bundleMeta = {};
      try { bundleMeta = await (await fetch('./scrapers-version.json')).json(); } catch {}
      lastReport = {
        timestamp: new Date().toISOString(),
        waguri: { url: settings.waguriUrl, ...wHealth },
        companion: { url: settings.companionUrl, ...cHealth },
        scrapers: bundleMeta,
        nativeBridge: Boolean(globalThis.VexzhaNative)
      };
      container.querySelector('#t-diag-pre').textContent = JSON.stringify(lastReport, null, 2);
    });
    container.querySelector('#t-diag-copy').addEventListener('click', async () => {
      await navigator.clipboard?.writeText(JSON.stringify(lastReport, null, 2));
      toast('Diagnostic JSON copied.', 'success');
    });
  }
}
