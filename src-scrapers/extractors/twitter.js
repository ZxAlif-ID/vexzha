import { buildErrorResult, buildMediaResult, buildProfileFeedResult } from '../core/normalize.js';

export function parseTwitterStatusId(url) {
  const m = /(?:twitter\.com|x\.com)\/(?:[^/]+|i\/web)\/status\/(\d+)/i.exec(url);
  return m ? m[1] : '';
}

export function isTwitterProfileUrl(url) {
  try {
    const u = new URL(url);
    const p = u.pathname.replace(/\/+$/, '');
    if (!p || p === '/' || /\/status\/\d+/i.test(p)) return false;
    if (/^\/(?:home|explore|notifications|messages|search|settings|i)\b/i.test(p)) return false;
    return /^\/[A-Za-z0-9_]{1,20}(?:\/(?:media|likes|with_replies))?$/.test(p);
  } catch {
    return false;
  }
}

export async function extractTwitterProfile(url, opts = {}, ctx = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const handle = new URL(url).pathname.split('/').filter(Boolean)[0] || 'user';

  const fxUser = await ctx.fetchJson(`https://api.fxtwitter.com/${encodeURIComponent(handle)}`);
  const u = fxUser.ok ? fxUser.data?.user : null;

  return buildProfileFeedResult({
    engine: u ? 'fxtwitter_profile_gated' : 'twitter_profile_gated',
    platform: 'X / Twitter',
    platformKey: 'twitter',
    url: `https://x.com/${handle}`,
    title: u?.name ? `${u.name} (@${handle})` : `@${handle}`,
    author: u?.name || handle,
    handle: `@${handle}`,
    avatar: u?.avatar_url || '',
    bio: u?.description || '',
    stats: {
      followers: Number(u?.followers) || 0,
      following: Number(u?.following) || 0,
      likes: Number(u?.likes) || 0,
      posts: Number(u?.tweets) || 0
    },
    page,
    pageSize,
    hasMore: false,
    nextCursor: null,
    items: [],
    needsCookies: true,
    engineFallback: 'gallery-dl',
    warnings: ['X/Twitter timeline feeds require Cookie Profile sign-in or gallery-dl.']
  });
}

export async function extractTwitter(url, ctx) {
  if (isTwitterProfileUrl(url)) {
    return extractTwitterProfile(url, { page: 1, pageSize: 8 }, ctx);
  }

  const statusId = parseTwitterStatusId(url);
  if (!statusId) {
    return buildErrorResult(url, 'Invalid X/Twitter status URL', { platform: 'X / Twitter', platformKey: 'twitter' });
  }

  // Primary: FxTwitter JSON API (returns full multi-photo, videos, GIFs, polls, article text)
  const fx = await ctx.fetchJson(`https://api.fxtwitter.com/status/${statusId}`);
  const tweet = fx.ok ? fx.data?.tweet : null;

  if (tweet) {
    const items = [];
    const formats = [];
    const media = tweet.media || {};

    if (Array.isArray(media.videos)) {
      media.videos.forEach((v, idx) => {
        if (v.url) {
          items.push({ index: items.length, type: 'video', url: v.url, thumbnail: v.thumbnail_url || '', ext: 'mp4', title: `Video ${idx + 1}` });
          formats.push({
            id: `tw_vid_${idx}`,
            label: `Video ${idx + 1} (${v.type === 'gif' ? 'GIF MP4' : 'HD MP4'})`,
            ext: 'mp4',
            mime: 'video/mp4',
            quality: `${v.width || ''}x${v.height || ''}`.replace(/^x$/, 'HD'),
            url: v.url,
            hasVideo: true,
            hasAudio: v.type !== 'gif'
          });
        }
      });
    }

    if (Array.isArray(media.photos)) {
      media.photos.forEach((p, idx) => {
        if (p.url) {
          const orig = p.url.includes('?') ? p.url : `${p.url}?name=orig`;
          items.push({ index: items.length, type: 'image', url: orig, thumbnail: p.url, ext: 'jpg', title: `Photo ${idx + 1}` });
          formats.push({
            id: `tw_img_${idx}`,
            label: `Photo ${idx + 1} (Original)`,
            ext: 'jpg',
            mime: 'image/jpeg',
            quality: 'Original',
            url: orig,
            hasVideo: false,
            hasAudio: false
          });
        }
      });
    }

    let poll = null;
    if (tweet.poll?.choices) {
      poll = {
        question: tweet.text || 'X Poll',
        totalVotes: String(tweet.poll.total_votes || ''),
        choices: tweet.poll.choices.map((c) => ({ text: c.label, votes: `${c.percentage ?? 0}%` }))
      };
    }

    return buildMediaResult({
      engine: 'fxtwitter_api',
      platform: 'X / Twitter',
      platformKey: 'twitter',
      contentType: items.length > 1 ? 'carousel' : (items[0]?.type || 'community_post'),
      title: tweet.text ? tweet.text.slice(0, 80) : `Post by @${tweet.author?.screen_name || 'user'}`,
      author: tweet.author?.name || '',
      authorHandle: tweet.author?.screen_name ? `@${tweet.author.screen_name}` : '',
      caption: tweet.text || '',
      publishedAt: tweet.created_at || '',
      thumbnail: items[0]?.thumbnail || tweet.author?.avatar_url || '',
      stats: { likes: tweet.likes || 0, reposts: tweet.retweets || 0, replies: tweet.replies || 0 },
      poll,
      items,
      formats,
      sourceUrl: url
    });
  }

  // Fallback: Twitter Syndication JSON
  const syn = await ctx.fetchJson(`https://cdn.syndication.twimg.com/tweet-result?id=${statusId}&lang=en`);
  if (syn.ok && syn.data) {
    const t = syn.data;
    const items = [];
    const formats = [];
    for (const m of (t.mediaDetails || [])) {
      if (m.type === 'video' || m.type === 'animated_gif') {
        const best = (m.video_info?.variants || [])
          .filter((v) => v.content_type === 'video/mp4')
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        if (best?.url) {
          items.push({ index: items.length, type: 'video', url: best.url, thumbnail: m.media_url_https, ext: 'mp4' });
          formats.push({ id: `syn_${items.length}`, label: 'Video MP4', ext: 'mp4', quality: 'HD', url: best.url, hasVideo: true, hasAudio: m.type === 'video' });
        }
      } else if (m.media_url_https) {
        items.push({ index: items.length, type: 'image', url: `${m.media_url_https}?name=orig`, thumbnail: m.media_url_https, ext: 'jpg' });
        formats.push({ id: `syn_${items.length}`, label: 'Photo Original', ext: 'jpg', quality: 'Original', url: `${m.media_url_https}?name=orig`, hasVideo: false, hasAudio: false });
      }
    }
    return buildMediaResult({
      engine: 'twitter_syndication',
      platform: 'X / Twitter',
      platformKey: 'twitter',
      contentType: items.length > 1 ? 'carousel' : (items[0]?.type || 'image'),
      title: (t.text || 'X Post').slice(0, 80),
      author: t.user?.name || '',
      authorHandle: t.user?.screen_name ? `@${t.user.screen_name}` : '',
      caption: t.text || '',
      thumbnail: items[0]?.thumbnail || '',
      items,
      formats,
      sourceUrl: url
    });
  }

  return buildErrorResult(url, 'Could not extract X/Twitter post', {
    platform: 'X / Twitter',
    platformKey: 'twitter',
    needsCookies: true,
    engineFallback: 'gallery-dl'
  });
}
