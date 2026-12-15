import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';

export async function extractBilibili(url, ctx) {
  const target = url.includes('b23.tv') ? await ctx.resolveRedirects(url) : url;
  const partM = /[?&]p=(\d+)/.exec(target);
  const partIndex = partM ? Number(partM[1]) : 1;
  const bvM = /(BV[0-9A-Za-z]+)/.exec(target);
  const avM = /\/av(\d+)/i.exec(target);

  const biliHeaders = {
    Referer: 'https://www.bilibili.com/',
    Origin: 'https://www.bilibili.com'
  };

  if (bvM || avM) {
    const q = bvM ? `bvid=${bvM[1]}` : `aid=${avM[1]}`;
    const view = await ctx.fetchJson(`https://api.bilibili.com/x/web-interface/view?${q}`, { headers: biliHeaders });
    const vData = view.data?.data;
    const pages = vData?.pages || [];
    const pageObj = pages[partIndex - 1] || pages[0];
    if (vData && pageObj?.cid) {
      const play = await ctx.fetchJson(
        `https://api.bilibili.com/x/player/playurl?${q}&cid=${pageObj.cid}&qn=80&fnval=16`,
        { headers: biliHeaders }
      );
      const pData = play.data?.data;
      const formats = [];
      if (pData?.dash) {
        const v = pData.dash.video?.[0];
        const a = pData.dash.audio?.[0];
        if (v?.baseUrl) formats.push({ id: 'bili_dash_v', label: `Video DASH (${v.height || 1080}p)`, ext: 'mp4', quality: `${v.height || 1080}p`, url: v.baseUrl, headers: biliHeaders, hasVideo: true, hasAudio: false, isDash: true });
        if (a?.baseUrl) formats.push({ id: 'bili_dash_a', label: 'Audio DASH (M4A)', ext: 'm4a', quality: 'Audio', url: a.baseUrl, headers: biliHeaders, hasVideo: false, hasAudio: true, isDash: true });
      } else if (pData?.durl?.[0]?.url) {
        formats.push({ id: 'bili_mp4', label: 'Video MP4', ext: 'mp4', quality: 'HD', url: pData.durl[0].url, headers: biliHeaders, hasVideo: true, hasAudio: true });
      }
      if (formats.length) {
        return buildMediaResult({
          engine: 'bilibili_playurl',
          platform: 'Bilibili',
          platformKey: 'bilibili',
          contentType: 'video',
          title: pageObj.part && pages.length > 1 ? `${vData.title} (P${partIndex}: ${pageObj.part})` : vData.title,
          author: vData.owner?.name || '',
          thumbnail: (vData.pic || '').replace(/^http:/, 'https:'),
          duration: Number(pageObj.duration || vData.duration) || 0,
          headers: biliHeaders,
          formats,
          items: [{ index: 0, type: 'video', url: formats[0].url, thumbnail: (vData.pic || '').replace(/^http:/, 'https:'), ext: 'mp4' }],
          sourceUrl: target
        });
      }
    }
  }

  const res = await ctx.fetchText(target, { headers: biliHeaders });
  const playinfo = extractBalancedJson(res.body, /window\.__playinfo__\s*=\s*/);
  const ogTitle = /<meta\s+(?:property="og:title"|name="title")\s+content="([^"]+)"/i.exec(res.body);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(res.body);
  const formats = [];

  if (playinfo?.data?.dash) {
    const v = playinfo.data.dash.video?.[0];
    const a = playinfo.data.dash.audio?.[0];
    if (v?.baseUrl) formats.push({ id: 'bili_dash_v', label: `Video DASH (${v.height || 1080}p)`, ext: 'mp4', quality: `${v.height || 1080}p`, url: v.baseUrl, headers: biliHeaders, hasVideo: true, hasAudio: false, isDash: true });
    if (a?.baseUrl) formats.push({ id: 'bili_dash_a', label: 'Audio DASH (M4A)', ext: 'm4a', quality: 'Audio', url: a.baseUrl, headers: biliHeaders, hasVideo: false, hasAudio: true, isDash: true });
  } else if (playinfo?.data?.durl?.[0]?.url) {
    formats.push({ id: 'bili_mp4', label: 'Video MP4', ext: 'mp4', quality: 'HD', url: playinfo.data.durl[0].url, headers: biliHeaders, hasVideo: true, hasAudio: true });
  }

  return buildMediaResult({
    engine: 'bilibili_ssr',
    platform: 'Bilibili',
    platformKey: 'bilibili',
    contentType: 'video',
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Bilibili Video',
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : '',
    headers: biliHeaders,
    formats,
    items: formats[0] ? [{ index: 0, type: 'video', url: formats[0].url, thumbnail: ogImg?.[1] || '', ext: 'mp4' }] : [],
    sourceUrl: target
  });
}

export async function extractPixiv(url, ctx) {
  const m = /artworks\/(\d+)/.exec(url);
  if (!m) return buildErrorResult(url, 'Unsupported Pixiv URL (expect /artworks/<id>)', { platform: 'Pixiv', platformKey: 'pixiv' });
  const id = m[1];
  const pixHeaders = { Referer: 'https://www.pixiv.net/' };
  const illust = await ctx.fetchJson(`https://www.pixiv.net/ajax/illust/${id}`, { headers: pixHeaders });
  if (!illust.ok || illust.data?.error) {
    return buildErrorResult(url, illust.data?.message || 'Pixiv API failed', { platform: 'Pixiv', platformKey: 'pixiv' });
  }
  const body = illust.data.body;

  // Ugoira animated artwork ZIP + frame delays
  if (body.illustType === 2) {
    const ugoira = await ctx.fetchJson(`https://www.pixiv.net/ajax/illust/${id}/ugoira_meta`, { headers: pixHeaders });
    const um = ugoira.data?.body;
    const zipUrl = um?.originalSrc || um?.src || '';
    if (zipUrl) {
      return buildMediaResult({
        engine: 'pixiv_ugoira',
        platform: 'Pixiv Ugoira',
        platformKey: 'pixiv',
        contentType: 'ugoira',
        isAdult: Number(body.xRestrict) > 0,
        title: body.title || `Pixiv Ugoira #${id}`,
        author: body.userName || '',
        thumbnail: body.urls?.regular || body.urls?.small || '',
        headers: pixHeaders,
        stats: { frames: um.frames?.length || 0 },
        items: [{ index: 0, type: 'ugoira', url: zipUrl, thumbnail: body.urls?.regular || '', ext: 'zip', frames: um.frames || [], title: body.title }],
        formats: [{ id: 'pix_ugoira_zip', label: `Ugoira Frames ZIP (${um.frames?.length || 0} frames)`, ext: 'zip', quality: 'Original', url: zipUrl, headers: pixHeaders, hasVideo: true, hasAudio: false }],
        sourceUrl: url
      });
    }
  }

  const pages = await ctx.fetchJson(`https://www.pixiv.net/ajax/illust/${id}/pages`, { headers: pixHeaders });
  const pageList = pages.ok && Array.isArray(pages.data?.body) ? pages.data.body : [];
  const items = pageList.map((p, idx) => ({
    index: idx,
    type: 'image',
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
    headers: pixHeaders,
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
    headers: pixHeaders,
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
    return buildErrorResult(target, 'RedNote media unavailable or requires xsec_token / Live Sniffer', { platform: 'RedNote', platformKey: 'rednote' });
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

export async function extractDouyinWeibo(url, ctx, key) {
  const target = url.includes('v.douyin.com') ? await ctx.resolveRedirects(url) : url;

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

  // Douyin _ROUTER_DATA mobile share JSON
  const res = await ctx.fetchText(target, { mobile: true, headers: { Referer: 'https://www.douyin.com/' } });
  const router = extractBalancedJson(res.body, /window\._ROUTER_DATA\s*=\s*/);
  const loaderData = router?.loaderData || {};
  for (const v of Object.values(loaderData)) {
    const item = v?.videoInfoRes?.item_list?.[0];
    if (item) {
      const playAddr = item.video?.play_addr?.url_list?.[0]?.replace('playwm', 'play') || '';
      const imgs = (item.images || []).map((im) => im.url_list?.[0]).filter(Boolean);
      const items = imgs.length
        ? imgs.map((u, idx) => ({ index: idx, type: 'image', url: u, thumbnail: u, ext: 'jpg' }))
        : (playAddr ? [{ index: 0, type: 'video', url: playAddr, thumbnail: item.video?.cover?.url_list?.[0] || '', ext: 'mp4' }] : []);
      const formats = items.map((it, idx) => ({
        id: `dy_${idx}`,
        label: it.type === 'video' ? 'No-Watermark Video' : `Slide ${idx + 1}`,
        ext: it.ext,
        quality: 'HD',
        url: it.url,
        hasVideo: it.type === 'video',
        hasAudio: it.type === 'video'
      }));
      if (formats.length) {
        return buildMediaResult({
          engine: 'douyin_router',
          platform: 'Douyin',
          platformKey: 'douyin',
          contentType: items.length > 1 ? 'carousel' : items[0].type,
          title: item.desc || 'Douyin Media',
          author: item.author?.nickname || '',
          thumbnail: item.video?.cover?.url_list?.[0] || items[0]?.url || '',
          items,
          formats,
          sourceUrl: target
        });
      }
    }
  }

  return buildErrorResult(target, `${key} requires Live Sniffer or Companion bypass`, { platform: key, platformKey: key });
}
