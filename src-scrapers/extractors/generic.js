import { buildErrorResult, buildMediaResult, decodeHtmlEntities, parseUrlHost } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

const DIRECT_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|mp3|m4a|flac|wav|ogg|opus|m3u8|mpd|jpg|jpeg|png|webp|gif|pdf)(?:[?#].*)?$/i;

export function parseGenericHtml(html, sourceUrl) {
  const host = parseUrlHost(sourceUrl) || 'web';
  const formats = [];
  const items = [];
  const seen = new Set();

  const addFormat = (rawUrl, kind, label) => {
    const u = decodeHtmlEntities(String(rawUrl || '').replace(/\\\//g, '/').trim());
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
      quality: isHls ? 'HLS' : 'Direct',
      url: u,
      hasVideo: isVid,
      hasAudio: isVid || isAud,
      isHls,
      isDash
    });
  };

  // 1. JSON-LD VideoObject / AudioObject / ImageObject
  for (const m of html.matchAll(/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const obj = JSON.parse(m[1]);
      const list = Array.isArray(obj) ? obj : [obj];
      for (const entry of list) {
        if (entry?.contentUrl) addFormat(entry.contentUrl, entry['@type'] === 'AudioObject' ? 'audio' : 'video', 'JSON-LD Media');
      }
    } catch {}
  }

  // 2. OpenGraph video / audio tags
  for (const m of html.matchAll(/<meta\s+(?:property|name)="og:video(?::url|:secure_url)?"\s+content="([^"]+)"/gi)) {
    addFormat(m[1], 'video', 'OpenGraph Video');
  }
  for (const m of html.matchAll(/<meta\s+(?:property|name)="og:audio(?::url)?"\s+content="([^"]+)"/gi)) {
    addFormat(m[1], 'audio', 'OpenGraph Audio');
  }

  // 3. HTML5 <video>, <audio>, <source> tags
  for (const m of html.matchAll(/<(?:video|source)[^>]+src="([^"]+)"/gi)) {
    addFormat(m[1], 'video', 'HTML5 Video');
  }
  for (const m of html.matchAll(/<audio[^>]+src="([^"]+)"/gi)) {
    addFormat(m[1], 'audio', 'HTML5 Audio');
  }

  // 4. Inline stream URL scan (.m3u8, .mpd, .mp4, .mp3)
  for (const m of html.matchAll(/https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mpd|mp4|webm|mp3|m4a)(?:\?[^"'\s<>\\]*)?/gi)) {
    const u = m[0];
    const kind = /\.(mp3|m4a)/i.test(u) ? 'audio' : 'video';
    addFormat(u, kind, u.includes('.m3u8') ? 'HLS Stream (.m3u8)' : 'Discovered Stream');
    if (formats.length >= 12) break;
  }

  // 5. Fallback OpenGraph Image if no video/audio found
  const ogImg = /<meta\s+(?:property|name)="og:image"\s+content="([^"]+)"/i.exec(html);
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

  let res = await ctx.fetchText(url, { headers: { Cookie: ctx.cookies || '' } });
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

  if (parsed) return parsed;
  return buildErrorResult(url, 'No direct stream found; try Media Sniffer or Companion Server', { platform: parseUrlHost(url) || 'Web', platformKey: 'generic' });
}
