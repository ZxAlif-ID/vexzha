import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

export function isInstagramProfileUrl(url) {
  try {
    const u = new URL(url);
    const p = u.pathname.replace(/\/+$/, '');
    if (!p || p === '/') return false;
    if (/^\/(?:p|reel|tv|stories|explore|accounts)\b/i.test(p)) return false;
    return /^\/[A-Za-z0-9._]+$/.test(p);
  } catch {
    return false;
  }
}

export async function extractInstagramProfile(url, opts = {}, ctx = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;
  const username = new URL(url).pathname.replace(/^\/+|\/+$/g, '');

  const cookieHeader = ctx.cookieHeader || ctx.cookies || '';
  const apiRes = await ctx.fetchJson(
    `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
    {
      mobile: true,
      headers: {
        'X-IG-App-ID': '936619743392459',
        ...(cookieHeader ? { Cookie: cookieHeader } : {})
      }
    }
  );
  const user = apiRes.data?.data?.user;
  if (user) {
    const edges = user.edge_owner_to_timeline_media?.edges || [];
    const mapped = edges.map((e, idx) => {
      const n = e.node || {};
      const isVid = Boolean(n.is_video && n.video_url);
      return {
        id: String(n.shortcode || n.id || idx),
        url: n.shortcode ? `https://www.instagram.com/p/${n.shortcode}/` : url,
        title: n.edge_media_to_caption?.edges?.[0]?.node?.text?.slice(0, 80) || `@${username} post`,
        thumbnail: n.thumbnail_src || n.display_url || '',
        duration: 0,
        mediaType: n.__typename === 'GraphSidecar' ? 'carousel' : (isVid ? 'video' : 'image'),
        downloadUrl: isVid ? n.video_url : (n.display_url || ''),
        stats: {
          likes: Number(n.edge_liked_by?.count ?? n.edge_media_preview_like?.count) || 0,
          comments: Number(n.edge_media_to_comment?.count) || 0
        }
      };
    });
    const sliced = mapped.slice(offset, offset + pageSize);
    const hasMore = offset + pageSize < mapped.length;
    return buildProfileFeedResult({
      engine: 'instagram_profile_api',
      platform: 'Instagram',
      platformKey: 'instagram',
      url: `https://www.instagram.com/${username}/`,
      title: user.full_name ? `${user.full_name} (@${username})` : `@${username}`,
      author: user.full_name || username,
      handle: `@${username}`,
      avatar: user.profile_pic_url_hd || user.profile_pic_url || '',
      bio: user.biography || '',
      stats: {
        followers: Number(user.edge_followed_by?.count) || 0,
        following: Number(user.edge_follow?.count) || 0,
        posts: Number(user.edge_owner_to_timeline_media?.count) || mapped.length
      },
      page,
      pageSize,
      hasMore,
      nextCursor: hasMore ? String(offset + pageSize) : null,
      items: sliced,
      needsCookies: sliced.length === 0,
      engineFallback: 'gallery-dl'
    });
  }

  return buildProfileFeedResult({
    engine: 'instagram_profile_gated',
    platform: 'Instagram',
    platformKey: 'instagram',
    url: `https://www.instagram.com/${username}/`,
    title: `@${username}`,
    author: username,
    handle: `@${username}`,
    page,
    pageSize,
    hasMore: false,
    nextCursor: null,
    items: [],
    needsCookies: true,
    engineFallback: 'gallery-dl',
    warnings: ['Instagram profile feed requires Cookie Profile sign-in or gallery-dl.']
  });
}

export function parseInstagramHtml(html, sourceUrl) {
  const items = [];
  const formats = [];

  // Check embedded JSON (shortcode_media / xdt_shortcode_media)
  const json =
    extractBalancedJson(html, /"shortcode_media"\s*:\s*/) ||
    extractBalancedJson(html, /"xdt_shortcode_media"\s*:\s*/);

  if (json) {
    const owner = json.owner?.username || '';
    const caption = json.edge_media_to_caption?.edges?.[0]?.node?.text || '';
    const edges = json.edge_sidecar_to_children?.edges;

    if (Array.isArray(edges) && edges.length) {
      edges.forEach((edge, idx) => {
        const node = edge.node || {};
        const isVid = Boolean(node.is_video && node.video_url);
        const mediaUrl = isVid ? node.video_url : (node.display_url || '');
        if (mediaUrl) {
          items.push({
            index: idx,
            type: isVid ? 'video' : 'image',
            url: mediaUrl,
            thumbnail: node.display_url || mediaUrl,
            ext: isVid ? 'mp4' : 'jpg',
            title: `Carousel item ${idx + 1}`
          });
          formats.push({
            id: `ig_${idx}`,
            label: `Slide ${idx + 1} (${isVid ? 'MP4' : 'JPG'})`,
            ext: isVid ? 'mp4' : 'jpg',
            quality: 'Original',
            url: mediaUrl,
            hasVideo: isVid,
            hasAudio: isVid
          });
        }
      });
    } else if (json.video_url || json.display_url) {
      const isVid = Boolean(json.is_video && json.video_url);
      const mediaUrl = isVid ? json.video_url : json.display_url;
      items.push({
        index: 0,
        type: isVid ? 'video' : 'image',
        url: mediaUrl,
        thumbnail: json.display_url || mediaUrl,
        ext: isVid ? 'mp4' : 'jpg',
        title: caption.slice(0, 60) || 'Instagram Media'
      });
      formats.push({
        id: 'ig_main',
        label: isVid ? 'Video MP4 (Original)' : 'Image JPG (Original)',
        ext: isVid ? 'mp4' : 'jpg',
        quality: 'Original',
        url: mediaUrl,
        hasVideo: isVid,
        hasAudio: isVid
      });
    }

    if (formats.length) {
      return buildMediaResult({
        engine: 'instagram_embed_json',
        platform: 'Instagram',
        platformKey: 'instagram',
        contentType: items.length > 1 ? 'carousel' : (items[0]?.type || 'image'),
        title: caption ? caption.slice(0, 80) : `Instagram @${owner || 'post'}`,
        author: owner,
        authorHandle: owner ? `@${owner}` : '',
        caption,
        thumbnail: items[0]?.thumbnail || '',
        items,
        formats,
        sourceUrl
      });
    }
  }

  // Fallback OpenGraph tags from embed page
  const ogVid = /<meta\s+property="og:video"\s+content="([^"]+)"/i.exec(html);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(html);
  const ogDesc = /<meta\s+property="og:description"\s+content="([^"]+)"/i.exec(html);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(html);

  const mediaUrl = ogVid ? decodeHtmlEntities(ogVid[1]) : (ogImg ? decodeHtmlEntities(ogImg[1]) : '');
  if (!mediaUrl) return null;

  const isVid = Boolean(ogVid);
  return buildMediaResult({
    engine: 'instagram_og',
    platform: 'Instagram',
    platformKey: 'instagram',
    contentType: isVid ? 'video' : 'image',
    title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Instagram Post',
    caption: ogDesc ? decodeHtmlEntities(ogDesc[1]) : '',
    thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : mediaUrl,
    items: [{ index: 0, type: isVid ? 'video' : 'image', url: mediaUrl, thumbnail: ogImg ? decodeHtmlEntities(ogImg[1]) : mediaUrl, ext: isVid ? 'mp4' : 'jpg' }],
    formats: [{ id: 'ig_og', label: isVid ? 'Video MP4' : 'Image JPG', ext: isVid ? 'mp4' : 'jpg', quality: 'Original', url: mediaUrl, hasVideo: isVid, hasAudio: isVid }],
    sourceUrl
  });
}

export async function extractInstagram(url, ctx) {
  if (isInstagramProfileUrl(url)) {
    return extractInstagramProfile(url, { page: 1, pageSize: 8 }, ctx);
  }
  const clean = url.split('?')[0].replace(/\/+$/, '');
  const scMatch = /\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/.exec(clean);
  const embedUrl = scMatch ? `https://www.instagram.com/p/${scMatch[1]}/embed/captioned/` : url;

  const cookieHeader = ctx.cookieHeader || ctx.cookies || '';
  let res = await ctx.fetchText(embedUrl, { mobile: true, headers: cookieHeader ? { Cookie: cookieHeader } : {} });
  let parsed = parseInstagramHtml(res.body, url);

  if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(embedUrl, { mode: 'auto', captureContent: true });
    if (w.ok && w.html) parsed = parseInstagramHtml(w.html, url);
  }
  if (parsed) return parsed;

  if (scMatch) {
    const ddRes = await ctx.fetchText(`https://d.ddinstagram.com/p/${scMatch[1]}/`);
    const ddParsed = parseInstagramHtml(ddRes.body, url);
    if (ddParsed) return ddParsed;
  }

  return buildErrorResult(url, 'Instagram media requires cookies or Cloak-Waguri session', {
    platform: 'Instagram',
    platformKey: 'instagram',
    needsCookies: true,
    engineFallback: 'gallery-dl'
  });
}
