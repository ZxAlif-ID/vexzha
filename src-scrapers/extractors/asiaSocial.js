import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities, extractBalancedJson, parseDurationSeconds } from '../core/normalize.js';

export function isBilibiliProfileUrl(url) {
  return /space\.bilibili\.com\/\d+/i.test(String(url || ''));
}

export async function extractBilibiliProfile(url, opts = {}, ctx = {}) {
  const m = /space\.bilibili\.com\/(\d+)/i.exec(url);
  if (!m) return buildErrorResult(url, 'Invalid Bilibili space URL', { platform: 'Bilibili', platformKey: 'bilibili' });
  const mid = m[1];
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const biliHeaders = {
    Referer: `https://space.bilibili.com/${mid}/`,
    Origin: 'https://space.bilibili.com'
  };

  const [arcRes, accRes] = await Promise.all([
    ctx.fetchJson(`https://api.bilibili.com/x/space/wbi/arc/search?mid=${mid}&ps=${pageSize}&pn=${page}`, { headers: biliHeaders }),
    ctx.fetchJson(`https://api.bilibili.com/x/space/acc/info?mid=${mid}`, { headers: biliHeaders })
  ]);

  let vlist = arcRes.data?.data?.list?.vlist;
  let totalCount = Number(arcRes.data?.data?.page?.count) || 0;
  if (!Array.isArray(vlist)) {
    const legacy = await ctx.fetchJson(`https://api.bilibili.com/x/space/arc/search?mid=${mid}&ps=${pageSize}&pn=${page}`, { headers: biliHeaders });
    vlist = legacy.data?.data?.list?.vlist;
    totalCount = Number(legacy.data?.data?.page?.count) || totalCount;
  }

  if (!Array.isArray(vlist)) {
    return buildProfileFeedResult({
      engine: 'bilibili_space_gated',
      platform: 'Bilibili',
      platformKey: 'bilibili',
      url,
      title: `Bilibili Space ${mid}`,
      handle: `uid:${mid}`,
      page,
      pageSize,
      hasMore: false,
      nextCursor: null,
      items: [],
      needsCookies: true,
      engineFallback: 'yt-dlp',
      warnings: ['Bilibili space API gated; sign in via Cookie Profile or use Native Engine.']
    });
  }

  const acc = accRes.data?.data || {};
  const items = vlist.slice(0, pageSize).map((v, idx) => ({
    id: String(v.bvid || v.aid || idx),
    url: `https://www.bilibili.com/video/${v.bvid || `av${v.aid}`}`,
    title: v.title || 'Bilibili Video',
    thumbnail: String(v.pic || '').replace(/^http:/, 'https:'),
    duration: parseDurationSeconds(v.length),
    mediaType: 'video',
    downloadUrl: '',
    stats: {
      views: Number(v.play) || 0,
      comments: Number(v.comment) || 0
    }
  }));

  const hasMore = totalCount ? (page * pageSize < totalCount) : (vlist.length >= pageSize);
  return buildProfileFeedResult({
    engine: 'bilibili_space_feed',
    platform: 'Bilibili',
    platformKey: 'bilibili',
    url: `https://space.bilibili.com/${mid}`,
    title: acc.name || vlist[0]?.author || `Bilibili #${mid}`,
    author: acc.name || vlist[0]?.author || '',
    handle: `uid:${mid}`,
    avatar: String(acc.face || '').replace(/^http:/, 'https:'),
    bio: acc.sign || '',
    stats: { posts: totalCount || items.length },
    page,
    pageSize,
    hasMore,
    nextCursor: hasMore ? String(page + 1) : null,
    items
  });
}

export async function extractBilibili(url, ctx) {
  if (isBilibiliProfileUrl(url)) {
    return extractBilibiliProfile(url, { page: 1, pageSize: 8 }, ctx);
  }
  const target = url.includes('b23.tv') ? await ctx.resolveRedirects(url) : url;
  if (isBilibiliProfileUrl(target)) {
    return extractBilibiliProfile(target, { page: 1, pageSize: 8 }, ctx);
  }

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

export function isPixivProfileUrl(url) {
  return /pixiv\.net\/(?:[a-z]{2}\/)?users\/\d+/i.test(String(url || ''));
}

export async function extractPixivProfile(url, opts = {}, ctx = {}) {
  const m = /users\/(\d+)/.exec(url);
  if (!m) return buildErrorResult(url, 'Invalid Pixiv user URL', { platform: 'Pixiv', platformKey: 'pixiv' });
  const uid = m[1];
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;
  const pixHeaders = { Referer: 'https://www.pixiv.net/' };

  const [userRes, allRes] = await Promise.all([
    ctx.fetchJson(`https://www.pixiv.net/ajax/user/${uid}?full=1`, { headers: pixHeaders }),
    ctx.fetchJson(`https://www.pixiv.net/ajax/user/${uid}/profile/all`, { headers: pixHeaders })
  ]);

  const user = userRes.data?.body;
  const illustMap = allRes.data?.body?.illusts || {};
  const ids = Object.keys(illustMap).sort((a, b) => Number(b) - Number(a));
  if (!user && !ids.length) {
    return buildProfileFeedResult({
      engine: 'pixiv_profile_gated',
      platform: 'Pixiv',
      platformKey: 'pixiv',
      url,
      title: `Pixiv User #${uid}`,
      handle: `uid:${uid}`,
      page,
      pageSize,
      hasMore: false,
      nextCursor: null,
      items: [],
      needsCookies: true,
      engineFallback: 'gallery-dl',
      warnings: ['Pixiv artist works require login cookies or gallery-dl.']
    });
  }

  const slicedIds = ids.slice(offset, offset + pageSize);
  const items = slicedIds.map((id) => ({
    id: String(id),
    url: `https://www.pixiv.net/artworks/${id}`,
    title: `Pixiv #${id}`,
    thumbnail: '',
    duration: 0,
    mediaType: 'image',
    downloadUrl: '',
    stats: {}
  }));
  const hasMore = offset + pageSize < ids.length;
  return buildProfileFeedResult({
    engine: 'pixiv_profile_ajax',
    platform: 'Pixiv',
    platformKey: 'pixiv',
    url: `https://www.pixiv.net/users/${uid}`,
    title: user?.name || `Pixiv #${uid}`,
    author: user?.name || '',
    handle: `uid:${uid}`,
    avatar: user?.imageBig || user?.image || '',
    bio: user?.comment || '',
    stats: { following: Number(user?.following) || 0, posts: ids.length },
    page,
    pageSize,
    hasMore,
    nextCursor: hasMore ? String(offset + pageSize) : null,
    items,
    needsCookies: items.length === 0
  });
}

export async function extractPixiv(url, ctx) {
  if (isPixivProfileUrl(url)) {
    return extractPixivProfile(url, { page: 1, pageSize: 8 }, ctx);
  }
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

export function isRedNoteProfileUrl(url) {
  return /(?:xiaohongshu\.com|rednote\.com)\/user\/profile\/[^/?#]+/i.test(String(url || ''));
}

export async function extractRedNoteProfile(url, opts = {}, ctx = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;

  const res = await ctx.fetchText(url);
  const state = extractBalancedJson(res.body, /window\.__INITIAL_STATE__\s*=\s*/);
  const userInfo = state?.user?.userPageData?.basicInfo;
  const notes = state?.user?.notes?.[0] || [];
  if (userInfo || notes.length) {
    const mapped = notes.map((n, idx) => {
      const card = n?.noteCard || n || {};
      const nid = n?.id || card.noteId || idx;
      return {
        id: String(nid),
        url: `https://www.xiaohongshu.com/explore/${nid}`,
        title: card.displayTitle || card.title || `RedNote #${nid}`,
        thumbnail: card.cover?.urlDefault || card.cover?.url || '',
        duration: 0,
        mediaType: card.type === 'video' ? 'video' : 'image',
        downloadUrl: '',
        stats: { likes: Number(card.interactInfo?.likedCount) || 0 }
      };
    });
    const sliced = mapped.slice(offset, offset + pageSize);
    const hasMore = offset + pageSize < mapped.length;
    return buildProfileFeedResult({
      engine: 'rednote_profile_ssr',
      platform: 'RedNote',
      platformKey: 'rednote',
      url,
      title: userInfo?.nickname || 'RedNote Creator',
      author: userInfo?.nickname || '',
      handle: userInfo?.redId ? `@${userInfo.redId}` : '',
      avatar: userInfo?.images || '',
      bio: userInfo?.desc || '',
      stats: { posts: mapped.length },
      page,
      pageSize,
      hasMore,
      nextCursor: hasMore ? String(offset + pageSize) : null,
      items: sliced,
      needsCookies: sliced.length === 0,
      engineFallback: 'yt-dlp'
    });
  }

  return buildProfileFeedResult({
    engine: 'rednote_profile_gated',
    platform: 'RedNote',
    platformKey: 'rednote',
    url,
    title: 'RedNote Profile',
    page,
    pageSize,
    hasMore: false,
    nextCursor: null,
    items: [],
    needsCookies: true,
    engineFallback: 'yt-dlp',
    warnings: ['RedNote creator feed requires Cookie Profile login or Native Engine.']
  });
}

export async function extractRedNote(url, ctx) {
  const target = url.includes('xhslink.') ? await ctx.resolveRedirects(url) : url;
  if (isRedNoteProfileUrl(target)) {
    return extractRedNoteProfile(target, { page: 1, pageSize: 8 }, ctx);
  }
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
    return buildErrorResult(target, 'RedNote media unavailable or requires xsec_token / Live Sniffer', { platform: 'RedNote', platformKey: 'rednote', needsCookies: true });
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

export function isDouyinProfileUrl(url) {
  return /douyin\.com\/user\/[^/?#]+/i.test(String(url || ''));
}

export async function extractDouyinProfile(url, opts = {}, ctx = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  return buildProfileFeedResult({
    engine: 'douyin_profile_gated',
    platform: 'Douyin',
    platformKey: 'douyin',
    url,
    title: 'Douyin Creator',
    page,
    pageSize,
    hasMore: false,
    nextCursor: null,
    items: [],
    needsCookies: true,
    engineFallback: 'yt-dlp',
    warnings: ['Douyin profile feed requires Cookie Profile login or Native Engine.']
  });
}

export async function extractDouyinWeibo(url, ctx, key) {
  const target = url.includes('v.douyin.com') ? await ctx.resolveRedirects(url) : url;

  if (key === 'douyin' && isDouyinProfileUrl(target)) {
    return extractDouyinProfile(target, { page: 1, pageSize: 8 }, ctx);
  }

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

  return buildErrorResult(target, `${key} requires Live Sniffer or Companion bypass`, { platform: key, platformKey: key, needsCookies: true });
}
