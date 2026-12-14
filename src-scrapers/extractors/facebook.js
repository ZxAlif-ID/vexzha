import { buildErrorResult, buildMediaResult, decodeHtmlEntities } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

export function parseFacebookHtml(html, sourceUrl) {
  const hd = /"playable_url_quality_hd"\s*:\s*"([^"]+)"/.exec(html) || /"browser_native_hd_url"\s*:\s*"([^"]+)"/.exec(html);
  const sd = /"playable_url"\s*:\s*"([^"]+)"/.exec(html) || /"browser_native_sd_url"\s*:\s*"([^"]+)"/.exec(html);
  const ogVid = /<meta\s+property="og:video(?::url)?"\s+content="([^"]+)"/i.exec(html);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(html);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(html);

  const unesc = (s) => s.replace(/\\\//g, '/').replace(/\\u0025/g, '%').replace(/\\u0026/g, '&');
  const formats = [];
  if (hd) formats.push({ id: 'fb_hd', label: 'HD Video (MP4)', ext: 'mp4', quality: 'HD', url: unesc(hd[1]), hasVideo: true, hasAudio: true });
  if (sd) formats.push({ id: 'fb_sd', label: 'SD Video (MP4)', ext: 'mp4', quality: 'SD', url: unesc(sd[1]), hasVideo: true, hasAudio: true });
  if (!formats.length && ogVid) formats.push({ id: 'fb_og_vid', label: 'Video (MP4)', ext: 'mp4', quality: 'MP4', url: decodeHtmlEntities(ogVid[1]), hasVideo: true, hasAudio: true });
  if (!formats.length && ogImg) formats.push({ id: 'fb_og_img', label: 'Photo (JPG)', ext: 'jpg', quality: 'Original', url: decodeHtmlEntities(ogImg[1]), hasVideo: false, hasAudio: false });

  if (!formats.length) return null;

  return buildMediaResult({
    engine: 'facebook_direct',
    platform: 'Facebook',
    platformKey: 'facebook',
    contentType: formats[0].hasVideo ? 'video' : 'image',
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Facebook Media',
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '',
    items: [{ index: 0, type: formats[0].hasVideo ? 'video' : 'image', url: formats[0].url, thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '', ext: formats[0].ext }],
    formats,
    sourceUrl
  });
}

export async function extractFacebook(url, ctx) {
  const target = url.includes('fb.watch') ? await ctx.resolveRedirects(url) : url;
  let res = await ctx.fetchText(target);
  let parsed = parseFacebookHtml(res.body, target);
  if (!parsed && isWafChallenge(res.status, res.headers, res.body) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(target, { mode: 'auto', captureContent: true });
    if (w.ok && w.html) parsed = parseFacebookHtml(w.html, target);
  }
  return parsed || buildErrorResult(target, 'Facebook post requires login cookies or Companion fallback', { platform: 'Facebook', platformKey: 'facebook' });
}
