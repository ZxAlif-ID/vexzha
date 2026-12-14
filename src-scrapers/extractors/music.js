import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';

export async function extractSoundCloud(url, ctx) {
  const target = url.includes('on.soundcloud.com') ? await ctx.resolveRedirects(url) : url;
  const page = await ctx.fetchText(target);
  const hydration = extractBalancedJson(page.body, /window\.__sc_hydration\s*=\s*/);
  const soundObj = Array.isArray(hydration) ? hydration.find((x) => x.hydratable === 'sound')?.data : null;

  const formats = [];
  if (soundObj?.media?.transcodings?.length) {
    // Attempt dynamic client_id extraction from script tags if needed
    const cidMatch = /client_id=([a-zA-Z0-9]{20,40})/.exec(page.body);
    const clientId = cidMatch ? cidMatch[1] : '';
    for (const tc of soundObj.media.transcodings) {
      if (!tc.url) continue;
      const isHls = tc.format?.protocol === 'hls';
      let streamUrl = tc.url;
      if (clientId) {
        const res = await ctx.fetchJson(`${tc.url}?client_id=${clientId}`);
        if (res.ok && res.data?.url) streamUrl = res.data.url;
      }
      formats.push({
        id: `sc_${tc.preset || formats.length}`,
        label: `Audio (${isHls ? 'HLS' : 'MP3 Progressive'})`,
        ext: isHls ? 'm3u8' : 'mp3',
        quality: tc.preset || 'Audio',
        url: streamUrl,
        hasVideo: false,
        hasAudio: true,
        isHls
      });
    }
  }

  if (soundObj) {
    return buildMediaResult({
      engine: 'soundcloud_hydration',
      platform: 'SoundCloud',
      platformKey: 'soundcloud',
      contentType: 'audio',
      title: soundObj.title || 'SoundCloud Track',
      author: soundObj.user?.username || '',
      thumbnail: (soundObj.artwork_url || soundObj.user?.avatar_url || '').replace('-large', '-t500x500'),
      duration: Math.round((soundObj.duration || 0) / 1000),
      formats,
      items: formats[0] ? [{ index: 0, type: 'audio', url: formats[0].url, ext: formats[0].ext }] : [],
      sourceUrl: target
    });
  }
  return buildErrorResult(target, 'SoundCloud track could not be parsed', { platform: 'SoundCloud', platformKey: 'soundcloud' });
}

export async function extractBandcamp(url, ctx) {
  const res = await ctx.fetchText(url);
  const rawAttr = /data-tralbum="([^"]+)"/i.exec(res.body);
  let tralbum = null;
  if (rawAttr) {
    try {
      tralbum = JSON.parse(decodeHtmlEntities(rawAttr[1]));
    } catch {
      tralbum = null;
    }
  }
  if (!tralbum || !Array.isArray(tralbum.trackinfo)) {
    return buildErrorResult(url, 'Bandcamp tralbum metadata not found', { platform: 'Bandcamp', platformKey: 'bandcamp' });
  }

  const items = [];
  const formats = [];
  const art = tralbum.art_id ? `https://f4.bcbits.com/img/a${tralbum.art_id}_10.jpg` : '';
  tralbum.trackinfo.forEach((tr, idx) => {
    const mp3 = tr.file?.['mp3-128'] || '';
    if (mp3) {
      items.push({ index: idx, type: 'audio', url: mp3, thumbnail: art, ext: 'mp3', title: tr.title, duration: tr.duration || 0 });
      formats.push({ id: `bc_${idx}`, label: `${tr.title || `Track ${idx + 1}`} (MP3 128)`, ext: 'mp3', quality: '128kbps', url: mp3, hasVideo: false, hasAudio: true });
    }
  });

  return buildMediaResult({
    engine: 'bandcamp_tralbum',
    platform: 'Bandcamp',
    platformKey: 'bandcamp',
    contentType: items.length > 1 ? 'playlist' : 'audio',
    title: tralbum.current?.title || 'Bandcamp Release',
    author: tralbum.artist || '',
    thumbnail: art,
    items,
    formats,
    sourceUrl: url
  });
}

export async function extractSpotify(url, ctx) {
  const target = url.includes('/s/') || url.includes('spotify.link') ? await ctx.resolveRedirects(url) : url;
  const oe = await ctx.fetchJson(`https://open.spotify.com/oembed?url=${encodeURIComponent(target)}`);
  const page = await ctx.fetchText(target);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
  const ogDesc = /<meta\s+property="og:description"\s+content="([^"]+)"/i.exec(page.body);
  const previewMp3 = /"(https:\/\/p\.scdn\.co\/mp3-preview\/[^"]+)"/.exec(page.body);

  const title = oe.data?.title || (ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Spotify Audio');
  const thumb = oe.data?.thumbnail_url || '';
  const formats = [];
  if (previewMp3) {
    formats.push({ id: 'sp_preview', label: 'Preview MP3', ext: 'mp3', quality: 'Preview', url: previewMp3[1], hasVideo: false, hasAudio: true });
  }

  return buildMediaResult({
    engine: 'spotify_oembed',
    platform: 'Spotify',
    platformKey: 'spotify',
    contentType: target.includes('/album/') || target.includes('/playlist/') ? 'playlist' : 'audio',
    title,
    caption: ogDesc ? decodeHtmlEntities(ogDesc[1]) : '',
    thumbnail: thumb,
    items: thumb ? [{ index: 0, type: 'audio', url: previewMp3?.[1] || thumb, thumbnail: thumb, ext: previewMp3 ? 'mp3' : 'jpg', title }] : [],
    formats,
    sourceUrl: target,
    warnings: formats.length ? [] : ['Spotify tracks require Companion/audio matching pipeline for full stream resolution.']
  });
}

export async function extractAppleMusic(url, ctx) {
  const page = await ctx.fetchText(url);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(page.body);
  const preview = /"(https:\/\/audio-ssl\.itunes\.apple\.com\/[^"]+\.m4a)"/.exec(page.body);

  const formats = preview
    ? [{ id: 'am_preview', label: 'Preview M4A', ext: 'm4a', quality: 'AAC 256', url: preview[1], hasVideo: false, hasAudio: true }]
    : [];

  return buildMediaResult({
    engine: 'apple_music_meta',
    platform: 'Apple Music',
    platformKey: 'applemusic',
    contentType: url.includes('/album/') || url.includes('/playlist/') ? 'playlist' : 'audio',
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Apple Music Release',
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '',
    formats,
    items: formats.length ? [{ index: 0, type: 'audio', url: formats[0].url, thumbnail: ogImg?.[1] || '', ext: 'm4a' }] : [],
    sourceUrl: url,
    warnings: formats.length ? [] : ['Full Apple Music matching requires Companion Server pipeline.']
  });
}
