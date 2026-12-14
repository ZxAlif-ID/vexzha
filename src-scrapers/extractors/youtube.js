import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

function runsToText(obj) {
  if (!obj) return '';
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (Array.isArray(obj.runs)) return obj.runs.map((r) => r.text || '').join('');
  return '';
}

function bestThumb(thumbs) {
  if (!Array.isArray(thumbs) || !thumbs.length) return '';
  const sorted = [...thumbs].sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
  let url = sorted[0]?.url || '';
  if (url.startsWith('//')) url = 'https:' + url;
  // Upgrade Googleusercontent/yt3 cropped sizing to full original when present
  if (url.includes('yt3.ggpht.com') && /=s\d+/.test(url)) {
    url = url.replace(/=s\d+[^?&#]*/, '=s0');
  }
  return url;
}

function findRenderers(node, targetKey, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const item of node) findRenderers(item, targetKey, acc);
    return acc;
  }
  if (Object.prototype.hasOwnProperty.call(node, targetKey)) {
    acc.push(node[targetKey]);
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') findRenderers(val, targetKey, acc);
  }
  return acc;
}

export function isYouTubeCommunityPostUrl(url) {
  return /youtube\.com\/(?:post\/|channel\/[^/]+\/community|@[^/]+\/community|c\/[^/]+\/community)/i.test(url);
}

export function extractYouTubeVideoId(url) {
  const m =
    /[?&]v=([A-Za-z0-9_-]{11})/.exec(url) ||
    /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(url) ||
    /youtube\.com\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/.exec(url);
  return m ? m[1] : '';
}

export function parseYouTubeCommunityHtml(html, sourceUrl) {
  const initialData = extractBalancedJson(html, /(?:var\s+ytInitialData|window\["ytInitialData"\])\s*=\s*/);
  if (!initialData) return null;

  const posts = findRenderers(initialData, 'backstagePostRenderer');
  const sharedPosts = findRenderers(initialData, 'sharedPostRenderer');
  const post = posts[0] || sharedPosts[0];
  if (!post) return null;

  const author = runsToText(post.authorText) || 'YouTube Creator';
  const authorHandle = post.authorEndpoint?.browseEndpoint?.canonicalBaseUrl?.replace(/^\//, '') || '';
  const caption = runsToText(post.contentText);
  const publishedAt = runsToText(post.publishedTimeText);
  const likes = runsToText(post.voteCount) || post.voteStatus || '';

  const items = [];
  const att = post.backstageAttachment || {};

  // 1. Single Backstage Image
  if (att.backstageImageRenderer?.image?.thumbnails) {
    const imgUrl = bestThumb(att.backstageImageRenderer.image.thumbnails);
    if (imgUrl) {
      items.push({ index: 0, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg', title: `${author} post image` });
    }
  }

  // 2. Multi-Image Carousel (postMultiImageRenderer)
  if (Array.isArray(att.postMultiImageRenderer?.images)) {
    att.postMultiImageRenderer.images.forEach((entry, idx) => {
      const thumbs = entry?.backstageImageRenderer?.image?.thumbnails;
      const imgUrl = bestThumb(thumbs);
      if (imgUrl) {
        items.push({
          index: idx,
          type: 'image',
          url: imgUrl,
          thumbnail: imgUrl,
          ext: 'jpg',
          title: `${author} image ${idx + 1}`
        });
      }
    });
  }

  // 3. Poll (pollRenderer)
  let poll = null;
  if (att.pollRenderer) {
    const pr = att.pollRenderer;
    const choices = (pr.choices || []).map((c) => {
      const imgUrl = c.image?.thumbnails ? bestThumb(c.image.thumbnails) : '';
      if (imgUrl) {
        items.push({ index: items.length, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg', title: runsToText(c.text) || 'Poll option' });
      }
      return {
        text: runsToText(c.text),
        votes: runsToText(c.votePercentageIfSelected) || runsToText(c.numVotes) || '',
        imageUrl: imgUrl
      };
    });
    poll = {
      question: caption || 'Community Poll',
      totalVotes: runsToText(pr.totalVotes) || '',
      choices
    };
  }

  // 4. Attached Video
  const attachedVideo = att.videoRenderer;
  const formats = [];
  if (attachedVideo?.videoId) {
    const vidUrl = `https://www.youtube.com/watch?v=${attachedVideo.videoId}`;
    items.push({
      index: items.length,
      type: 'video_ref',
      url: vidUrl,
      thumbnail: bestThumb(attachedVideo.thumbnail?.thumbnails),
      ext: 'mp4',
      title: runsToText(attachedVideo.title)
    });
  }

  items.forEach((it, idx) => {
    if (it.type === 'image') {
      formats.push({
        id: `img_${idx}`,
        label: `Image ${idx + 1} (Original)`,
        ext: it.ext || 'jpg',
        mime: 'image/jpeg',
        quality: 'Original',
        url: it.url,
        hasVideo: false,
        hasAudio: false
      });
    }
  });

  const cleanTitle = caption
    ? caption.split('\n')[0].slice(0, 80)
    : `${author} Community Post`;

  return buildMediaResult({
    engine: 'youtube_community',
    platform: 'YouTube Community',
    platformKey: 'youtube',
    contentType: 'community_post',
    title: cleanTitle,
    author,
    authorHandle,
    caption,
    publishedAt,
    thumbnail: items[0]?.thumbnail || bestThumb(post.authorThumbnail?.thumbnails),
    stats: { likes, images: items.filter((x) => x.type === 'image').length },
    poll,
    items,
    formats,
    sourceUrl
  });
}

export async function extractYouTube(url, ctx) {
  if (isYouTubeCommunityPostUrl(url)) {
    let res = await ctx.fetchText(url, {
      headers: {
        Cookie: ctx.cookies || 'SOCS=CAI; CONSENT=YES+cb.20210328-17-p0.en+FX+299'
      }
    });

    let parsed = parseYouTubeCommunityHtml(res.body, url);
    if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
      const w = await ctx.waguri.solveAndFetch(url, { mode: 'auto', captureContent: true });
      if (w.ok && w.html) {
        parsed = parseYouTubeCommunityHtml(w.html, url);
      }
    }

    if (parsed) return parsed;

    // Fallback: OpenGraph metadata if post requires login or changed layout
    const ogTitle = /<meta\s+(?:property="og:title"|name="title")\s+content="([^"]+)"/i.exec(res.body);
    const ogDesc = /<meta\s+(?:property="og:description"|name="description")\s+content="([^"]+)"/i.exec(res.body);
    const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(res.body);
    if (ogTitle || ogDesc || ogImg) {
      const imgUrl = ogImg ? decodeHtmlEntities(ogImg[1]) : '';
      return buildMediaResult({
        engine: 'youtube_community_og',
        platform: 'YouTube Community',
        platformKey: 'youtube',
        contentType: 'community_post',
        title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'YouTube Community Post',
        caption: ogDesc ? decodeHtmlEntities(ogDesc[1]) : '',
        thumbnail: imgUrl,
        items: imgUrl ? [{ index: 0, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg', title: 'Post attachment' }] : [],
        formats: imgUrl ? [{ id: 'og_img', label: 'Image (OG)', ext: 'jpg', quality: 'OG', url: imgUrl, hasVideo: false, hasAudio: false }] : [],
        sourceUrl: url,
        warnings: ['Extracted via OpenGraph fallback; use Cloak-Waguri or Companion for full carousel/poll data if gated.']
      });
    }
    return buildErrorResult(url, 'Could not parse YouTube Community Post metadata', { platform: 'YouTube Community', platformKey: 'youtube' });
  }

  // Video / Shorts / Playlist path
  const videoId = extractYouTubeVideoId(url);
  const pageRes = await ctx.fetchText(url, {
    headers: { Cookie: ctx.cookies || 'SOCS=CAI; CONSENT=YES+cb.20210328-17-p0.en+FX+299' }
  });

  const player = extractBalancedJson(pageRes.body, /var\s+ytInitialPlayerResponse\s*=\s*/);
  const details = player?.videoDetails;
  const streaming = player?.streamingData;

  let formats = [];
  if (streaming) {
    const combined = [...(streaming.formats || []), ...(streaming.adaptiveFormats || [])];
    for (const f of combined) {
      if (!f.url) continue;
      const isAudio = String(f.mimeType || '').startsWith('audio/');
      const isVideo = String(f.mimeType || '').startsWith('video/');
      const extMatch = /\/([a-z0-9]+)/i.exec(f.mimeType || '');
      const ext = extMatch ? extMatch[1].replace('mp4', isAudio ? 'm4a' : 'mp4') : (isAudio ? 'm4a' : 'mp4');
      formats.push({
        id: String(f.itag || formats.length),
        label: isAudio ? `Audio ${Math.round((f.bitrate || 128000) / 1000)}kbps` : `${f.qualityLabel || f.quality || 'Video'} (${ext})`,
        ext,
        mime: String(f.mimeType || '').split(';')[0],
        quality: f.qualityLabel || (isAudio ? 'audio' : 'video'),
        bitrate: f.bitrate || 0,
        filesize: Number(f.contentLength) || 0,
        url: f.url,
        hasVideo: isVideo,
        hasAudio: isAudio || Boolean(f.audioQuality)
      });
    }
  }

  // oEmbed metadata enrichment
  let oembed = null;
  if (videoId) {
    const oe = await ctx.fetchJson(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`);
    if (oe.ok && oe.data) oembed = oe.data;
  }

  const title = details?.title || oembed?.title || 'YouTube Video';
  const author = details?.author || oembed?.author_name || '';
  const thumb = bestThumb(details?.thumbnail?.thumbnails) || oembed?.thumbnail_url || (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '');

  const warnings = [];
  if (!formats.length) {
    warnings.push('Direct streams cipher-protected; use Companion Server (yt-dlp) or Media Sniffer for full muxed downloads.');
  }

  return buildMediaResult({
    engine: 'youtube_direct',
    platform: url.includes('music.youtube.com') ? 'YouTube Music' : 'YouTube',
    platformKey: 'youtube',
    contentType: url.includes('list=') && !videoId ? 'playlist' : 'video',
    title,
    author,
    thumbnail: thumb,
    duration: Number(details?.lengthSeconds) || 0,
    stats: { views: details?.viewCount || '' },
    formats,
    items: formats.length ? [] : (thumb ? [{ index: 0, type: 'thumbnail', url: thumb, thumbnail: thumb, ext: 'jpg', title }] : []),
    sourceUrl: url,
    warnings
  });
}
