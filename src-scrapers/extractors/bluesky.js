import { buildErrorResult, buildMediaResult, buildProfileFeedResult } from '../core/normalize.js';

export function isBlueskyProfileUrl(url) {
  const clean = String(url || '').split('?')[0];
  if (/\/post\//i.test(clean)) return false;
  return /bsky\.app\/profile\/[^/?#]+\/?$/i.test(clean);
}

export async function extractBlueskyProfile(url, opts = {}, ctx = {}) {
  const m = /bsky\.app\/profile\/([^/?#]+)/i.exec(url);
  if (!m) {
    return buildErrorResult(url, 'Invalid Bluesky profile URL', { platform: 'Bluesky', platformKey: 'bluesky' });
  }
  const actor = decodeURIComponent(m[1]);
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const cursor = opts.cursor ? String(opts.cursor) : '';

  const feedUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=${pageSize}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
  const [feedRes, profRes] = await Promise.all([
    ctx.fetchJson(feedUrl),
    ctx.fetchJson(`https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`)
  ]);

  if (!feedRes.ok || !Array.isArray(feedRes.data?.feed)) {
    return buildErrorResult(url, 'Bluesky profile feed unavailable', { platform: 'Bluesky', platformKey: 'bluesky' });
  }

  const prof = profRes.ok ? profRes.data : null;
  const firstAuthor = feedRes.data.feed[0]?.post?.author || {};
  const authorName = prof?.displayName || firstAuthor.displayName || prof?.handle || actor;
  const handleStr = prof?.handle || firstAuthor.handle || actor;

  const items = feedRes.data.feed.slice(0, pageSize).map((entry, idx) => {
    const p = entry.post || {};
    const rkey = String(p.uri || '').split('/').pop() || String(idx);
    const pHandle = p.author?.handle || handleStr;
    const postUrl = `https://bsky.app/profile/${pHandle}/post/${rkey}`;
    const emb = p.embed || {};
    const imgs = Array.isArray(emb.images) ? emb.images : [];
    const hasVideo = Boolean(emb.playlist);
    const mediaType = hasVideo ? 'video' : (imgs.length > 1 ? 'carousel' : 'image');
    const thumb = emb.thumbnail || imgs[0]?.thumb || imgs[0]?.fullsize || '';
    const dlUrl = emb.playlist || imgs[0]?.fullsize || '';
    return {
      id: rkey,
      url: postUrl,
      title: (p.record?.text || 'Bluesky Post').slice(0, 80),
      thumbnail: thumb,
      duration: 0,
      mediaType,
      downloadUrl: dlUrl,
      stats: {
        likes: Number(p.likeCount) || 0,
        reposts: Number(p.repostCount) || 0,
        replies: Number(p.replyCount) || 0
      }
    };
  });

  const nextCursor = feedRes.data?.cursor || null;
  return buildProfileFeedResult({
    engine: 'bluesky_atproto_feed',
    platform: 'Bluesky',
    platformKey: 'bluesky',
    url: `https://bsky.app/profile/${handleStr}`,
    title: `${authorName} (@${handleStr})`,
    author: authorName,
    handle: `@${handleStr}`,
    avatar: prof?.avatar || firstAuthor.avatar || '',
    bio: prof?.description || '',
    stats: {
      followers: Number(prof?.followersCount) || 0,
      following: Number(prof?.followsCount) || 0,
      posts: Number(prof?.postsCount) || items.length
    },
    page,
    pageSize,
    hasMore: Boolean(nextCursor),
    nextCursor,
    items
  });
}

export async function extractBluesky(url, ctx) {
  if (isBlueskyProfileUrl(url)) {
    return extractBlueskyProfile(url, { page: 1, pageSize: 8 }, ctx);
  }

  const m = /bsky\.app\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/i.exec(url);
  if (!m) {
    return buildErrorResult(url, 'Invalid Bluesky post URL', { platform: 'Bluesky', platformKey: 'bluesky' });
  }
  const [, actor, rkey] = m;
  let did = actor;
  if (!actor.startsWith('did:')) {
    const resolved = await ctx.fetchJson(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`);
    if (resolved.ok && resolved.data?.did) did = resolved.data.did;
  }

  const atUri = `at://${did}/app.bsky.feed.post/${rkey}`;
  const thread = await ctx.fetchJson(`https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=0`);
  const post = thread.ok ? thread.data?.thread?.post : null;
  if (!post) {
    return buildErrorResult(url, 'Bluesky post not found', { platform: 'Bluesky', platformKey: 'bluesky' });
  }

  const items = [];
  const formats = [];
  const embed = post.embed || {};

  if (Array.isArray(embed.images)) {
    embed.images.forEach((img, idx) => {
      if (img.fullsize) {
        items.push({ index: idx, type: 'image', url: img.fullsize, thumbnail: img.thumb || img.fullsize, ext: 'jpg', title: img.alt || `Image ${idx + 1}` });
        formats.push({ id: `bsky_img_${idx}`, label: `Image ${idx + 1} (Original)`, ext: 'jpg', quality: 'Original', url: img.fullsize, hasVideo: false, hasAudio: false });
      }
    });
  }

  if (embed.playlist) {
    items.push({ index: items.length, type: 'video', url: embed.playlist, thumbnail: embed.thumbnail || '', ext: 'm3u8' });
    formats.push({ id: 'bsky_hls', label: 'Video HLS (.m3u8)', ext: 'm3u8', quality: 'HD', url: embed.playlist, hasVideo: true, hasAudio: true, isHls: true });
  }

  return buildMediaResult({
    engine: 'bluesky_atproto',
    platform: 'Bluesky',
    platformKey: 'bluesky',
    contentType: items.length > 1 ? 'carousel' : (items[0]?.type || 'community_post'),
    title: (post.record?.text || 'Bluesky Post').slice(0, 80),
    author: post.author?.displayName || post.author?.handle || actor,
    authorHandle: post.author?.handle ? `@${post.author.handle}` : '',
    caption: post.record?.text || '',
    thumbnail: items[0]?.thumbnail || post.author?.avatar || '',
    stats: { likes: post.likeCount || 0, reposts: post.repostCount || 0, replies: post.replyCount || 0 },
    items,
    formats,
    sourceUrl: url
  });
}
