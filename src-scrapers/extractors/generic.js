import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson, parseUrlHost } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

const DIRECT_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|mp3|m4a|flac|wav|ogg|opus|m3u8|mpd|jpg|jpeg|png|webp|gif|pdf)(?:[?#].*)?$/i;

function unescapeGenericUrl(raw) {
  return decodeHtmlEntities(
    String(raw || '')
      .replace(/\\\//g, '/')
      .replace(/\\u002F/gi, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/\\u003D/gi, '=')
      .trim()
  );
}

export function parseHlsMasterVariants(m3u8Text, baseUrl) {
  const lines = String(m3u8Text || '').split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const nextLine = (lines[i + 1] || '').trim();
    if (!nextLine || nextLine.startsWith('#')) continue;
    const resM = /RESOLUTION=\d+x(\d+)/i.exec(line);
    const bwM = /BANDWIDTH=(\d+)/i.exec(line);
    let url = nextLine;
    try {
      url = new URL(nextLine, baseUrl).toString();
    } catch {}
    variants.push({
      url,
      quality: resM ? `${resM[1]}p` : 'HLS',
      bitrate: bwM ? Number(bwM[1]) : 0
    });
  }
  variants.sort((a, b) => (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0) || b.bitrate - a.bitrate);
  return variants;
}

export function parseGenericHtml(html, sourceUrl) {
  const host = parseUrlHost(sourceUrl) || 'web';
  const formats = [];
  const items = [];
  const seen = new Set();

  const addFormat = (rawUrl, kind, label, qualityHint = '') => {
    const u = unescapeGenericUrl(rawUrl);
    if (!u || (!u.startsWith('http://') && !u.startsWith('https://')) || seen.has(u)) return;
    seen.add(u);
    const extMatch = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(u);
    const ext = extMatch ? extMatch[1].toLowerCase() : (kind === 'audio' ? 'mp3' : kind === 'image' ? 'jpg' : 'mp4');
    const isHls = ext === 'm3u8';
    const isDash = ext === 'mpd';
    const isVid = kind === 'video' || isHls || isDash;
    const isAud = kind === 'audio';
    items.push({ index: items.length, type: isVid ? 'video' : (isAud ? 'audio' : 'image'), url: u, thumbnail: isVid || isAud ? '' : u, ext });
    formats.push({
      id: `gen_${formats.length}`,
      label: label || `${ext.toUpperCase()} Stream`,
      ext,
      quality: qualityHint || (isHls ? 'HLS' : 'Direct'),
      url: u,
      hasVideo: isVid,
      hasAudio: isVid || isAud,
      isHls,
      isDash
    });
  };

  // 1. JSON-LD VideoObject / AudioObject / ImageObject (with escaped JSON fallback)
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const obj = JSON.parse(m[1]);
      const list = Array.isArray(obj) ? obj : [obj];
      for (const entry of list) {
        if (entry?.contentUrl) addFormat(entry.contentUrl, entry['@type'] === 'AudioObject' ? 'audio' : 'video', 'JSON-LD Media');
      }
    } catch {
      const cu = /"contentUrl"\s*:\s*"([^"]+)"/.exec(m[1]);
      if (cu) addFormat(cu[1], 'video', 'JSON-LD Media');
    }
  }

  // 2. flashvars / window.initials / kt_player inline configs
  const flashvars =
    extractBalancedJson(html, /(?:var\s+|window\.)?flashvars(?:_[a-zA-Z0-9_]+)?\s*=\s*/) ||
    extractBalancedJson(html, /window\.initials\s*=\s*/);
  if (flashvars && typeof flashvars === 'object') {
    const stack = [flashvars];
    while (stack.length) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      for (const [k, v] of Object.entries(cur)) {
        if (typeof v === 'string' && /^https?(?::\\\/\\\/|:\/\/)/i.test(v)) {
          const cleaned = unescapeGenericUrl(v);
          if (/\.(?:m3u8|mpd|mp4|webm|mp3|m4a)(?:[?#]|$)/i.test(cleaned)) {
            const q = /(\d{3,4}p?)/i.exec(k)?.[1] || '';
            addFormat(cleaned, /\.(mp3|m4a)/i.test(cleaned) ? 'audio' : 'video', q ? `Player (${q})` : 'Player Stream', q);
          }
        } else if (v && typeof v === 'object') {
          stack.push(v);
        }
      }
    }
  }

  for (const m of html.matchAll(/(?:video_url|video_alt_url\d*|hls_url)\s*[:=]\s*['"](https?:\/\/[^'"]+)['"]/gi)) {
    addFormat(m[1], 'video', m[1].includes('.m3u8') ? 'HLS Stream (.m3u8)' : 'Player MP4');
  }

  // 3. OpenGraph video / audio tags
  for (const m of html.matchAll(/<meta\s+(?:property|name)=["']og:video(?::url|:secure_url)?["']\s+content=["']([^"']+)["']/gi)) {
    addFormat(m[1], 'video', 'OpenGraph Video');
  }
  for (const m of html.matchAll(/<meta\s+(?:property|name)=["']og:audio(?::url)?["']\s+content=["']([^"']+)["']/gi)) {
    addFormat(m[1], 'audio', 'OpenGraph Audio');
  }

  // 4. HTML5 <video>, <audio>, <source> tags (single/double quotes + data-src)
  for (const m of html.matchAll(/<(?:video|source)[^>]+(?:src|data-src)=["']([^"']+)["']/gi)) {
    addFormat(m[1], 'video', 'HTML5 Video');
  }
  for (const m of html.matchAll(/<audio[^>]+(?:src|data-src)=["']([^"']+)["']/gi)) {
    addFormat(m[1], 'audio', 'HTML5 Audio');
  }

  // 5. Inline stream URL scan (.m3u8, .mpd, .mp4, .mp3) including escaped slashes
  for (const m of html.matchAll(/https?(?::\\\/\\\/|:\/\/)(?:[^"'\s<>\\]|\\\/)+\.(?:m3u8|mpd|mp4|webm|mp3|m4a)(?:\?(?:[^"'\s<>\\]|\\u0026|\\\/)*)?/gi)) {
    const u = unescapeGenericUrl(m[0]);
    const kind = /\.(mp3|m4a)/i.test(u) ? 'audio' : 'video';
    addFormat(u, kind, u.includes('.m3u8') ? 'HLS Stream (.m3u8)' : 'Discovered Stream');
    if (formats.length >= 12) break;
  }

  // 6. Fallback OpenGraph Image if no video/audio found
  const ogImg = /<meta\s+(?:property|name)=["']og:image["']\s+content=["']([^"']+)["']/i.exec(html);
  if (!formats.length && ogImg) {
    addFormat(ogImg[1], 'image', 'OpenGraph Image');
  }

  if (!formats.length) return null;

  const titleMatch = /<meta\s+(?:property="og:title"|name="title")\s+content="([^"]+)"/i.exec(html) || /<title>([^<]+)<\/title>/i.exec(html);
  return buildMediaResult({
    engine: 'generic_universal',
    platform: host,
    platformKey: 'generic',
    contentType: items.length > 1 && items.every((i) => i.type === 'image') ? 'carousel' : items[0].type,
    title: titleMatch ? decodeHtmlEntities(titleMatch[1]).trim() : `${host} Media`,
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : (items.find((i) => i.type === 'image')?.url || ''),
    items,
    formats,
    sourceUrl
  });
}

export async function extractGeneric(url, ctx) {
  const directExt = DIRECT_EXT_RE.exec(url);
  if (directExt) {
    const ext = directExt[1].toLowerCase();
    const isAud = ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'opus'].includes(ext);
    const isImg = ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext);
    const type = isAud ? 'audio' : (isImg ? 'image' : (ext === 'pdf' ? 'file' : 'video'));
    return buildMediaResult({
      engine: 'direct_url',
      platform: parseUrlHost(url) || 'Direct URL',
      platformKey: 'generic',
      contentType: type,
      title: decodeURIComponent(url.split('/').pop()?.split('?')[0] || `media.${ext}`),
      thumbnail: isImg ? url : '',
      items: [{ index: 0, type, url, ext }],
      formats: [{ id: 'direct', label: `Direct ${ext.toUpperCase()}`, ext, quality: 'Direct', url, hasVideo: type === 'video', hasAudio: type === 'video' || type === 'audio', isHls: ext === 'm3u8', isDash: ext === 'mpd' }],
      sourceUrl: url
    });
  }

  const cookieHeader = ctx.getCookiesForUrl ? ctx.getCookiesForUrl(url) : (ctx.cookieHeader || ctx.cookies || '');
  let res = await ctx.fetchText(url, { headers: cookieHeader ? { Cookie: cookieHeader } : {} });
  let parsed = parseGenericHtml(res.body, url);

  if ((!parsed || isWafChallenge(res.status, res.headers, res.body)) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(url, { mode: 'auto', captureContent: true });
    if (w.ok && w.html) {
      const wParsed = parseGenericHtml(w.html, w.finalUrl || url);
      if (wParsed) {
        wParsed.engine = `waguri+${wParsed.engine}`;
        parsed = wParsed;
      }
    }
  }

  // Expand master HLS playlist variants if first format is a .m3u8 and we have a single stream
  if (parsed && parsed.formats.length === 1 && parsed.formats[0].isHls && typeof ctx.fetchText === 'function') {
    try {
      const hlsRes = await ctx.fetchText(parsed.formats[0].url, { timeoutMs: 6000 });
      if (hlsRes.ok && hlsRes.body && hlsRes.body.includes('#EXT-X-STREAM-INF')) {
        const variants = parseHlsMasterVariants(hlsRes.body, parsed.formats[0].url);
        for (const v of variants.slice(0, 4)) {
          if (!parsed.formats.some((f) => f.url === v.url)) {
            parsed.formats.push({
              id: `gen_hls_${parsed.formats.length}`,
              label: `HLS ${v.quality} (.m3u8)`,
              ext: 'm3u8',
              quality: v.quality,
              bitrate: v.bitrate,
              url: v.url,
              hasVideo: true,
              hasAudio: true,
              isHls: true
            });
          }
        }
      }
    } catch {}
  }

  if (parsed) return parsed;
  return buildErrorResult(url, 'No direct stream found; try Auto-Grabber or Native Engine', {
    platform: parseUrlHost(url) || 'Web',
    platformKey: 'generic',
    needsCookies: Boolean(isWafChallenge(res.status, res.headers, res.body)),
    engineFallback: 'yt-dlp'
  });
}
