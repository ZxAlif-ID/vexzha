import { buildErrorResult, buildMediaResult, decodeHtmlEntities } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

export function parseThreadsHtml(html, sourceUrl) {
  const items = [];
  const formats = [];
  const seen = new Set();

  const vidMatches = [...html.matchAll(/"video_versions":\[\{"type":\d+,"url":"([^"]+)"/g)];
  for (const m of vidMatches) {
    const vUrl = m[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
    if (seen.has(vUrl)) continue;
    seen.add(vUrl);
    items.push({ index: items.length, type: 'video', url: vUrl, thumbnail: '', ext: 'mp4' });
    formats.push({ id: `th_vid_${formats.length}`, label: `Video MP4 ${formats.length + 1}`, ext: 'mp4', quality: 'HD', url: vUrl, hasVideo: true, hasAudio: true });
  }

  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(html);
  const ogDesc = /<meta\s+property="og:description"\s+content="([^"]+)"/i.exec(html);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(html);

  if (ogImg) {
    const imgUrl = decodeHtmlEntities(ogImg[1]);
    if (!seen.has(imgUrl)) {
      items.push({ index: items.length, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg' });
      if (!formats.length) {
        formats.push({ id: 'th_img', label: 'Image (Original)', ext: 'jpg', quality: 'Original', url: imgUrl, hasVideo: false, hasAudio: false });
      }
    }
  }

  if (!formats.length) return null;

  return buildMediaResult({
    engine: 'threads_direct',
    platform: 'Threads',
    platformKey: 'threads',
    contentType: items.length > 1 ? 'carousel' : items[0].type,
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Threads Post',
    caption: ogDesc ? decodeHtmlEntities(ogDesc[1]) : '',
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '',
    items,
    formats,
    sourceUrl
  });
}

export async function extractThreads(url, ctx) {
  let res = await ctx.fetchText(url);
  let parsed = parseThreadsHtml(res.body, url);
  if (!parsed && isWafChallenge(res.status, res.headers, res.body) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(url, { mode: 'auto', captureContent: true });
    if (w.ok && w.html) parsed = parseThreadsHtml(w.html, url);
  }
  return parsed || buildErrorResult(url, 'Threads post unavailable or gated', { platform: 'Threads', platformKey: 'threads' });
}
