import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

export function isPinterestProfileUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('pin.it')) return false;
    const p = u.pathname.replace(/\/+$/, '');
    if (!p || p === '/' || /^\/(?:pin|search|ideas|today)\b/i.test(p)) return false;
    return /^\/[A-Za-z0-9._-]+(?:\/_?(?:pins|saved|created|boards|[A-Za-z0-9_-]+))?$/.test(p);
  } catch {
    return false;
  }
}

export async function extractPinterestProfile(url, opts = {}, ctx = {}) {
  const target = url.includes('pin.it') ? await ctx.resolveRedirects(url) : url;
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;
  const handle = new URL(target).pathname.split('/').filter(Boolean)[0] || 'pinterest';

  const res = await ctx.fetchText(target);
  const imgMatches = [...(res.body || '').matchAll(/https:\/\/i\.pinimg\.com\/(?:originals|736x|564x)\/([a-zA-Z0-9/_-]+\.(?:jpg|jpeg|png|webp))/gi)];
  const seen = new Set();
  const mapped = [];
  for (const m of imgMatches) {
    const orig = `https://i.pinimg.com/originals/${m[1]}`;
    if (seen.has(orig)) continue;
    seen.add(orig);
    mapped.push({
      id: String(mapped.length),
      url: orig,
      title: `Pin ${mapped.length + 1}`,
      thumbnail: orig,
      duration: 0,
      mediaType: 'image',
      downloadUrl: orig,
      stats: {}
    });
  }

  const sliced = mapped.slice(offset, offset + pageSize);
  const hasMore = offset + pageSize < mapped.length;
  return buildProfileFeedResult({
    engine: sliced.length ? 'pinterest_profile_direct' : 'pinterest_profile_gated',
    platform: 'Pinterest',
    platformKey: 'pinterest',
    url: target,
    title: `@${handle}`,
    author: handle,
    handle: `@${handle}`,
    page,
    pageSize,
    hasMore,
    nextCursor: hasMore ? String(offset + pageSize) : null,
    items: sliced,
    needsCookies: sliced.length === 0,
    engineFallback: 'gallery-dl',
    warnings: sliced.length ? [] : ['Pinterest profile/board feed requires Cookie Profile sign-in or gallery-dl.']
  });
}

export function parsePinterestHtml(html, sourceUrl) {
  const items = [];
  const formats = [];

  // Parse __PWS_DATA__ or __PWS_INITIAL_PROPS__ JSON for Pins, Idea Pins (multi-page carousels), Videos, and Boards
  const pws =
    extractBalancedJson(html, /<script[^>]+id="__PWS_INITIAL_PROPS__"[^>]*>/i) ||
    extractBalancedJson(html, /<script[^>]+id="__PWS_DATA__"[^>]*>/i);

  if (pws) {
    const jsonText = JSON.stringify(pws);
    // Multi-slide Idea / Story Pin pages
    const pageMatches = [...jsonText.matchAll(/"url":"(https:\/\/i\.pinimg\.com\/originals\/[^"]+|https:\/\/v1\.pinimg\.com\/videos\/[^"]+\.mp4)"/g)];
    const seen = new Set();
    for (const m of pageMatches) {
      const u = m[1];
      if (seen.has(u)) continue;
      seen.add(u);
      const isVid = u.endsWith('.mp4');
      items.push({ index: items.length, type: isVid ? 'video' : 'image', url: u, thumbnail: u, ext: isVid ? 'mp4' : 'jpg', title: `Pin media ${items.length + 1}` });
      formats.push({
        id: `pin_${formats.length}`,
        label: isVid ? `Video MP4 ${formats.length + 1}` : `Original Image ${formats.length + 1}`,
        ext: isVid ? 'mp4' : 'jpg',
        quality: 'Original',
        url: u,
        hasVideo: isVid,
        hasAudio: isVid
      });
    }
  }

  // Fallback high-res pinimg or video extraction directly from HTML
  if (!formats.length) {
    const vidMatch = /"(https:\/\/v1\.pinimg\.com\/videos\/[^"]+\.(?:mp4|m3u8))"/i.exec(html);
    if (vidMatch) {
      const vUrl = vidMatch[1].replace(/\\u002F/g, '/');
      const isHls = vUrl.endsWith('.m3u8');
      items.push({ index: 0, type: 'video', url: vUrl, thumbnail: '', ext: isHls ? 'm3u8' : 'mp4' });
      formats.push({ id: 'pin_vid', label: isHls ? 'Video HLS' : 'Video MP4', ext: isHls ? 'm3u8' : 'mp4', quality: 'HD', url: vUrl, hasVideo: true, hasAudio: true, isHls });
    }

    const imgMatches = [...html.matchAll(/https:\/\/i\.pinimg\.com\/(?:originals|736x)\/[a-zA-Z0-9/_-]+\.(?:jpg|jpeg|png|webp)/gi)];
    const seenImg = new Set();
    for (const m of imgMatches.slice(0, 24)) {
      const orig = m[0].replace('/736x/', '/originals/');
      if (seenImg.has(orig)) continue;
      seenImg.add(orig);
      items.push({ index: items.length, type: 'image', url: orig, thumbnail: orig, ext: orig.split('.').pop().toLowerCase() });
      formats.push({
        id: `pin_img_${formats.length}`,
        label: `Image ${formats.length + 1} (Original)`,
        ext: orig.split('.').pop().toLowerCase(),
        quality: 'Original',
        url: orig,
        hasVideo: false,
        hasAudio: false
      });
    }
  }

  if (!formats.length) return null;

  const ogTitle = /<meta\s+(?:property="og:title"|name="twitter:title")\s+content="([^"]+)"/i.exec(html);
  const ogDesc = /<meta\s+(?:property="og:description"|name="description")\s+content="([^"]+)"/i.exec(html);

  return buildMediaResult({
    engine: 'pinterest_direct',
    platform: 'Pinterest',
    platformKey: 'pinterest',
    contentType: items.length > 1 ? 'carousel' : items[0].type,
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Pinterest Pin',
    caption: ogDesc ? decodeHtmlEntities(ogDesc[1]) : '',
    thumbnail: items.find((i) => i.type === 'image')?.url || items[0]?.thumbnail || '',
    items,
    formats,
    sourceUrl
  });
}

export async function extractPinterest(url, ctx) {
  const target = url.includes('pin.it') ? await ctx.resolveRedirects(url) : url;
  if (isPinterestProfileUrl(target)) {
    return extractPinterestProfile(target, { page: 1, pageSize: 8 }, ctx);
  }
  let res = await ctx.fetchText(target);
  let parsed = parsePinterestHtml(res.body, target);

  if (!parsed && isWafChallenge(res.status, res.headers, res.body) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(target, { mode: 'auto', captureContent: true });
    if (w.ok && w.html) parsed = parsePinterestHtml(w.html, target);
  }
  if (parsed) return parsed;

  return buildErrorResult(target, 'Pinterest pin or board could not be extracted', {
    platform: 'Pinterest',
    platformKey: 'pinterest',
    needsCookies: true,
    engineFallback: 'gallery-dl'
  });
}
