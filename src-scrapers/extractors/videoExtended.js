import { buildErrorResult, buildMediaResult, decodeHtmlEntities } from '../core/normalize.js';

export async function extractVideoExtended(url, ctx, key) {
  if (key === 'vimeo') {
    const idM = /vimeo\.com\/(?:video\/)?(\d+)/.exec(url);
    if (idM) {
      const cfg = await ctx.fetchJson(`https://player.vimeo.com/video/${idM[1]}/config`);
      const files = cfg.data?.request?.files?.progressive || [];
      const hls = cfg.data?.request?.files?.hls?.cdns;
      const formats = files.map((f) => ({
        id: `vimeo_${f.quality || f.height}`,
        label: `Video ${f.quality || `${f.height}p`} (MP4)`,
        ext: 'mp4',
        quality: f.quality || `${f.height}p`,
        url: f.url,
        hasVideo: true,
        hasAudio: true
      }));
      if (hls) {
        const def = hls[cfg.data.request.files.hls.default_cdn] || Object.values(hls)[0];
        if (def?.url) formats.push({ id: 'vimeo_hls', label: 'HLS Stream (.m3u8)', ext: 'm3u8', quality: 'Adaptive', url: def.url, hasVideo: true, hasAudio: true, isHls: true });
      }
      if (formats.length) {
        return buildMediaResult({
          engine: 'vimeo_config',
          platform: 'Vimeo',
          platformKey: 'vimeo',
          contentType: 'video',
          title: cfg.data?.video?.title || `Vimeo #${idM[1]}`,
          author: cfg.data?.video?.owner?.name || '',
          thumbnail: cfg.data?.video?.thumbs?.['1280'] || cfg.data?.video?.thumbs?.base || '',
          duration: Number(cfg.data?.video?.duration) || 0,
          formats,
          items: [{ index: 0, type: 'video', url: formats[0].url, ext: formats[0].ext }],
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'dailymotion') {
    const dm = /dailymotion\.com\/video\/([a-zA-Z0-9]+)|dai\.ly\/([a-zA-Z0-9]+)/.exec(url);
    const id = dm?.[1] || dm?.[2];
    if (id) {
      const meta = await ctx.fetchJson(`https://www.dailymotion.com/player/metadata/video/${id}`);
      const hls = meta.data?.qualities?.auto?.[0]?.url;
      if (hls) {
        return buildMediaResult({
          engine: 'dailymotion_meta',
          platform: 'Dailymotion',
          platformKey: 'dailymotion',
          contentType: 'video',
          title: meta.data.title || `Dailymotion ${id}`,
          author: meta.data.owner?.screenname || '',
          thumbnail: meta.data.posters?.['720'] || meta.data.poster_url || '',
          duration: Number(meta.data.duration) || 0,
          formats: [{ id: 'dm_hls', label: 'HLS Stream (.m3u8)', ext: 'm3u8', quality: 'Adaptive', url: hls, hasVideo: true, hasAudio: true, isHls: true }],
          items: [{ index: 0, type: 'video', url: hls, ext: 'm3u8' }],
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'streamable') {
    const sm = /streamable\.com\/(?:e\/)?([a-zA-Z0-9]+)/.exec(url);
    if (sm) {
      const api = await ctx.fetchJson(`https://api.streamable.com/videos/${sm[1]}`);
      const files = api.data?.files || {};
      const formats = Object.entries(files).map(([name, info]) => ({
        id: `st_${name}`,
        label: `Video ${name.toUpperCase()}`,
        ext: 'mp4',
        quality: `${info.height || ''}p`.replace(/^p$/, name),
        url: info.url?.startsWith('//') ? 'https:' + info.url : info.url,
        hasVideo: true,
        hasAudio: true
      })).filter((f) => f.url);
      if (formats.length) {
        return buildMediaResult({
          engine: 'streamable_api',
          platform: 'Streamable',
          platformKey: 'streamable',
          contentType: 'video',
          title: api.data.title || `Streamable ${sm[1]}`,
          thumbnail: api.data.thumbnail_url ? (api.data.thumbnail_url.startsWith('//') ? 'https:' + api.data.thumbnail_url : api.data.thumbnail_url) : '',
          formats,
          items: [{ index: 0, type: 'video', url: formats[0].url, ext: 'mp4' }],
          sourceUrl: url
        });
      }
    }
  }

  // Rumble, Odysee, Twitch Clips, NicoNico, Tumblr OpenGraph/JSON fallback
  const page = await ctx.fetchText(url);
  const mp4 = /"(https:\/\/[^"\\]+\.mp4(?:\?[^"\\]*)?)"/.exec(page.body);
  const m3u8 = /"(https:\/\/[^"\\]+\.m3u8(?:\?[^"\\]*)?)"/.exec(page.body);
  const ogVid = /<meta\s+property="og:video(?::url)?"\s+content="([^"]+)"/i.exec(page.body);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(page.body);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);

  const formats = [];
  if (mp4) formats.push({ id: `${key}_mp4`, label: 'Video MP4', ext: 'mp4', quality: 'HD', url: mp4[1].replace(/\\\//g, '/'), hasVideo: true, hasAudio: true });
  if (m3u8) formats.push({ id: `${key}_hls`, label: 'HLS Stream (.m3u8)', ext: 'm3u8', quality: 'Adaptive', url: m3u8[1].replace(/\\\//g, '/'), hasVideo: true, hasAudio: true, isHls: true });
  if (!formats.length && ogVid) formats.push({ id: `${key}_og`, label: 'Video Stream', ext: 'mp4', quality: 'Direct', url: decodeHtmlEntities(ogVid[1]), hasVideo: true, hasAudio: true });

  if (formats.length) {
    return buildMediaResult({
      engine: `${key}_direct`,
      platform: key.charAt(0).toUpperCase() + key.slice(1),
      platformKey: key,
      contentType: 'video',
      title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : `${key} Video`,
      thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '',
      formats,
      items: [{ index: 0, type: 'video', url: formats[0].url, ext: formats[0].ext }],
      sourceUrl: url
    });
  }
  return buildErrorResult(url, `No stream extracted for ${key}`, { platform: key, platformKey: key });
}
