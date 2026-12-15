import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

export function parseAdultHtml(html, sourceUrl, key) {
  const formats = [];
  const items = [];
  const ogTitle = /<meta\s+(?:property="og:title"|name="title")\s+content="([^"]+)"/i.exec(html);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(html);
  const title = ogTitle ? decodeHtmlEntities(ogTitle[1]) : `${key} Media`;
  const thumb = ogImg ? decodeHtmlEntities(ogImg[1]) : '';

  if (key === 'pornhub') {
    const defs = extractBalancedJson(html, /"mediaDefinitions"\s*:\s*/);
    if (Array.isArray(defs)) {
      for (const d of defs) {
        if (d.videoUrl && d.format !== 'hls') {
          formats.push({
            id: `ph_${d.quality || formats.length}`,
            label: `MP4 ${d.quality || 'HD'}`,
            ext: 'mp4',
            quality: String(d.quality || 'HD'),
            url: d.videoUrl,
            hasVideo: true,
            hasAudio: true
          });
        } else if (d.videoUrl) {
          formats.push({
            id: `ph_hls_${formats.length}`,
            label: `HLS ${d.quality || 'Adaptive'}`,
            ext: 'm3u8',
            quality: String(d.quality || 'Adaptive'),
            url: d.videoUrl,
            hasVideo: true,
            hasAudio: true,
            isHls: true
          });
        }
      }
    }
  }

  if (key === 'xvideos' || key === 'xnxx') {
    const high = /html5player\.setVideoUrlHigh\(['"]([^'"]+)['"]\)/.exec(html);
    const low = /html5player\.setVideoUrlLow\(['"]([^'"]+)['"]\)/.exec(html);
    const hls = /html5player\.setVideoHLS\(['"]([^'"]+)['"]\)/.exec(html);
    if (high) formats.push({ id: 'xv_high', label: 'Video HD (MP4)', ext: 'mp4', quality: 'HD', url: high[1], hasVideo: true, hasAudio: true });
    if (hls) formats.push({ id: 'xv_hls', label: 'HLS Stream (.m3u8)', ext: 'm3u8', quality: 'Adaptive', url: hls[1], hasVideo: true, hasAudio: true, isHls: true });
    if (low) formats.push({ id: 'xv_low', label: 'Video SD (MP4)', ext: 'mp4', quality: 'SD', url: low[1], hasVideo: true, hasAudio: true });
  }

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

  if (!formats.length) {
    for (const m of html.matchAll(/https?:\/\/[^"'\s<>]+\.(?:mp4|m3u8)(?:\?[^"'\s<>]*)?/gi)) {
      const u = decodeHtmlEntities(m[0].replace(/\\\//g, '/'));
      const isHls = u.toLowerCase().includes('.m3u8');
      if (!formats.some((f) => f.url === u)) {
        formats.push({
          id: `${key}_${formats.length}`,
          label: isHls ? `HLS Stream ${formats.length + 1}` : `Video MP4 ${formats.length + 1}`,
          ext: isHls ? 'm3u8' : 'mp4',
          quality: isHls ? 'Adaptive' : 'HD',
          url: u,
          hasVideo: true,
          hasAudio: true,
          isHls
        });
      }
      if (formats.length >= 6) break;
    }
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
          warnings: [`Gallery has ${meta.filecount || '?'} pages; use Live Sniffer or Companion gallery-dl for full page batch.`]
        });
      }
    }
  }

  const res = await ctx.fetchText(url, { headers: { Cookie: ctx.cookies || '' } });
  let parsed = parseAdultHtml(res.body, url, key);

  if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(url, { mode: 'auto', fallbackType: 'cloudflare', captureContent: true });
    if (w.ok && w.html) parsed = parseAdultHtml(w.html, url, key);
  }

  return parsed || buildErrorResult(url, `No downloadable media streams found on ${key}; try Live Sniffer.`, {
    platform: key,
    platformKey: key,
    isAdult: true
  });
}
