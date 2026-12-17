import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
import { fetchJson, fetchText, isWafChallenge, resolveRedirects } from '../core/httpClient.js';

function randomPublicIp() {
  const prefixes = [64, 72, 98, 104, 128, 134, 142, 151, 162, 172, 185, 198, 203, 209];
  const o1 = prefixes[Math.floor(Math.random() * prefixes.length)];
  const r = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
  return `${o1}.${r(10, 250)}.${r(1, 254)}.${r(1, 254)}`;
}

export function extractTikTokHandle(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) {
    const m = /tiktok\.com\/@([A-Za-z0-9._]+)/i.exec(raw);
    return m ? m[1] : '';
  }
  const clean = raw.replace(/^@+/, '').split(/[?/#&\s]/)[0];
  return /^[A-Za-z0-9._]{1,64}$/.test(clean) ? clean : '';
}

export function isTikTokProfileUrl(url) {
  const s = String(url || '').trim();
  if (!/tiktok\.com\/@/i.test(s)) return false;
  return !/\/(?:video|photo|live)\//i.test(s.split('?')[0]);
}

function normalizeTikwmUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('/')) return `https://www.tikwm.com${s}`;
  return s;
}

function buildTikTokProfileFeed({
  engine,
  sourceUrl,
  userId = '',
  username = '',
  displayName = '',
  bio = '',
  avatarUrl = '',
  region = '',
  language = '',
  createdAt = '',
  isPrivate = false,
  verified = false,
  bioLink = '',
  stats = {},
  items = [],
  page = 1,
  pageSize = 8,
  hasMore = false,
  nextCursor = null,
  needsCookies = false,
  engineFallback = null,
  warnings = []
}) {
  const nick = displayName || username || 'TikTok Creator';
  const uid = String(username || '').replace(/^@+/, '');
  const handle = uid ? `@${uid}` : '';
  const profileUrl = uid ? `https://www.tiktok.com/@${uid}` : sourceUrl;
  const followers = Number(stats.followers ?? stats.followerCount ?? 0) || 0;
  const following = Number(stats.following ?? stats.followingCount ?? 0) || 0;
  const likes = Number(stats.likes ?? stats.heartCount ?? 0) || 0;
  const videos = Number(stats.videos ?? stats.videoCount ?? stats.posts ?? items.length) || 0;

  return buildProfileFeedResult({
    engine,
    platform: 'TikTok',
    platformKey: 'tiktok',
    url: profileUrl,
    sourceUrl: profileUrl,
    title: handle ? `${nick} (${handle})` : nick,
    author: nick,
    handle,
    avatar: avatarUrl,
    bio,
    stats: { followers, following, likes, posts: videos, videos },
    page,
    pageSize,
    hasMore,
    nextCursor,
    items,
    needsCookies,
    engineFallback,
    warnings,
    formats: avatarUrl
      ? [{ id: 'tt_avatar', label: 'Profile Avatar (HD)', ext: 'jpg', quality: 'HD 1080p', url: avatarUrl, hasVideo: false, hasAudio: false }]
      : [],
    profile: {
      userId: String(userId || ''),
      username: uid,
      displayName: nick,
      bio: String(bio || ''),
      avatarUrl: String(avatarUrl || ''),
      profileUrl,
      region: region ? String(region) : '',
      language: language ? String(language) : '',
      createdAt: createdAt ? String(createdAt) : '',
      isPrivate: Boolean(isPrivate),
      verified: Boolean(verified),
      bioLink: bioLink ? String(bioLink) : ''
    }
  });
}

function mapSsrItemToFeedItem(v, handle) {
  const id = String(v.id || v.video_id || v.aweme_id || '');
  const uid = String(v.author?.uniqueId || v.author || handle || '').replace(/^@+/, '');
  const itemUrl = id && uid ? `https://www.tiktok.com/@${uid}/video/${id}` : '';
  const isCarousel = Array.isArray(v.imagePost?.images) && v.imagePost.images.length > 0;
  const thumb = v.video?.cover || v.video?.originCover || v.imagePost?.images?.[0]?.imageURL?.urlList?.[0] || '';
  const dlUrl = v.video?.playAddr || v.video?.downloadAddr || '';
  return {
    id: id || String(Math.random()).slice(2, 10),
    url: itemUrl,
    title: v.desc || 'TikTok Post',
    thumbnail: thumb,
    duration: Number(v.video?.duration) || 0,
    mediaType: isCarousel ? 'carousel' : 'video',
    downloadUrl: dlUrl,
    stats: {
      views: Number(v.stats?.playCount ?? 0) || 0,
      likes: Number(v.stats?.diggCount ?? 0) || 0,
      comments: Number(v.stats?.commentCount ?? 0) || 0,
      shares: Number(v.stats?.shareCount ?? 0) || 0
    }
  };
}

export function parseTikTokHtml(html, sourceUrl, opts = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;

  const rehydration = extractBalancedJson(html, /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>/);
  const scope = rehydration?.__DEFAULT_SCOPE__;
  const item = scope?.['webapp.video-detail']?.itemInfo?.itemStruct;

  if (!item) {
    // 1) Check __UNIVERSAL_DATA_FOR_REHYDRATION__ user-detail
    const userInfo = scope?.['webapp.user-detail']?.userInfo;
    if (userInfo?.user) {
      const u = userInfo.user;
      const stats = userInfo.stats || {};
      const rawList = Array.isArray(scope?.['webapp.user-detail']?.itemList)
        ? scope['webapp.user-detail'].itemList
        : Object.values(rehydration?.ItemModule || {});
      const mapped = rawList.map((entry) => mapSsrItemToFeedItem(entry, u.uniqueId));
      const sliced = mapped.slice(offset, offset + pageSize);
      const hasMore = offset + pageSize < mapped.length;
      return buildTikTokProfileFeed({
        engine: 'tiktok_profile_ssr',
        sourceUrl,
        userId: u.id || '',
        username: u.uniqueId || '',
        displayName: u.nickname || u.uniqueId || '',
        bio: u.signature || '',
        avatarUrl: u.avatarLarger || u.avatarMedium || u.avatarThumb || '',
        region: u.region || '',
        language: u.language || '',
        isPrivate: Boolean(u.privateAccount),
        verified: Boolean(u.verified),
        bioLink: u.bioLink?.link || '',
        stats,
        items: sliced,
        page,
        pageSize,
        hasMore,
        nextCursor: hasMore ? String(offset + pageSize) : null
      });
    }

    // 2) Check SIGI_STATE (UserModule + ItemModule)
    const sigi =
      extractBalancedJson(html, /<script[^>]+id="SIGI_STATE"[^>]*>/) ||
      extractBalancedJson(html, /window\[['"]SIGI_STATE['"]\]\s*=\s*/);
    if (sigi?.UserModule?.users) {
      const users = sigi.UserModule.users;
      const handleHint = extractTikTokHandle(sourceUrl);
      const u = users[handleHint] || Object.values(users)[0];
      if (u) {
        const uid = u.uniqueId || handleHint;
        const stats = sigi.UserModule?.stats?.[uid] || Object.values(sigi.UserModule?.stats || {})[0] || {};
        const allItems = Object.values(sigi.ItemModule || {}).map((entry) => mapSsrItemToFeedItem(entry, uid));
        const sliced = allItems.slice(offset, offset + pageSize);
        const hasMore = offset + pageSize < allItems.length;
        return buildTikTokProfileFeed({
          engine: 'tiktok_sigi_state',
          sourceUrl,
          userId: u.id || '',
          username: uid,
          displayName: u.nickname || uid,
          bio: u.signature || '',
          avatarUrl: u.avatarLarger || u.avatarMedium || u.avatarThumb || '',
          region: u.region || '',
          isPrivate: Boolean(u.privateAccount),
          verified: Boolean(u.verified),
          bioLink: u.bioLink?.link || '',
          stats,
          items: sliced,
          page,
          pageSize,
          hasMore,
          nextCursor: hasMore ? String(offset + pageSize) : null
        });
      }
    }

    return null;
  }

  const author = item.author?.nickname || item.author?.uniqueId || 'TikTok Creator';
  const authorHandle = item.author?.uniqueId ? `@${item.author.uniqueId}` : '';
  const caption = item.desc || '';
  const items = [];
  const formats = [];

  if (Array.isArray(item.imagePost?.images) && item.imagePost.images.length) {
    item.imagePost.images.forEach((img, idx) => {
      const imgUrl = img.imageURL?.urlList?.[0] || '';
      if (imgUrl) {
        items.push({ index: idx, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg', title: `Slide ${idx + 1}` });
        formats.push({
          id: `slide_${idx}`,
          label: `Slide ${idx + 1} (No Watermark)`,
          ext: 'jpg',
          mime: 'image/jpeg',
          quality: 'Original',
          url: imgUrl,
          hasVideo: false,
          hasAudio: false
        });
      }
    });
  }

  const videoUrl = item.video?.playAddr || item.video?.downloadAddr || '';
  if (videoUrl) {
    formats.push({
      id: 'tiktok_hd',
      label: 'Video MP4 (No Watermark)',
      ext: 'mp4',
      mime: 'video/mp4',
      quality: item.video?.ratio || '1080p',
      url: videoUrl,
      hasVideo: true,
      hasAudio: true
    });
  }

  const audioUrl = item.music?.playUrl || '';
  if (audioUrl) {
    formats.push({
      id: 'tiktok_audio',
      label: `Audio (${item.music?.title || 'Original Sound'})`,
      ext: 'mp3',
      mime: 'audio/mpeg',
      quality: 'Audio',
      url: audioUrl,
      hasVideo: false,
      hasAudio: true
    });
  }

  return buildMediaResult({
    engine: 'tiktok_ssr',
    platform: 'TikTok',
    platformKey: 'tiktok',
    contentType: items.length > 0 ? 'carousel' : 'video',
    title: caption ? caption.slice(0, 80) : `${author} TikTok`,
    author,
    authorHandle,
    caption,
    thumbnail: item.video?.cover || items[0]?.url || '',
    duration: Number(item.video?.duration) || 0,
    stats: {
      likes: item.stats?.diggCount || 0,
      comments: item.stats?.commentCount || 0,
      shares: item.stats?.shareCount || 0
    },
    items,
    formats,
    sourceUrl
  });
}

export function parseTikTokIoHtml(html, sourceUrl) {
  const text = String(html || '');
  if (!text || text.includes('Please paste a valid link') || /error\s*:/i.test(text)) return null;

  const titleM = /<h3[^>]*>([\s\S]*?)<\/h3>/i.exec(text);
  const title = titleM ? decodeHtmlEntities(titleM[1].replace(/<[^>]+>/g, '').trim()) : 'TikTok Media';
  const thumbM = /<img[^>]+src=["']([^"']+)["']/i.exec(text);
  const thumbnail = thumbM ? decodeHtmlEntities(thumbM[1]) : '';

  const isSlideshow = text.includes('images-grid') || text.includes('image-item');
  const items = [];
  const formats = [];
  const seen = new Set();

  if (isSlideshow) {
    const slidesRe = /<div[^>]*class=["'][^"']*image-item[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi;
    let m;
    while ((m = slidesRe.exec(text)) !== null) {
      const block = m[1];
      const hrefM = /href=["']([^"']+)["']/i.exec(block);
      const srcM = /src=["']([^"']+)["']/i.exec(block);
      const photoUrl = decodeHtmlEntities((hrefM && hrefM[1] !== '#') ? hrefM[1] : (srcM?.[1] || ''));
      if (photoUrl && /^https?:\/\//i.test(photoUrl) && !seen.has(photoUrl)) {
        seen.add(photoUrl);
        const idx = items.length;
        items.push({ index: idx, type: 'image', url: photoUrl, thumbnail: photoUrl, ext: 'jpg', title: `Slide ${idx + 1}` });
        formats.push({ id: `tkio_img_${idx}`, label: `Slide ${idx + 1} (No Watermark)`, ext: 'jpg', quality: 'Original', url: photoUrl, hasVideo: false, hasAudio: false });
      }
    }
  }

  const anchorRe = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let am;
  while ((am = anchorRe.exec(text)) !== null) {
    const tag = am[0];
    const href = decodeHtmlEntities(am[1]);
    if (!href || href === '#' || !/^https?:\/\//i.test(href) || seen.has(href)) continue;
    const labelText = am[2].replace(/<[^>]+>/g, '').trim().toLowerCase();
    const isDlBtn = tag.includes('download-btn') || labelText.includes('without watermark') || labelText.includes('mp3') || labelText.includes('(hd)');
    if (!isDlBtn) continue;
    if (labelText.includes('download watermark') && !labelText.includes('without')) continue;

    seen.add(href);
    if (labelText.includes('mp3') || labelText.includes('music') || tag.includes('download-btn-purple')) {
      formats.push({ id: `tkio_mp3_${formats.length}`, label: 'Original Audio (MP3)', ext: 'mp3', mime: 'audio/mpeg', quality: 'Audio', url: href, hasVideo: false, hasAudio: true });
    } else {
      const isHd = tag.includes('download-btn-green') || labelText.includes('(hd)') || labelText.includes('1080');
      formats.push({
        id: `tkio_vid_${formats.length}`,
        label: isHd ? 'HD Video (No Watermark)' : 'Video MP4 (No Watermark)',
        ext: 'mp4',
        mime: 'video/mp4',
        quality: isHd ? '1080p' : '720p',
        url: href,
        hasVideo: true,
        hasAudio: true
      });
    }
  }

  if (!formats.length) return null;

  formats.sort((a, b) => {
    const rank = (f) => (f.hasVideo && f.quality === '1080p' ? 0 : f.hasVideo ? 1 : f.hasAudio ? 3 : 2);
    return rank(a) - rank(b);
  });

  const handleM = /@([A-Za-z0-9._]+)/.exec(sourceUrl);
  const author = handleM ? handleM[1] : 'TikTok Creator';

  return buildMediaResult({
    engine: 'tiktok_io',
    platform: 'TikTok',
    platformKey: 'tiktok',
    contentType: items.length ? 'carousel' : 'video',
    title: title || `${author} TikTok`,
    author,
    authorHandle: handleM ? `@${handleM[1]}` : '',
    caption: title,
    thumbnail: thumbnail || items[0]?.url || '',
    items,
    formats,
    sourceUrl
  });
}

export async function fetchTikTokProfilePage(input, opts = {}, ctx = {}) {
  const handle = extractTikTokHandle(input);
  const profileUrl = handle ? `https://www.tiktok.com/@${handle}` : String(input || '').trim();
  if (!handle && !/^https?:\/\//i.test(profileUrl)) {
    return buildErrorResult(String(input || ''), 'Enter a valid TikTok @username or profile URL.', {
      platform: 'TikTok',
      platformKey: 'tiktok'
    });
  }

  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const cursor = opts.cursor ?? 0;

  const doJson = ctx.fetchJson || ((u, o = {}) => fetchJson(u, { transport: ctx.transport, ...o }));
  const doText = ctx.fetchText || ((u, o = {}) => fetchText(u, { transport: ctx.transport, ...o }));

  // Strategy A: POST tikwm.com/api/user/posts + GET tikwm.com/api/user/info
  const tikwmHeaders = {
    Accept: 'application/json, text/plain, */*',
    Origin: 'https://www.tikwm.com',
    Referer: 'https://www.tikwm.com/'
  };
  const [postsRes, infoRes] = await Promise.all([
    doJson('https://www.tikwm.com/api/user/posts', {
      method: 'POST',
      timeoutMs: 14000,
      headers: {
        ...tikwmHeaders,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: `unique_id=${encodeURIComponent(handle || profileUrl)}&count=${pageSize}&cursor=${encodeURIComponent(String(cursor || 0))}&hd=1`
    }),
    doJson(`https://www.tikwm.com/api/user/info?unique_id=${encodeURIComponent(handle || profileUrl)}`, {
      timeoutMs: 12000,
      headers: tikwmHeaders
    })
  ]);

  const postsData = postsRes.ok && postsRes.data?.code === 0 ? postsRes.data.data : null;
  const infoData = infoRes.ok && infoRes.data?.code === 0 ? infoRes.data.data : null;
  const rawVideos = Array.isArray(postsData?.videos) ? postsData.videos : [];

  if (postsData || infoData?.user) {
    const u = infoData?.user || rawVideos[0]?.author || {};
    const st = infoData?.stats || {};
    const uid = u.uniqueId || u.unique_id || handle;
    const items = rawVideos.slice(0, pageSize).map((v, idx) => {
      const vidId = String(v.video_id || v.aweme_id || idx);
      const isCarousel = Array.isArray(v.images) && v.images.length > 0;
      return {
        id: vidId,
        url: v.video_id ? `https://www.tiktok.com/@${uid}/video/${v.video_id}` : profileUrl,
        title: v.title || 'TikTok Post',
        thumbnail: normalizeTikwmUrl(v.cover || v.origin_cover || v.images?.[0] || ''),
        duration: Number(v.duration) || 0,
        mediaType: isCarousel ? 'carousel' : 'video',
        downloadUrl: normalizeTikwmUrl(v.hdplay || v.play || v.images?.[0] || ''),
        stats: {
          views: Number(v.play_count) || 0,
          likes: Number(v.digg_count) || 0,
          comments: Number(v.comment_count) || 0,
          shares: Number(v.share_count) || 0
        }
      };
    });
    const hasMore = Boolean(postsData?.hasMore);
    const nextCursor = hasMore && postsData?.cursor != null ? String(postsData.cursor) : null;
    return buildTikTokProfileFeed({
      engine: 'tiktok_tikwm_feed',
      sourceUrl: profileUrl,
      userId: u.id || '',
      username: uid,
      displayName: u.nickname || uid,
      bio: u.signature || '',
      avatarUrl: normalizeTikwmUrl(u.avatarLarger || u.avatarMedium || u.avatarThumb || u.avatar || ''),
      region: u.region || '',
      isPrivate: Boolean(u.privateAccount),
      verified: Boolean(u.verified),
      bioLink: u.bioLink?.link || '',
      stats: {
        followers: st.followerCount ?? st.followers ?? 0,
        following: st.followingCount ?? st.following ?? 0,
        likes: st.heartCount ?? st.heart ?? st.likes ?? 0,
        videos: st.videoCount ?? st.videos ?? items.length
      },
      items,
      page,
      pageSize,
      hasMore,
      nextCursor
    });
  }

  // Strategy B: Direct TikTok profile HTML (__UNIVERSAL_DATA_FOR_REHYDRATION__ / SIGI_STATE)
  const cookieHeader = ctx.cookieHeader || ctx.cookies || '';
  const htmlRes = await doText(profileUrl, {
    headers: cookieHeader ? { Cookie: cookieHeader } : {}
  });
  let parsed = parseTikTokHtml(htmlRes.body, profileUrl, { page, pageSize, cursor });

  // Strategy C1: Cloak-Waguri WAF bypass on TikTok HTML
  if (!parsed && (isWafChallenge(htmlRes.status, htmlRes.headers, htmlRes.body) || !htmlRes.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(profileUrl, { mode: 'auto', fallbackType: 'cloudflare', captureContent: true });
    if (w.ok && w.html) parsed = parseTikTokHtml(w.html, profileUrl, { page, pageSize, cursor });
  }
  if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) return parsed;

  // Strategy C2: Native Android yt-dlp engine if present (also rescues SSR profile-only pages with 0 inline items)
  if (ctx.nativeEngine && typeof ctx.nativeEngine.extractWithYtDlp === 'function') {
    try {
      const startIdx = (page - 1) * pageSize + 1;
      const endIdx = startIdx + pageSize - 1;
      const ytRes = await ctx.nativeEngine.extractWithYtDlp({
        url: profileUrl,
        cookieHeader,
        playlistItems: `${startIdx}:${endIdx}`
      });
      if (ytRes?.ok && ytRes.data && typeof ctx.normalizeYtDlp === 'function') {
        const norm = ctx.normalizeYtDlp(ytRes.data, profileUrl, { asProfileFeed: true, page, pageSize, platformKey: 'tiktok' });
        if (norm?.ok) {
          if (parsed) {
            return {
              ...parsed,
              engine: 'tiktok_ssr_ytdlp',
              items: norm.items || [],
              hasMore: Boolean(norm.hasMore),
              nextCursor: norm.nextCursor || null
            };
          }
          return norm;
        }
      }
    } catch {}
  }

  if (parsed) {
    const hasHiddenPosts = Number(parsed.stats?.posts || parsed.stats?.videos || 0) > 0;
    return {
      ...parsed,
      needsCookies: Boolean(parsed.needsCookies || hasHiddenPosts),
      engineFallback: parsed.engineFallback || (hasHiddenPosts ? 'yt-dlp' : null)
    };
  }

  // Legacy fallback: tikuserfinder (profile metadata when tikwm & SSR fail)
  const queryInput = handle || profileUrl;
  const endpoint = `https://tikuserfinder.com/api/finder/resolve?input=${encodeURIComponent(queryInput)}&kind=auto`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const cip = randomPublicIp();
    const res = await doJson(endpoint, {
      timeoutMs: 12000,
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://tikuserfinder.com/',
        'X-Forwarded-For': cip,
        'Client-IP': cip,
        'X-Real-IP': cip
      }
    });

    const d = res?.data?.data;
    if (d?.status === 'not_found') {
      return buildErrorResult(profileUrl, `TikTok account @${handle || queryInput} not found.`, {
        platform: 'TikTok',
        platformKey: 'tiktok',
        code: 'NOT_FOUND'
      });
    }

    if (d?.status === 'ok' && d?.profile) {
      const p = d.profile;
      return buildTikTokProfileFeed({
        engine: 'tiktok_profile_api',
        sourceUrl: p.profileUrl || profileUrl,
        userId: p.userId || '',
        username: p.username || p.uniqueId || handle,
        displayName: p.displayName || p.nickname || p.username || handle,
        bio: p.bio || p.signature || '',
        avatarUrl: p.avatarUrl || p.avatarLarger || p.avatarMedium || '',
        region: p.region || '',
        language: p.language || '',
        createdAt: p.createdAt?.value || '',
        isPrivate: Boolean(p.isPrivate),
        verified: Boolean(p.flags?.verified),
        bioLink: p.bioLink || '',
        stats: p.counts || p.stats || {},
        items: [],
        page,
        pageSize,
        hasMore: false,
        nextCursor: null,
        warnings: ['Profile metadata loaded; sign in via Cookie Profile or Native Engine for full post grid if rate-limited.']
      });
    }

    const rateLimited = res.status === 429 || d?.status === 'rate_limited' || d?.status === 'daily_limit' || d?.errorReason === 'budget';
    if (!rateLimited || attempt === 2) break;
    if (typeof ctx.transport !== 'function') {
      const waitSec = Math.min(Math.max(Number(d?.retryAfterSeconds) || 2, 1), 3);
      await new Promise((r) => setTimeout(r, waitSec * 1000));
    }
  }

  return buildErrorResult(profileUrl, 'TikTok profile lookup temporarily blocked or private. Sign in via Cookie Profile or use Native Engine.', {
    platform: 'TikTok',
    platformKey: 'tiktok',
    needsCookies: true,
    engineFallback: 'yt-dlp'
  });
}

export async function lookupTikTokProfile(input, ctx = {}) {
  return fetchTikTokProfilePage(input, { page: 1, pageSize: 8 }, ctx);
}

export async function extractTikTok(url, ctx = {}) {
  const doResolve = ctx.resolveRedirects || ((u, o = {}) => resolveRedirects(u, { transport: ctx.transport, ...o }));
  const doText = ctx.fetchText || ((u, o = {}) => fetchText(u, { transport: ctx.transport, ...o }));
  const doJson = ctx.fetchJson || ((u, o = {}) => fetchJson(u, { transport: ctx.transport, ...o }));

  const target = (url.includes('vt.tiktok.com') || url.includes('vm.tiktok.com') || url.includes('tt.site'))
    ? await doResolve(url)
    : url;

  if (/ec\/mall|cart_item|tts_mercurius/i.test(target)) {
    return buildErrorResult(target, 'This link points to a TikTok Shop page, not media.', { platform: 'TikTok', platformKey: 'tiktok' });
  }

  if (isTikTokProfileUrl(target)) {
    return fetchTikTokProfilePage(target, { page: 1, pageSize: 8 }, ctx);
  }

  const cleanTarget = target.split('?')[0];

  // 1. Primary POST TikWM API (works reliably for MP4 + multi-image slideshows + live photos)
  const tikwm = await doJson('https://www.tikwm.com/api/', {
    method: 'POST',
    timeoutMs: 14000,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json, text/plain, */*',
      Origin: 'https://www.tikwm.com',
      Referer: 'https://www.tikwm.com/'
    },
    body: `url=${encodeURIComponent(cleanTarget)}&hd=1`
  });

  if (tikwm.ok && tikwm.data?.code === 0 && tikwm.data?.data) {
    const d = tikwm.data.data;
    const lives = Array.isArray(d.live_images) ? d.live_images : [];
    const imgs = Array.isArray(d.images) ? d.images : [];
    const items = [];
    const formats = [];
    const count = Math.max(lives.length, imgs.length);

    for (let idx = 0; idx < count; idx++) {
      const liveUrl = normalizeTikwmUrl(lives[idx]);
      const imgUrl = normalizeTikwmUrl(imgs[idx]);
      if (liveUrl) {
        items.push({ index: idx, type: 'video', url: liveUrl, thumbnail: imgUrl || normalizeTikwmUrl(d.cover), ext: 'mp4', title: `Live Photo ${idx + 1}` });
        formats.push({ id: `live_${idx}`, label: `Live Photo ${idx + 1} (MP4)`, ext: 'mp4', mime: 'video/mp4', quality: 'HD', url: liveUrl, hasVideo: true, hasAudio: false });
      }
      if (imgUrl) {
        items.push({ index: items.length, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg', title: `Slide ${idx + 1}` });
        formats.push({ id: `slide_${idx}`, label: `Slide ${idx + 1} (JPG)`, ext: 'jpg', mime: 'image/jpeg', quality: 'Original', url: imgUrl, hasVideo: false, hasAudio: false });
      }
    }

    const hdPlay = normalizeTikwmUrl(d.hdplay);
    const sdPlay = normalizeTikwmUrl(d.play);
    if (hdPlay) {
      formats.unshift({ id: 'tikwm_hd', label: 'HD Video (No Watermark)', ext: 'mp4', mime: 'video/mp4', quality: '1080p', url: hdPlay, hasVideo: true, hasAudio: true });
    }
    if (sdPlay && sdPlay !== hdPlay) {
      formats.splice(hdPlay ? 1 : 0, 0, { id: 'tikwm_sd', label: 'Standard Video (No Watermark)', ext: 'mp4', mime: 'video/mp4', quality: '720p', url: sdPlay, hasVideo: true, hasAudio: true });
    }
    const musicUrl = normalizeTikwmUrl(d.music_info?.play || d.music);
    if (musicUrl) {
      formats.push({ id: 'tikwm_audio', label: `Audio (${d.music_info?.title || 'Original Sound'})`, ext: 'mp3', mime: 'audio/mpeg', quality: 'Audio', url: musicUrl, hasVideo: false, hasAudio: true });
    }

    if (formats.length) {
      return buildMediaResult({
        engine: 'tiktok_tikwm',
        platform: 'TikTok',
        platformKey: 'tiktok',
        contentType: imgs.length ? 'carousel' : 'video',
        title: d.title || 'TikTok Media',
        author: d.author?.nickname || d.author?.unique_id || '',
        authorHandle: d.author?.unique_id ? `@${d.author.unique_id}` : '',
        caption: d.title || '',
        thumbnail: normalizeTikwmUrl(d.cover) || imgs[0] || '',
        duration: Number(d.duration) || 0,
        stats: {
          likes: d.digg_count || 0,
          comments: d.comment_count || 0,
          shares: d.share_count || 0,
          plays: d.play_count || 0
        },
        items,
        formats,
        sourceUrl: target
      });
    }
  }

  // 2. Secondary API: TikTokIO HTML solver
  const tkio = await doText('https://tiktokio.com/api-tik/html', {
    method: 'POST',
    timeoutMs: 12000,
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://tiktokio.com',
      Referer: 'https://tiktokio.com/'
    },
    body: JSON.stringify({ vid: cleanTarget, prefix: 'tiktokio.com' })
  });
  if (tkio.ok && tkio.body) {
    const ioParsed = parseTikTokIoHtml(tkio.body, target);
    if (ioParsed) return ioParsed;
  }

  // 3. Tertiary SSR HTML (+ optional Cloak-Waguri WAF solve)
  const cookieHeader = ctx.cookieHeader || ctx.cookies || '';
  const res = await doText(target, { headers: cookieHeader ? { Cookie: cookieHeader } : {} });
  let parsed = parseTikTokHtml(res.body, target);
  if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(target, { mode: 'auto', fallbackType: 'cloudflare', captureContent: true });
    if (w.ok && w.html) parsed = parseTikTokHtml(w.html, target);
  }
  if (parsed) return parsed;

  return buildErrorResult(target, 'TikTok extraction blocked or post unavailable. Try Cookie Profile or Native Engine.', {
    platform: 'TikTok',
    platformKey: 'tiktok',
    needsCookies: true,
    engineFallback: 'yt-dlp'
  });
}
