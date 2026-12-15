import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';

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

  if (key === 'twitch') {
    const clipM = /(?:clips\.twitch\.tv\/|twitch\.tv\/[^/]+\/clip\/)([a-zA-Z0-9_-]+)/.exec(url);
    if (clipM) {
      const gql = await ctx.fetchJson('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'application/json' },
        body: JSON.stringify([{
          operationName: 'VideoAccessToken_Clip',
          variables: { slug: clipM[1] },
          extensions: { persistedQuery: { version: 1, sha256Hash: '36b89d2507fce29e5ca551df756d27c1cfe079e2609642b4390aa4c35796eb11' } }
        }])
      });
      const clip = Array.isArray(gql.data) ? gql.data[0]?.data?.clip : null;
      const quals = clip?.videoQualities || [];
      const token = clip?.playbackAccessToken;
      if (quals.length && token) {
        const formats = quals.map((q) => ({
          id: `tw_${q.quality}`,
          label: `Clip ${q.quality}p (${q.frameRate || 60}fps)`,
          ext: 'mp4',
          quality: `${q.quality}p`,
          url: `${q.sourceURL}?sig=${encodeURIComponent(token.signature)}&token=${encodeURIComponent(token.value)}`,
          hasVideo: true,
          hasAudio: true
        }));
        return buildMediaResult({
          engine: 'twitch_gql',
          platform: 'Twitch',
          platformKey: 'twitch',
          contentType: 'video',
          title: `Twitch Clip ${clipM[1]}`,
          formats,
          items: [{ index: 0, type: 'video', url: formats[0].url, ext: 'mp4' }],
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'kick') {
    const clipM = /kick\.com\/[^/]+\/clips\/(clip_[a-zA-Z0-9]+)/.exec(url);
    if (clipM) {
      const api = await ctx.fetchJson(`https://kick.com/api/v2/clips/${clipM[1]}`);
      const c = api.data?.clip;
      if (c?.clip_url || c?.video_url) {
        const u = c.clip_url || c.video_url;
        return buildMediaResult({
          engine: 'kick_api',
          platform: 'Kick',
          platformKey: 'kick',
          contentType: 'video',
          title: c.title || `Kick Clip ${clipM[1]}`,
          author: c.creator?.username || '',
          thumbnail: c.thumbnail_url || '',
          duration: Number(c.duration) || 0,
          formats: [{ id: 'kick_hls', label: 'Clip Stream', ext: u.includes('.m3u8') ? 'm3u8' : 'mp4', quality: 'HD', url: u, hasVideo: true, hasAudio: true, isHls: u.includes('.m3u8') }],
          items: [{ index: 0, type: 'video', url: u, thumbnail: c.thumbnail_url || '', ext: u.includes('.m3u8') ? 'm3u8' : 'mp4' }],
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'flickr') {
    const oe = await ctx.fetchJson(`https://www.flickr.com/services/oembed/?format=json&url=${encodeURIComponent(url)}`);
    const photoUrl = oe.data?.url || oe.data?.thumbnail_url;
    if (photoUrl) {
      return buildMediaResult({
        engine: 'flickr_oembed',
        platform: 'Flickr',
        platformKey: 'flickr',
        contentType: 'image',
        title: oe.data.title || 'Flickr Photo',
        author: oe.data.author_name || '',
        thumbnail: oe.data.thumbnail_url || photoUrl,
        items: [{ index: 0, type: 'image', url: photoUrl, thumbnail: oe.data.thumbnail_url || photoUrl, ext: 'jpg' }],
        formats: [{ id: 'fl_orig', label: `Photo (${oe.data.width || ''}x${oe.data.height || ''})`, ext: 'jpg', quality: 'High', url: photoUrl, hasVideo: false, hasAudio: false }],
        sourceUrl: url
      });
    }
  }

  if (key === 'snapchat') {
    const page = await ctx.fetchText(url);
    const nextData = extractBalancedJson(page.body, /<script id="__NEXT_DATA__"[^>]*>/);
    const props = nextData?.props?.pageProps;
    const vid = props?.story?.snapList?.[0]?.snapUrls?.mediaUrl || props?.videoMetadata?.contentUrl;
    if (vid) {
      return buildMediaResult({
        engine: 'snapchat_next',
        platform: 'Snapchat',
        platformKey: 'snapchat',
        contentType: 'video',
        title: props?.videoMetadata?.name || 'Snapchat Spotlight',
        thumbnail: props?.videoMetadata?.thumbnailUrl || '',
        formats: [{ id: 'sc_mp4', label: 'Spotlight MP4', ext: 'mp4', quality: 'HD', url: vid, hasVideo: true, hasAudio: true }],
        items: [{ index: 0, type: 'video', url: vid, ext: 'mp4' }],
        sourceUrl: url
      });
    }
  }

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
  return buildErrorResult(url, `No stream extracted for ${key}; open Live Sniffer for active playback capture.`, { platform: key, platformKey: key });
}
