import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities } from '../core/normalize.js';

export function isRedditProfileUrl(url) {
  const clean = String(url || '').split('?')[0];
  if (/\/comments\//i.test(clean)) return false;
  return /reddit\.com\/(?:user|u|r)\/[^/?#]+(?:\/(?:submitted|posts|hot|new|top|rising))?\/?$/i.test(clean);
}

export function parseRedditPostData(post, sourceUrl) {
  if (!post) return null;
  const target = post.crosspost_parent_list?.[0] || post;
  const items = [];
  const formats = [];

  // 1. Multi-Image Gallery (gallery_data + media_metadata)
  if (target.is_gallery && target.media_metadata) {
    const order = target.gallery_data?.items?.map((x) => x.media_id) || Object.keys(target.media_metadata);
    order.forEach((id, idx) => {
      const meta = target.media_metadata[id];
      if (!meta || meta.status !== 'valid') return;
      const rawUrl = decodeHtmlEntities(meta.s?.u || meta.s?.gif || '');
      if (!rawUrl) return;
      const ext = (meta.m || 'image/jpeg').split('/').pop().replace('jpeg', 'jpg');
      items.push({ index: idx, type: 'image', url: rawUrl, thumbnail: rawUrl, ext, title: `Gallery ${idx + 1}` });
      formats.push({ id: `red_img_${idx}`, label: `Image ${idx + 1} (Original)`, ext, quality: 'Original', url: rawUrl, hasVideo: false, hasAudio: false });
    });
  }

  // 2. Reddit Hosted Video (DASH + audio hint)
  const rv = target.secure_media?.reddit_video || target.media?.reddit_video;
  if (rv?.fallback_url) {
    const vidUrl = decodeHtmlEntities(rv.fallback_url);
    const hlsUrl = rv.hls_url ? decodeHtmlEntities(rv.hls_url) : '';
    const base = vidUrl.split('/DASH_')[0];
    const audioUrl = base ? `${base}/DASH_audio.mp4` : '';

    if (hlsUrl) {
      formats.push({ id: 'red_hls', label: 'HLS Video + Audio (.m3u8)', ext: 'm3u8', quality: `${rv.height || 720}p`, url: hlsUrl, hasVideo: true, hasAudio: !rv.is_gif, isHls: true });
    }
    formats.push({ id: 'red_mp4', label: `Video MP4 (${rv.height || 'HD'}p)`, ext: 'mp4', quality: `${rv.height || 720}p`, url: vidUrl, hasVideo: true, hasAudio: false });
    if (audioUrl && !rv.is_gif) {
      formats.push({ id: 'red_audio', label: 'Audio Track (M4A)', ext: 'm4a', quality: 'Audio', url: audioUrl, hasVideo: false, hasAudio: true });
    }
    items.push({ index: items.length, type: 'video', url: hlsUrl || vidUrl, thumbnail: decodeHtmlEntities(target.thumbnail || ''), ext: 'mp4' });
  }

  // 3. Direct image / GIF post
  if (!formats.length && target.url_overridden_by_dest && /\.(?:jpg|jpeg|png|webp|gif|mp4)(?:\?.*)?$/i.test(target.url_overridden_by_dest)) {
    const direct = decodeHtmlEntities(target.url_overridden_by_dest);
    const ext = direct.split('?')[0].split('.').pop().toLowerCase();
    const isVid = ext === 'mp4';
    items.push({ index: 0, type: isVid ? 'video' : 'image', url: direct, thumbnail: direct, ext });
    formats.push({ id: 'red_direct', label: `Original (${ext.toUpperCase()})`, ext, quality: 'Original', url: direct, hasVideo: isVid, hasAudio: isVid });
  }

  if (!formats.length) return null;

  return buildMediaResult({
    engine: 'reddit_json',
    platform: 'Reddit',
    platformKey: 'reddit',
    contentType: items.length > 1 ? 'carousel' : items[0].type,
    isAdult: Boolean(target.over_18),
    title: target.title || 'Reddit Media',
    author: target.author ? `u/${target.author}` : '',
    authorHandle: target.subreddit_name_prefixed || '',
    caption: target.selftext || '',
    thumbnail: decodeHtmlEntities(target.thumbnail || items[0]?.thumbnail || ''),
    duration: Number(rv?.duration) || 0,
    stats: { score: target.score || 0, comments: target.num_comments || 0 },
    items,
    formats,
    sourceUrl
  });
}

export async function extractRedditProfile(url, opts = {}, ctx = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const cursor = opts.cursor ? String(opts.cursor) : '';
  const cleanBase = url.split('?')[0].replace(/\/+$/, '');
  const jsonUrl = `${cleanBase}.json?limit=${pageSize}&raw_json=1${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`;

  const res = await ctx.fetchJson(jsonUrl, { headers: { Accept: 'application/json' } });
  const listing = res.ok ? res.data?.data : null;
  if (!listing || !Array.isArray(listing.children)) {
    return buildErrorResult(url, 'Reddit feed unavailable or rate-limited', { platform: 'Reddit', platformKey: 'reddit' });
  }

  const m = /reddit\.com\/(user|u|r)\/([^/?#]+)/i.exec(cleanBase);
  const kind = m?.[1]?.toLowerCase() === 'r' ? 'r' : 'u';
  const name = m?.[2] || 'reddit';
  const handle = `${kind}/${name}`;

  const items = [];
  for (const child of listing.children) {
    const d = child?.data;
    if (!d) continue;
    const postUrl = d.permalink ? `https://www.reddit.com${d.permalink}` : (d.url || cleanBase);
    const parsed = parseRedditPostData(d, postUrl);
    const previewThumb = decodeHtmlEntities(d.preview?.images?.[0]?.source?.url || '');
    const thumb = parsed?.thumbnail || (previewThumb || (/^https?:\/\//i.test(d.thumbnail || '') ? d.thumbnail : ''));
    const dlUrl = parsed?.formats?.[0]?.url || (/\.(?:jpg|jpeg|png|webp|gif|mp4)(?:\?.*)?$/i.test(d.url || '') ? decodeHtmlEntities(d.url) : '');
    const mediaType = parsed?.contentType === 'carousel'
      ? 'carousel'
      : (parsed?.contentType === 'video' || d.is_video ? 'video' : 'image');

    items.push({
      id: String(d.id || d.name || items.length),
      url: postUrl,
      title: d.title || 'Reddit Post',
      thumbnail: thumb,
      duration: Number(d.secure_media?.reddit_video?.duration || d.media?.reddit_video?.duration || 0),
      mediaType,
      downloadUrl: dlUrl,
      stats: {
        likes: Number(d.score) || 0,
        comments: Number(d.num_comments) || 0
      }
    });
    if (items.length >= pageSize) break;
  }

  const nextCursor = listing.after || null;
  return buildProfileFeedResult({
    engine: 'reddit_feed_json',
    platform: 'Reddit',
    platformKey: 'reddit',
    url: cleanBase,
    title: handle,
    author: handle,
    handle,
    avatar: items[0]?.thumbnail || '',
    bio: '',
    stats: { posts: items.length },
    page,
    pageSize,
    hasMore: Boolean(nextCursor),
    nextCursor,
    items
  });
}

export async function extractReddit(url, ctx) {
  const target = url.includes('redd.it') && !url.includes('v.redd.it') && !url.includes('i.redd.it')
    ? await ctx.resolveRedirects(url)
    : url;

  if (target.includes('i.redd.it/') || target.includes('v.redd.it/')) {
    const isVid = target.includes('v.redd.it/');
    const mediaUrl = isVid ? `${target.replace(/\/+$/, '')}/HLSPlaylist.m3u8` : target;
    return buildMediaResult({
      engine: 'reddit_cdn',
      platform: 'Reddit',
      platformKey: 'reddit',
      contentType: isVid ? 'video' : 'image',
      title: 'Reddit Direct Media',
      items: [{ index: 0, type: isVid ? 'video' : 'image', url: mediaUrl, thumbnail: '', ext: isVid ? 'm3u8' : 'jpg' }],
      formats: [{ id: 'red_cdn', label: isVid ? 'HLS Stream' : 'Direct Image', ext: isVid ? 'm3u8' : 'jpg', quality: 'Original', url: mediaUrl, hasVideo: isVid, hasAudio: isVid, isHls: isVid }],
      sourceUrl: target
    });
  }

  if (isRedditProfileUrl(target)) {
    return extractRedditProfile(target, { page: 1, pageSize: 8 }, ctx);
  }

  const jsonUrl = target.split('?')[0].replace(/\/+$/, '') + '.json?raw_json=1';
  const res = await ctx.fetchJson(jsonUrl, { headers: { Accept: 'application/json' } });
  const post = res.ok ? res.data?.[0]?.data?.children?.[0]?.data : null;
  const parsed = parseRedditPostData(post, target);
  if (parsed) return parsed;

  return buildErrorResult(target, 'Reddit submission has no downloadable media or rate-limited', { platform: 'Reddit', platformKey: 'reddit' });
}
