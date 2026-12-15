import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';

async function resolveSoundCloudClientId(html, ctx) {
  const inline = /client_id=([a-zA-Z0-9]{20,40})/.exec(html);
  if (inline) return inline[1];
  const scripts = [...html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]).slice(-4);
  for (const scriptUrl of scripts.reverse()) {
    const jsRes = await ctx.fetchText(scriptUrl, { timeoutMs: 10000 });
    const cid = /client_id\s*[:=]\s*["']([a-zA-Z0-9]{24,40})["']/.exec(jsRes.body);
    if (cid) return cid[1];
  }
  return '';
}

export async function extractSoundCloud(url, ctx) {
  const target = url.includes('on.soundcloud.com') ? await ctx.resolveRedirects(url) : url;
  const page = await ctx.fetchText(target);
  const hydration = extractBalancedJson(page.body, /window\.__sc_hydration\s*=\s*/);
  const soundObj = Array.isArray(hydration) ? hydration.find((x) => x.hydratable === 'sound')?.data : null;

  const formats = [];
  if (soundObj?.media?.transcodings?.length) {
    const clientId = await resolveSoundCloudClientId(page.body, ctx);
    for (const tc of soundObj.media.transcodings) {
      if (!tc.url) continue;
      const isHls = tc.format?.protocol === 'hls';
      let streamUrl = tc.url;
      if (clientId) {
        const sep = tc.url.includes('?') ? '&' : '?';
        const res = await ctx.fetchJson(`${tc.url}${sep}client_id=${clientId}`);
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
    try { tralbum = JSON.parse(decodeHtmlEntities(rawAttr[1])); } catch { tralbum = null; }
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
  if (thumb) {
    formats.push({ id: 'sp_art', label: 'Cover Art', ext: 'jpg', quality: 'Original', url: thumb, hasVideo: false, hasAudio: false });
  }

  return buildMediaResult({
    engine: 'spotify_oembed',
    platform: 'Spotify',
    platformKey: 'spotify',
    contentType: target.includes('/album/') || target.includes('/playlist/') ? 'playlist' : 'audio',
    title,
    caption: ogDesc ? decodeHtmlEntities(ogDesc[1]) : '',
    thumbnail: thumb,
    items: thumb ? [{ index: 0, type: previewMp3 ? 'audio' : 'image', url: previewMp3?.[1] || thumb, thumbnail: thumb, ext: previewMp3 ? 'mp3' : 'jpg', title }] : [],
    formats,
    sourceUrl: target,
    warnings: previewMp3 ? [] : ['Spotify streams are DRM-protected; preview + cover art extracted. Use Companion audio pipeline or Origin Lens to match full source.']
  });
}

export async function extractAppleMusic(url, ctx) {
  const page = await ctx.fetchText(url);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(page.body);
  const preview = /"(https:\/\/audio-ssl\.itunes\.apple\.com\/[^"]+\.m4a)"/.exec(page.body);

  const formats = [];
  if (preview) formats.push({ id: 'am_preview', label: 'Preview M4A', ext: 'm4a', quality: 'AAC 256', url: preview[1], hasVideo: false, hasAudio: true });
  if (ogImg) formats.push({ id: 'am_art', label: 'Artwork', ext: 'jpg', quality: 'High-Res', url: decodeHtmlEntities(ogImg[1]), hasVideo: false, hasAudio: false });

  return buildMediaResult({
    engine: 'apple_music_meta',
    platform: 'Apple Music',
    platformKey: 'applemusic',
    contentType: url.includes('/album/') || url.includes('/playlist/') ? 'playlist' : 'audio',
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Apple Music Release',
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '',
    formats,
    items: formats.length ? [{ index: 0, type: preview ? 'audio' : 'image', url: formats[0].url, thumbnail: ogImg?.[1] || '', ext: formats[0].ext }] : [],
    sourceUrl: url,
    warnings: preview ? [] : ['Apple Music full tracks are DRM-gated; extracted artwork/metadata only.']
  });
}

export async function extractExtendedAudio(url, ctx, key) {
  if (key === 'vocaroo') {
    const vm = /(?:vocaroo\.com|voca\.ro)\/([a-zA-Z0-9]+)/.exec(url);
    if (vm) {
      const mp3Url = `https://media1.vocaroo.com/mp3/${vm[1]}`;
      return buildMediaResult({
        engine: 'vocaroo_direct',
        platform: 'Vocaroo',
        platformKey: 'vocaroo',
        contentType: 'audio',
        title: `Vocaroo ${vm[1]}`,
        headers: { Referer: 'https://vocaroo.com/' },
        items: [{ index: 0, type: 'audio', url: mp3Url, ext: 'mp3' }],
        formats: [{ id: 'vc_mp3', label: 'Audio (MP3)', ext: 'mp3', quality: 'Original', url: mp3Url, hasVideo: false, hasAudio: true }],
        sourceUrl: url
      });
    }
  }

  if (key === 'mixcloud') {
    const page = await ctx.fetchText(url);
    const title = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
    const img = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(page.body);
    const stream = /"(https:\/\/[^"]+\.(?:m4a|mp3|m3u8)[^"]*)"/i.exec(page.body);
    if (stream) {
      const u = stream[1].replace(/\\\//g, '/');
      const isHls = u.includes('.m3u8');
      return buildMediaResult({
        engine: 'mixcloud_direct',
        platform: 'Mixcloud',
        platformKey: 'mixcloud',
        contentType: 'audio',
        title: title ? decodeHtmlEntities(title[1]) : 'Mixcloud Show',
        thumbnail: img ? decodeHtmlEntities(img[1]) : '',
        items: [{ index: 0, type: 'audio', url: u, ext: isHls ? 'm3u8' : 'm4a' }],
        formats: [{ id: 'mc_audio', label: isHls ? 'HLS Audio' : 'Audio M4A', ext: isHls ? 'm3u8' : 'm4a', quality: 'Stream', url: u, hasVideo: false, hasAudio: true, isHls }],
        sourceUrl: url
      });
    }
  }

  if (key === 'audiomack') {
    const m = /audiomack\.com\/([^/]+)\/song\/([^/?#]+)/.exec(url);
    const page = await ctx.fetchText(url);
    const mp3 = /"(https:\/\/[^"]+audiomack\.com[^"]+\.(?:mp3|m4a|m3u8)[^"]*)"/i.exec(page.body);
    const title = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
    const img = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(page.body);
    if (mp3) {
      const u = mp3[1].replace(/\\\//g, '/');
      return buildMediaResult({
        engine: 'audiomack_direct',
        platform: 'Audiomack',
        platformKey: 'audiomack',
        contentType: 'audio',
        title: title ? decodeHtmlEntities(title[1]) : (m ? `${m[1]} - ${m[2]}` : 'Audiomack Track'),
        thumbnail: img ? decodeHtmlEntities(img[1]) : '',
        items: [{ index: 0, type: 'audio', url: u, ext: u.includes('.m3u8') ? 'm3u8' : 'mp3' }],
        formats: [{ id: 'amk_audio', label: 'Audio Stream', ext: u.includes('.m3u8') ? 'm3u8' : 'mp3', quality: 'Stream', url: u, hasVideo: false, hasAudio: true, isHls: u.includes('.m3u8') }],
        sourceUrl: url
      });
    }
  }

  return buildErrorResult(url, `${key} audio stream requires Live Sniffer or Companion`, { platform: key, platformKey: key });
}
