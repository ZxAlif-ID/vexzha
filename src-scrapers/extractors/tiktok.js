import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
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

function buildProfileResult({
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
  stats = {}
}) {
  const nick = displayName || username || 'TikTok Creator';
  const uid = String(username || '').replace(/^@+/, '');
  const handle = uid ? `@${uid}` : '';
  const profileUrl = uid ? `https://www.tiktok.com/@${uid}` : sourceUrl;
  const followers = Number(stats.followers ?? stats.followerCount ?? 0) || 0;
  const following = Number(stats.following ?? stats.followingCount ?? 0) || 0;
  const likes = Number(stats.likes ?? stats.heartCount ?? 0) || 0;
  const videos = Number(stats.videos ?? stats.videoCount ?? 0) || 0;

  return buildMediaResult({
    engine,
    platform: 'TikTok',
    platformKey: 'tiktok',
    contentType: 'profile',
    title: handle ? `${nick} (${handle})` : nick,
    author: nick,
    authorHandle: handle,
    caption: bio,
    publishedAt: createdAt,
    thumbnail: avatarUrl,
    stats: { followers, following, likes, videos },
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
    },
    items: avatarUrl ? [{ index: 0, type: 'image', url: avatarUrl, thumbnail: avatarUrl, ext: 'jpg', title: `${nick} Avatar` }] : [],
    formats: avatarUrl ? [{ id: 'tt_avatar', label: 'Profile Avatar (HD)', ext: 'jpg', quality: 'HD 1080p', url: avatarUrl, hasVideo: false, hasAudio: false }] : [],
    sourceUrl: profileUrl
  });
}

export function parseTikTokHtml(html, sourceUrl) {
  const rehydration = extractBalancedJson(html, /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>/);
  const scope = rehydration?.__DEFAULT_SCOPE__;
  const item = scope?.['webapp.video-detail']?.itemInfo?.itemStruct;
  if (!item) {
    const userInfo = scope?.['webapp.user-detail']?.userInfo;
    const u = userInfo?.user;
    if (!u) return null;
    const stats = userInfo.stats || {};
    return buildProfileResult({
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
      stats
    });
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

export async function lookupTikTokProfile(input, ctx = {}) {
  const handle = extractTikTokHandle(input);
  const profileUrl = handle ? `https://www.tiktok.com/@${handle}` : String(input || '').trim();
  if (!handle && !/^https?:\/\//i.test(profileUrl)) {
    return buildErrorResult(String(input || ''), 'Enter a valid TikTok @username or profile URL.', {
      platform: 'TikTok',
      platformKey: 'tiktok'
    });
  }

  const doJson = ctx.fetchJson || ((u, o = {}) => fetchJson(u, { transport: ctx.transport, ...o }));
  const doText = ctx.fetchText || ((u, o = {}) => fetchText(u, { transport: ctx.transport, ...o }));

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
      return buildProfileResult({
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
        stats: p.counts || p.stats || {}
      });
    }

    const rateLimited = res.status === 429 || d?.status === 'rate_limited' || d?.status === 'daily_limit' || d?.errorReason === 'budget';
    if (!rateLimited || attempt === 2) break;
    if (typeof ctx.transport !== 'function') {
      const waitSec = Math.min(Math.max(Number(d?.retryAfterSeconds) || 2, 1), 3);
      await new Promise((r) => setTimeout(r, waitSec * 1000));
    }
  }

  // Fallback: TikTok SSR HTML (works with cookies or local mock)
  const htmlRes = await doText(profileUrl, {
    headers: ctx.cookies ? { Cookie: ctx.cookies } : {}
  });
  let parsed = parseTikTokHtml(htmlRes.body, profileUrl);
  if (!parsed && (isWafChallenge(htmlRes.status, htmlRes.headers, htmlRes.body) || !htmlRes.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(profileUrl, { mode: 'auto', fallbackType: 'cloudflare', captureContent: true });
    if (w.ok && w.html) parsed = parseTikTokHtml(w.html, profileUrl);
  }
  if (parsed) return parsed;

  return buildErrorResult(profileUrl, 'TikTok profile lookup temporarily rate-limited or private. Try again in a few seconds.', {
    platform: 'TikTok',
    platformKey: 'tiktok'
  });
}

function normalizeTikwmUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('/')) return `https://www.tikwm.com${s}`;
  return s;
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

  // Direct profile URLs go cleanly to lookupTikTokProfile
  if (isTikTokProfileUrl(target)) {
    return lookupTikTokProfile(target, ctx);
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
  const res = await doText(target, { headers: ctx.cookies ? { Cookie: ctx.cookies } : {} });
  let parsed = parseTikTokHtml(res.body, target);
  if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(target, { mode: 'auto', fallbackType: 'cloudflare', captureContent: true });
    if (w.ok && w.html) parsed = parseTikTokHtml(w.html, target);
  }
  if (parsed) return parsed;

  return buildErrorResult(target, 'TikTok extraction blocked or post unavailable. Try Live WebView Sniffer.', {
    platform: 'TikTok',
    platformKey: 'tiktok'
  });
}
