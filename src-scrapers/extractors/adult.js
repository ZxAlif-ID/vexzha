import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

const STANDARD_AGE_COOKIES = 'age_verified=1; accessAgeDisclaimerPH=1; platform=pc; has_visited=1; over18=1';

function unescapeUrl(raw) {
  return decodeHtmlEntities(
    String(raw || '')
      .replace(/\\\//g, '/')
      .replace(/\\u002F/gi, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/\\u003D/gi, '=')
      .trim()
  );
}

function addCandidate(formats, seen, rawUrl, label, quality, isHlsHint = false) {
  const u = unescapeUrl(rawUrl);
  if (!u || !/^https?:\/\//i.test(u) || seen.has(u)) return;
  seen.add(u);
  const isHls = isHlsHint || /\.m3u8(?:[?#]|$)/i.test(u);
  const isDash = /\.mpd(?:[?#]|$)/i.test(u);
  const ext = isHls ? 'm3u8' : (isDash ? 'mpd' : 'mp4');
  formats.push({
    id: `ad_${formats.length}`,
    label: label || (isHls ? `HLS ${quality || 'Adaptive'}` : `MP4 ${quality || 'HD'}`),
    ext,
    quality: String(quality || (isHls ? 'Adaptive' : 'HD')),
    url: u,
    hasVideo: true,
    hasAudio: true,
    isHls,
    isDash
  });
}

function scanObjectForStreams(obj, formats, seen, prefix = '') {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) scanObjectForStreams(item, formats, seen, prefix);
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && /^https?:\/\//i.test(unescapeUrl(v))) {
      const cleaned = unescapeUrl(v);
      if (/\.(?:mp4|m3u8|mpd|webm)(?:[?#]|$)/i.test(cleaned) || /video_url|quality_|hls|src|url/i.test(k)) {
        if (/\.(?:mp4|m3u8|mpd|webm)(?:[?#]|$)/i.test(cleaned) || cleaned.includes('m3u8')) {
          const qMatch = /(\d{3,4}p?)/i.exec(k);
          const q = qMatch ? (qMatch[1].endsWith('p') ? qMatch[1] : `${qMatch[1]}p`) : (k.includes('hls') ? 'Adaptive' : 'HD');
          addCandidate(formats, seen, cleaned, `${prefix}${q}`, q, k.toLowerCase().includes('hls'));
        }
      }
    } else if (v && typeof v === 'object') {
      scanObjectForStreams(v, formats, seen, prefix);
    }
  }
}

export function parseAdultHtml(html, sourceUrl, key) {
  const formats = [];
  const items = [];
  const seen = new Set();
  const ogTitle = /<meta\s+(?:property="og:title"|name="title")\s+content="([^"]+)"/i.exec(html);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(html);
  const title = ogTitle ? decodeHtmlEntities(ogTitle[1]) : `${key} Media`;
  const thumb = ogImg ? decodeHtmlEntities(ogImg[1]) : '';

  if (key === 'nhentai') {
    const g = extractBalancedJson(html, /window\._gallery\s*=\s*JSON\.parse\(/);
    const mediaId = g?.media_id;
    const pages = g?.images?.pages || [];
    const extMap = { j: 'jpg', p: 'png', g: 'gif', w: 'webp' };
    if (mediaId && pages.length) {
      pages.forEach((p, idx) => {
        const ext = extMap[p.t] || 'jpg';
        const u = `https://i.nhentai.net/galleries/${mediaId}/${idx + 1}.${ext}`;
        items.push({ index: idx, type: 'image', url: u, thumbnail: u, ext, title: `Page ${idx + 1}` });
        formats.push({ id: `nh_${idx}`, label: `Page ${idx + 1}`, ext, quality: 'Original', url: u, hasVideo: false, hasAudio: false });
      });
      return buildMediaResult({
        engine: 'nhentai_gallery',
        platform: 'nHentai',
        platformKey: 'nhentai',
        contentType: 'carousel',
        isAdult: true,
        title: g.title?.english || g.title?.pretty || `nHentai #${g.id}`,
        thumbnail: items[0]?.url || '',
        items,
        formats,
        sourceUrl
      });
    }
  }

  if (key === 'pornhub') {
    const defs = extractBalancedJson(html, /"mediaDefinitions"\s*:\s*/);
    if (Array.isArray(defs)) {
      for (const d of defs) {
        if (d.videoUrl) {
          const isHls = d.format === 'hls';
          addCandidate(formats, seen, d.videoUrl, isHls ? `HLS ${d.quality || 'Adaptive'}` : `MP4 ${d.quality || 'HD'}`, d.quality || 'HD', isHls);
        }
      }
    }
  }

  if (key === 'xvideos' || key === 'xnxx') {
    const high = /html5player\.setVideoUrlHigh\(['"]([^'"]+)['"]\)/.exec(html);
    const low = /html5player\.setVideoUrlLow\(['"]([^'"]+)['"]\)/.exec(html);
    const hls = /html5player\.setVideoHLS\(['"]([^'"]+)['"]\)/.exec(html);
    if (high) addCandidate(formats, seen, high[1], 'Video HD (MP4)', 'HD');
    if (hls) addCandidate(formats, seen, hls[1], 'HLS Stream (.m3u8)', 'Adaptive', true);
    if (low) addCandidate(formats, seen, low[1], 'Video SD (MP4)', 'SD');
  }

  // flashvars_* / flashvars = { ... }
  const flashvars =
    extractBalancedJson(html, /(?:var\s+|window\.)?flashvars(?:_[a-zA-Z0-9_]+)?\s*=\s*/) ||
    extractBalancedJson(html, /"flashvars"\s*:\s*/);
  if (flashvars) {
    scanObjectForStreams(flashvars, formats, seen, 'FlashVars ');
  }

  // window.initials = { ... } (xHamster xplayerSettings etc.)
  const initials = extractBalancedJson(html, /window\.initials\s*=\s*/);
  if (initials) {
    scanObjectForStreams(initials, formats, seen, 'Initials ');
  }

  // kt_player style config (video_url / video_alt_url / video_alt_url2)
  for (const m of html.matchAll(/(?:video_url|video_alt_url\d*|hls_url)\s*[:=]\s*['"](https?:\/\/[^'"]+|[^'"]*\.m3u8[^'"]*|[^'"]*\.mp4[^'"]*)['"]/gi)) {
    const u = unescapeUrl(m[1]);
    if (/^https?:\/\//i.test(u)) {
      addCandidate(formats, seen, u, '', 'HD', u.toLowerCase().includes('.m3u8'));
    }
  }

  // JSON-LD VideoObject (including escaped slashes)
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const obj = JSON.parse(m[1]);
      const list = Array.isArray(obj) ? obj : [obj];
      for (const entry of list) {
        if (entry?.contentUrl) addCandidate(formats, seen, entry.contentUrl, 'JSON-LD Video', 'HD');
      }
    } catch {
      const cu = /"contentUrl"\s*:\s*"([^"]+)"/.exec(m[1]);
      if (cu) addCandidate(formats, seen, cu[1], 'JSON-LD Video', 'HD');
    }
  }

  // HTML5 <video> / <source> tags
  for (const m of html.matchAll(/<(?:video|source)[^>]+(?:src|data-src)=["']([^"']+)["']/gi)) {
    addCandidate(formats, seen, m[1], 'HTML5 Stream', 'HD');
  }

  // Fallback raw/escaped mp4 & m3u8 URLs
  for (const m of html.matchAll(/https?(?::\\\/\\\/|:\/\/)(?:[^"'\s<>\\]|\\\/)+\.(?:mp4|m3u8)(?:\?(?:[^"'\s<>\\]|\\u0026|\\\/)*)?/gi)) {
    addCandidate(formats, seen, m[0], '', 'HD');
    if (formats.length >= 10) break;
  }

  if (!formats.length) return null;

  return buildMediaResult({
    engine: `${key}_direct`,
    platform: key.charAt(0).toUpperCase() + key.slice(1),
    platformKey: key,
    contentType: 'video',
    isAdult: true,
    title,
    thumbnail: thumb,
    items: [{ index: 0, type: 'video', url: formats[0].url, thumbnail: thumb, ext: formats[0].ext }],
    formats,
    sourceUrl
  });
}

function mergeAgeCookies(existingCookie) {
  const base = String(existingCookie || '').trim();
  if (!base) return STANDARD_AGE_COOKIES;
  return `${STANDARD_AGE_COOKIES}; ${base}`;
}

export async function extractAdult(url, ctx, key) {
  if (!ctx.allowAdult) {
    return buildErrorResult(url, '18+ domain blocked by local Age Gate. Enable Adult Mode in Settings or pass --adult.', {
      platform: key,
      platformKey: key,
      isAdult: true,
      code: 'ADULT_GATE_REQUIRED'
    });
  }

  if (key === 'ehentai') {
    const gm = /e[-x]hentai\.org\/g\/(\d+)\/([a-f0-9]+)/i.exec(url);
    if (gm) {
      const api = await ctx.fetchJson('https://api.e-hentai.org/api.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'gdata', gidlist: [[Number(gm[1]), gm[2]]], namespace: 1 })
      });
      const meta = api.data?.gmetadata?.[0];
      if (meta && !meta.error) {
        return buildMediaResult({
          engine: 'ehentai_api',
          platform: 'E-Hentai',
          platformKey: 'ehentai',
          contentType: 'image',
          isAdult: true,
          title: decodeHtmlEntities(meta.title || `Gallery #${gm[1]}`),
          author: meta.uploader || '',
          thumbnail: meta.thumb || '',
          items: meta.thumb ? [{ index: 0, type: 'image', url: meta.thumb, thumbnail: meta.thumb, ext: 'jpg', title: 'Cover' }] : [],
          formats: meta.thumb ? [{ id: 'eh_cov', label: `Cover (${meta.filecount || '?'} pages total)`, ext: 'jpg', quality: 'Cover', url: meta.thumb, hasVideo: false, hasAudio: false }] : [],
          sourceUrl: url,
          warnings: [`Gallery has ${meta.filecount || '?'} pages; use Live Sniffer or Native Engine for full page batch.`]
        });
      }
    }
  }

  const userCookies = ctx.getCookiesForUrl ? ctx.getCookiesForUrl(url) : (ctx.cookieHeader || ctx.cookies || '');
  const cookieHeader = mergeAgeCookies(userCookies);
  const res = await ctx.fetchText(url, { headers: { Cookie: cookieHeader } });
  let parsed = parseAdultHtml(res.body, url, key);

  if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(url, { mode: 'auto', fallbackType: 'cloudflare', captureContent: true });
    if (w.ok && w.html) parsed = parseAdultHtml(w.html, url, key);
  }

  return parsed || buildErrorResult(url, `No downloadable media streams found on ${key}; try Auto-Grabber or Native Engine.`, {
    platform: key,
    platformKey: key,
    isAdult: true,
    needsCookies: true,
    engineFallback: 'yt-dlp'
  });
}
