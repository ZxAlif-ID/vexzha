import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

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
  const clean = url.split('?')[0].replace(/\/+$/, '');
  const scMatch = /\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/.exec(clean);
  const embedUrl = scMatch ? `https://www.instagram.com/p/${scMatch[1]}/embed/captioned/` : url;

  let res = await ctx.fetchText(embedUrl, { mobile: true, headers: { Cookie: ctx.cookies || '' } });
  let parsed = parseInstagramHtml(res.body, url);

  if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
    const w = await ctx.waguri.solveAndFetch(embedUrl, { mode: 'auto', captureContent: true });
    if (w.ok && w.html) parsed = parseInstagramHtml(w.html, url);
  }
  if (parsed) return parsed;

  // ddinstagram / direct fallback
  if (scMatch) {
    const ddRes = await ctx.fetchText(`https://d.ddinstagram.com/p/${scMatch[1]}/`);
    const ddParsed = parseInstagramHtml(ddRes.body, url);
    if (ddParsed) return ddParsed;
  }

  return buildErrorResult(url, 'Instagram media requires cookies or Cloak-Waguri session', { platform: 'Instagram', platformKey: 'instagram' });
}
