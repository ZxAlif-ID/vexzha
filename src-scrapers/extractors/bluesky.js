import { buildErrorResult, buildMediaResult } from '../core/normalize.js';

export async function extractBluesky(url, ctx) {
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
