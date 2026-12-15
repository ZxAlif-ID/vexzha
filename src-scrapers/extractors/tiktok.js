import { buildErrorResult, buildMediaResult, extractBalancedJson } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

export function parseTikTokHtml(html, sourceUrl) {
  const rehydration = extractBalancedJson(html, /<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>/);
  const scope = rehydration?.__DEFAULT_SCOPE__;
  const item = scope?.['webapp.video-detail']?.itemInfo?.itemStruct;
  if (!item) {
    const userInfo = scope?.['webapp.user-detail']?.userInfo;
    const u = userInfo?.user;
    if (!u) return null;
    const nick = u.nickname || u.uniqueId || 'TikTok Creator';
    const uid = u.uniqueId || '';
    const avatar = u.avatarLarger || u.avatarMedium || u.avatarThumb || '';
    const stats = userInfo.stats || {};
    const bio = u.signature || '';
    const summary = [
      bio,
      stats.followerCount ? `${stats.followerCount} followers` : '',
      stats.videoCount ? `${stats.videoCount} videos` : ''
    ].filter(Boolean).join(' · ');
    return buildMediaResult({
      engine: 'tiktok_profile_ssr',
      platform: 'TikTok',
      platformKey: 'tiktok',
      contentType: 'profile',
      title: uid ? `${nick} (@${uid})` : nick,
      author: nick,
      authorHandle: uid ? `@${uid}` : '',
      caption: summary,
      thumbnail: avatar,
      stats: {
        followers: stats.followerCount || 0,
        following: stats.followingCount || 0,
        likes: stats.heartCount || 0,
        videos: stats.videoCount || 0
      },
      items: avatar ? [{ index: 0, type: 'image', url: avatar, thumbnail: avatar, ext: 'jpg', title: `${nick} Avatar` }] : [],
      formats: avatar ? [{ id: 'tt_avatar', label: 'Profile Avatar (HD)', ext: 'jpg', quality: 'Original', url: avatar, hasVideo: false, hasAudio: false }] : [],
      sourceUrl
    });
  }

  const author = item.author?.nickname || item.author?.uniqueId || 'TikTok Creator';
  const authorHandle = item.author?.uniqueId ? `@${item.author.uniqueId}` : '';
  const caption = item.desc || '';
  const items = [];
  const formats = [];

  // Photo slideshow / carousel post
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

export async function extractTikTok(url, ctx) {
  const target = url.includes('vt.tiktok.com') || url.includes('vm.tiktok.com')
    ? await ctx.resolveRedirects(url)
    : url;

  let res = await ctx.fetchText(target, { headers: { Cookie: ctx.cookies || '' } });
  let parsed = parseTikTokHtml(res.body, target);

  if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(target, { mode: 'auto', fallbackType: 'cloudflare', captureContent: true });
    if (w.ok && w.html) parsed = parseTikTokHtml(w.html, target);
  }
  if (parsed) return parsed;

  // Public TikWM JSON API fallback (handles photo slides + no-WM MP4)
  const tikwm = await ctx.fetchJson(`https://www.tikwm.com/api/?url=${encodeURIComponent(target)}&hd=1`);
  if (tikwm.ok && tikwm.data?.code === 0 && tikwm.data?.data) {
    const d = tikwm.data.data;
    const items = (d.images || []).map((imgUrl, idx) => ({
      index: idx,
      type: 'image',
      url: imgUrl,
      thumbnail: imgUrl,
      ext: 'jpg',
      title: `Slide ${idx + 1}`
    }));
    const formats = items.map((it, idx) => ({
      id: `slide_${idx}`,
      label: `Slide ${idx + 1}`,
      ext: 'jpg',
      quality: 'Original',
      url: it.url,
      hasVideo: false,
      hasAudio: false
    }));
    if (d.hdplay || d.play) {
      formats.unshift({
        id: 'tikwm_hd',
        label: 'HD Video (No Watermark)',
        ext: 'mp4',
        mime: 'video/mp4',
        quality: d.hdplay ? 'HD' : 'SD',
        url: d.hdplay || d.play,
        hasVideo: true,
        hasAudio: true
      });
    }
    if (d.music) {
      formats.push({
        id: 'tikwm_audio',
        label: 'Original Audio (MP3)',
        ext: 'mp3',
        mime: 'audio/mpeg',
        quality: 'Audio',
        url: d.music,
        hasVideo: false,
        hasAudio: true
      });
    }
    return buildMediaResult({
      engine: 'tiktok_tikwm',
      platform: 'TikTok',
      platformKey: 'tiktok',
      contentType: items.length ? 'carousel' : 'video',
      title: d.title || 'TikTok Media',
      author: d.author?.nickname || '',
      authorHandle: d.author?.unique_id ? `@${d.author.unique_id}` : '',
      caption: d.title || '',
      thumbnail: d.cover || items[0]?.url || '',
      duration: Number(d.duration) || 0,
      items,
      formats,
      sourceUrl: target
    });
  }

  return buildErrorResult(target, 'TikTok extraction blocked or post unavailable', { platform: 'TikTok', platformKey: 'tiktok' });
}
