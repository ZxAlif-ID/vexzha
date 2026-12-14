import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';

export async function extractBilibili(url, ctx) {
  const target = url.includes('b23.tv') ? await ctx.resolveRedirects(url) : url;
  const res = await ctx.fetchText(target);
  const playinfo = extractBalancedJson(res.body, /window\.__playinfo__\s*=\s*/);
  const ogTitle = /<meta\s+(?:property="og:title"|name="title")\s+content="([^"]+)"/i.exec(res.body);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(res.body);
  const formats = [];

  if (playinfo?.data?.dash) {
    const v = playinfo.data.dash.video?.[0];
    const a = playinfo.data.dash.audio?.[0];
    if (v?.baseUrl) formats.push({ id: 'bili_dash_v', label: `Video DASH (${v.height || 1080}p)`, ext: 'mp4', quality: `${v.height || 1080}p`, url: v.baseUrl, hasVideo: true, hasAudio: false, isDash: true });
    if (a?.baseUrl) formats.push({ id: 'bili_dash_a', label: 'Audio DASH (M4A)', ext: 'm4a', quality: 'Audio', url: a.baseUrl, hasVideo: false, hasAudio: true, isDash: true });
  } else if (playinfo?.data?.durl?.[0]?.url) {
    formats.push({ id: 'bili_mp4', label: 'Video MP4', ext: 'mp4', quality: 'HD', url: playinfo.data.durl[0].url, hasVideo: true, hasAudio: true });
  }

  return buildMediaResult({
    engine: 'bilibili_ssr',
    platform: 'Bilibili',
    platformKey: 'bilibili',
    contentType: 'video',
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Bilibili Video',
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '',
    formats,
    items: formats[0] ? [{ index: 0, type: 'video', url: formats[0].url, thumbnail: ogImg?.[1] || '', ext: 'mp4' }] : [],
    sourceUrl: target
  });
}

export async function extractPixiv(url, ctx) {
  const m = /artworks\/(\d+)/.exec(url);
  if (!m) return buildErrorResult(url, 'Unsupported Pixiv URL (expect /artworks/<id>)', { platform: 'Pixiv', platformKey: 'pixiv' });
  const id = m[1];
  const illust = await ctx.fetchJson(`https://www.pixiv.net/ajax/illust/${id}`);
  const pages = await ctx.fetchJson(`https://www.pixiv.net/ajax/illust/${id}/pages`);

  if (!illust.ok || illust.data?.error) {
    return buildErrorResult(url, illust.data?.message || 'Pixiv API failed', { platform: 'Pixiv', platformKey: 'pixiv' });
  }
  const body = illust.data.body;
  const pageList = pages.ok && Array.isArray(pages.data?.body) ? pages.data.body : [];
  const items = pageList.map((p, idx) => ({
    index: idx,
    type: body.illustType === 2 ? 'ugoira' : 'image',
    url: p.urls?.original || p.urls?.regular || '',
    thumbnail: p.urls?.small || p.urls?.thumb_mini || '',
    ext: (p.urls?.original || 'jpg').split('.').pop(),
    title: `${body.title} #${idx + 1}`
  }));

  const formats = items.map((it, idx) => ({
    id: `pix_${idx}`,
    label: `Page ${idx + 1} (Original)`,
    ext: it.ext,
    quality: 'Original',
    url: it.url,
    headers: { Referer: 'https://www.pixiv.net/' },
    hasVideo: false,
    hasAudio: false
  }));

  return buildMediaResult({
    engine: 'pixiv_ajax',
    platform: 'Pixiv',
    platformKey: 'pixiv',
    contentType: items.length > 1 ? 'carousel' : 'image',
    isAdult: Number(body.xRestrict) > 0,
    title: body.title || `Pixiv #${id}`,
    author: body.userName || '',
    caption: decodeHtmlEntities((body.description || '').replace(/<[^>]+>/g, ' ')),
    thumbnail: items[0]?.thumbnail || '',
    items,
    formats,
    sourceUrl: url
  });
}

export async function extractRedNote(url, ctx) {
  const target = url.includes('xhslink.') ? await ctx.resolveRedirects(url) : url;
  const res = await ctx.fetchText(target);
  const state = extractBalancedJson(res.body, /window\.__INITIAL_STATE__\s*=\s*/);
  const noteMap = state?.note?.noteDetailMap;
  const note = noteMap ? Object.values(noteMap)[0]?.note : null;

  const items = [];
  const formats = [];
  if (note?.video?.media?.stream?.h264?.[0]?.masterUrl) {
    const vUrl = note.video.media.stream.h264[0].masterUrl;
    items.push({ index: 0, type: 'video', url: vUrl, thumbnail: note.imageList?.[0]?.urlDefault || '', ext: 'mp4' });
    formats.push({ id: 'xhs_vid', label: 'Video MP4', ext: 'mp4', quality: 'HD', url: vUrl, hasVideo: true, hasAudio: true });
  }
  for (const img of (note?.imageList || [])) {
    const imgUrl = img.urlDefault || img.infoList?.[0]?.url || '';
    if (imgUrl) {
      items.push({ index: items.length, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg' });
      formats.push({ id: `xhs_img_${items.length}`, label: `Image ${items.length}`, ext: 'jpg', quality: 'Original', url: imgUrl, hasVideo: false, hasAudio: false });
    }
  }
  if (!formats.length) {
    return buildErrorResult(target, 'RedNote media unavailable or cookie-gated', { platform: 'RedNote', platformKey: 'rednote' });
  }
  return buildMediaResult({
    engine: 'rednote_ssr',
    platform: 'RedNote',
    platformKey: 'rednote',
    contentType: items.length > 1 ? 'carousel' : items[0].type,
    title: note?.title || 'RedNote Post',
    author: note?.user?.nickname || '',
    caption: note?.desc || '',
    thumbnail: items[0]?.thumbnail || '',
    items,
    formats,
    sourceUrl: target
  });
}

export async function extractDouyinWeiboTerabox(url, ctx, key) {
  const target = (url.includes('v.douyin.com')) ? await ctx.resolveRedirects(url) : url;
  const res = await ctx.fetchText(target, { mobile: true });

  if (key === 'weibo') {
    const m = /statuses\/(\d+)|detail\/(\d+)|\/(\d{10,})/.exec(target);
    if (m) {
      const id = m[1] || m[2] || m[3];
      const api = await ctx.fetchJson(`https://m.weibo.cn/statuses/show?id=${id}`);
      const st = api.data?.data;
      if (st) {
        const items = [];
        const formats = [];
        const vidUrl = st.page_info?.media_info?.stream_url_hd || st.page_info?.media_info?.stream_url || '';
        if (vidUrl) {
          items.push({ index: 0, type: 'video', url: vidUrl, thumbnail: st.page_info?.page_pic?.url || '', ext: 'mp4' });
          formats.push({ id: 'wb_vid', label: 'Weibo HD MP4', ext: 'mp4', quality: 'HD', url: vidUrl, hasVideo: true, hasAudio: true });
        }
        for (const pic of (st.pics || [])) {
          const pu = pic.large?.url || pic.url;
          if (pu) {
            items.push({ index: items.length, type: 'image', url: pu, thumbnail: pic.url || pu, ext: 'jpg' });
            formats.push({ id: `wb_pic_${items.length}`, label: `Photo ${items.length}`, ext: 'jpg', quality: 'Original', url: pu, hasVideo: false, hasAudio: false });
          }
        }
        if (formats.length) {
          return buildMediaResult({
            engine: 'weibo_api',
            platform: 'Weibo',
            platformKey: 'weibo',
            contentType: items.length > 1 ? 'carousel' : items[0].type,
            title: decodeHtmlEntities((st.text || 'Weibo Post').replace(/<[^>]+>/g, ' ')).slice(0, 80),
            author: st.user?.screen_name || '',
            thumbnail: items[0]?.thumbnail || '',
            items,
            formats,
            sourceUrl: target
          });
        }
      }
    }
  }

  const ogVid = /<meta\s+property="og:video"\s+content="([^"]+)"/i.exec(res.body);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(res.body);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(res.body);
  const mediaUrl = ogVid ? decodeHtmlEntities(ogVid[1]) : (ogImg ? decodeHtmlEntities(ogImg[1]) : '');
  if (mediaUrl) {
    return buildMediaResult({
      engine: `${key}_og`,
      platform: key.charAt(0).toUpperCase() + key.slice(1),
      platformKey: key,
      contentType: ogVid ? 'video' : 'image',
      title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : `${key} Media`,
      thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : mediaUrl,
      items: [{ index: 0, type: ogVid ? 'video' : 'image', url: mediaUrl, ext: ogVid ? 'mp4' : 'jpg' }],
      formats: [{ id: `${key}_og`, label: ogVid ? 'Video MP4' : 'Image', ext: ogVid ? 'mp4' : 'jpg', quality: 'Direct', url: mediaUrl, hasVideo: Boolean(ogVid), hasAudio: Boolean(ogVid) }],
      sourceUrl: target
    });
  }
  return buildErrorResult(target, `${key} requires Companion or Cloak-Waguri bypass`, { platform: key, platformKey: key });
}
