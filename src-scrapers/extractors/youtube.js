import {
  buildErrorResult,
  buildMediaResult,
  buildProfileFeedResult,
  decodeHtmlEntities,
  extractBalancedJson,
  parseDurationSeconds,
  parseHumanCount
} from '../core/normalize.js';
import { isWafChallenge } from '../core/httpClient.js';

function runsToText(obj) {
  if (!obj) return '';
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (Array.isArray(obj.runs)) return obj.runs.map((r) => r.text || '').join('');
  if (typeof obj.content === 'string') return obj.content;
  return '';
}

function bestThumb(thumbs) {
  if (!Array.isArray(thumbs) || !thumbs.length) return '';
  const sorted = [...thumbs].sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
  let url = sorted[0]?.url || '';
  if (url.startsWith('//')) url = 'https:' + url;
  if ((url.includes('yt3.ggpht.com') || url.includes('yt3.googleusercontent.com') || url.includes('lh3.googleusercontent.com')) && /=[swh]\d+/.test(url)) {
    url = url.replace(/=[swh]\d+[^?&#]*/, '=s0');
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

export function isYouTubeProfileUrl(url) {
  if (isYouTubeCommunityPostUrl(url)) return false;
  return /youtube\.com\/(?:@[^/?#]+|channel\/UC[A-Za-z0-9_-]+|c\/[^/?#]+|user\/[^/?#]+)(?:\/(?:videos|shorts|streams|featured)?)?(?:\?.*)?$/i.test(String(url || '').trim());
}

export function extractYouTubeVideoId(url) {
  const m =
    /[?&]v=([A-Za-z0-9_-]{11})/.exec(url) ||
    /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(url) ||
    /youtube\.com\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/.exec(url);
  return m ? m[1] : '';
}

function parseStreamingFormats(streaming) {
  const formats = [];
  if (!streaming) return formats;

  const progressive = Array.isArray(streaming.formats) ? streaming.formats : [];
  const adaptive = Array.isArray(streaming.adaptiveFormats) ? streaming.adaptiveFormats : [];

  const audioCandidates = [];
  for (const f of adaptive) {
    if (!f?.url) continue;
    const mimeRaw = String(f.mimeType || '');
    if (!mimeRaw.startsWith('audio/')) continue;
    const mime = mimeRaw.split(';')[0].trim().toLowerCase();
    const extMatch = /\/([a-z0-9]+)/i.exec(mime);
    const ext = extMatch ? extMatch[1].replace('mp4', 'm4a') : 'm4a';
    audioCandidates.push({
      id: String(f.itag || `aud_${audioCandidates.length}`),
      url: f.url,
      mime,
      ext,
      bitrate: Number(f.bitrate) || 0,
      filesize: Number(f.contentLength) || 0
    });
  }
  audioCandidates.sort((a, b) => b.bitrate - a.bitrate);

  const bestM4a = audioCandidates.find((a) => a.mime.includes('mp4') || a.ext === 'm4a') || null;
  const bestWebm = audioCandidates.find((a) => a.mime.includes('webm') || a.ext === 'opus' || a.ext === 'webm') || null;
  const bestAnyAudio = bestM4a || bestWebm || audioCandidates[0] || null;

  for (const f of progressive) {
    if (!f?.url) continue;
    const mimeRaw = String(f.mimeType || '');
    const mime = mimeRaw.split(';')[0].trim() || 'video/mp4';
    const isAudio = mime.startsWith('audio/');
    const isVideo = mime.startsWith('video/') || !isAudio;
    const extMatch = /\/([a-z0-9]+)/i.exec(mime);
    const ext = extMatch ? extMatch[1].replace('mp4', isAudio ? 'm4a' : 'mp4') : 'mp4';
    formats.push({
      id: String(f.itag || formats.length),
      label: isAudio
        ? `Audio Only (${ext.toUpperCase()} ${Math.round((f.bitrate || 128000) / 1000)}kbps)`
        : `${f.qualityLabel || f.quality || 'Video'} (${ext.toUpperCase()})`,
      type: isAudio ? 'audio' : 'video',
      ext,
      mime,
      quality: f.qualityLabel || (isAudio ? 'audio' : 'video'),
      bitrate: Number(f.bitrate) || 0,
      filesize: Number(f.contentLength) || 0,
      url: f.url,
      hasVideo: isVideo,
      hasAudio: true,
      needsMux: false
    });
  }

  for (const f of adaptive) {
    if (!f?.url) continue;
    const mimeRaw = String(f.mimeType || '');
    const mime = mimeRaw.split(';')[0].trim() || 'video/mp4';
    const isAudio = mime.startsWith('audio/');
    const isVideo = mime.startsWith('video/');
    const extMatch = /\/([a-z0-9]+)/i.exec(mime);
    const ext = extMatch ? extMatch[1].replace('mp4', isAudio ? 'm4a' : 'mp4') : (isAudio ? 'm4a' : 'mp4');

    if (isAudio) {
      const kbps = Math.round((Number(f.bitrate) || 128000) / 1000);
      formats.push({
        id: String(f.itag || formats.length),
        type: 'audio',
        label: `Audio Only (${ext.toUpperCase()} ${kbps}kbps)`,
        ext,
        mime,
        quality: `${kbps}kbps`,
        bitrate: Number(f.bitrate) || 0,
        filesize: Number(f.contentLength) || 0,
        url: f.url,
        hasVideo: false,
        hasAudio: true,
        needsMux: false
      });
    } else if (isVideo) {
      const hasInlineAudio = Boolean(f.audioQuality);
      const paired = !hasInlineAudio
        ? ((ext === 'mp4' ? bestM4a : bestWebm) || bestAnyAudio)
        : null;
      const needsMux = Boolean(paired);
      const qLabel = f.qualityLabel || (f.height ? `${f.height}p` : f.quality || 'HD');
      formats.push({
        id: String(f.itag || formats.length),
        type: 'video',
        label: needsMux
          ? `${qLabel} (${ext.toUpperCase()} + Audio Mux)`
          : `${qLabel} (${ext.toUpperCase()})`,
        ext,
        mime,
        quality: qLabel,
        bitrate: Number(f.bitrate) || 0,
        filesize: Number(f.contentLength) || 0,
        url: f.url,
        hasVideo: true,
        hasAudio: hasInlineAudio || needsMux,
        needsMux,
        ...(needsMux ? {
          audioUrl: paired.url,
          audioMime: paired.mime,
          audioExt: paired.ext,
          audioBitrate: paired.bitrate
        } : {})
      });
    }
  }

  formats.sort((a, b) => {
    const rank = (f) => (f.hasVideo && f.hasAudio ? 0 : f.hasVideo ? 1 : 2);
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    if (a.hasVideo && b.hasVideo) {
      const qA = parseInt(a.quality, 10) || 0;
      const qB = parseInt(b.quality, 10) || 0;
      if (qB !== qA) return qB - qA;
      if (Boolean(a.needsMux) !== Boolean(b.needsMux)) return a.needsMux ? 1 : -1;
    }
    return (b.bitrate || 0) - (a.bitrate || 0);
  });

  return formats;
}

async function fetchInnerTubeStreams(videoId, apiKey, ctx) {
  const clients = [
    {
      ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; en_US; Quest 3; Build/SQ3A.220605.009.A1) gzip',
      clientHeaderName: '28',
      client: { clientName: 'ANDROID_VR', clientVersion: '1.60.19', osName: 'Android', osVersion: '12L', androidSdkVersion: 32, hl: 'en', gl: 'US' }
    },
    {
      ua: 'com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2 like Mac OS X)',
      clientHeaderName: '5',
      client: { clientName: 'IOS', clientVersion: '20.03.02', deviceModel: 'iPhone16,2', hl: 'en', gl: 'US' }
    }
  ];
  for (const cfg of clients) {
    const endpoint = apiKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`
      : 'https://www.youtube.com/youtubei/v1/player';
    const res = await ctx.fetchJson(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': cfg.ua,
        'X-YouTube-Client-Name': cfg.clientHeaderName,
        'X-YouTube-Client-Version': cfg.client.clientVersion
      },
      body: JSON.stringify({
        videoId,
        context: { client: cfg.client },
        contentCheckOk: true,
        racyCheckOk: true
      })
    });
    if (res.ok && res.data?.streamingData) {
      const fmts = parseStreamingFormats(res.data.streamingData);
      if (fmts.length) {
        return { formats: fmts, details: res.data.videoDetails };
      }
    }
  }
  return null;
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

  if (att.backstageImageRenderer?.image?.thumbnails) {
    const imgUrl = bestThumb(att.backstageImageRenderer.image.thumbnails);
    if (imgUrl) {
      items.push({ index: 0, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'png', sniffType: true, title: `${author} post image` });
    }
  }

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
          ext: 'png',
          sniffType: true,
          title: `${author} image ${idx + 1}`
        });
      }
    });
  }

  let poll = null;
  if (att.pollRenderer) {
    const pr = att.pollRenderer;
    const choices = (pr.choices || []).map((c) => {
      const imgUrl = c.image?.thumbnails ? bestThumb(c.image.thumbnails) : '';
      if (imgUrl) {
        items.push({ index: items.length, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'png', sniffType: true, title: runsToText(c.text) || 'Poll option' });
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
        ext: it.ext || 'png',
        sniffType: true,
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

function parseYouTubeRssXml(xml, sourceUrl, opts = {}) {
  const text = String(xml || '');
  if (!text.includes('<entry>')) return null;

  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;

  const chName = decodeHtmlEntities((/<author>\s*<name>([^<]+)<\/name>/i.exec(text) || /<title>([^<]+)<\/title>/i.exec(text))?.[1] || 'YouTube Channel');
  const chId = (/<yt:channelId>([^<]+)<\/yt:channelId>/i.exec(text)?.[1] || '').trim();
  const entries = [...text.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)];
  const allItems = entries.map((m) => {
    const block = m[1];
    const vidId = (/<yt:videoId>([^<]+)<\/yt:videoId>/i.exec(block)?.[1] || '').trim();
    const title = decodeHtmlEntities(/<title>([^<]+)<\/title>/i.exec(block)?.[1] || 'YouTube Video');
    const thumb = /<media:thumbnail[^>]+url=["']([^"']+)["']/i.exec(block)?.[1] || (vidId ? `https://i.ytimg.com/vi/${vidId}/hqdefault.jpg` : '');
    const views = Number(/<media:statistics[^>]+views=["'](\d+)["']/i.exec(block)?.[1] || 0);
    return {
      id: vidId || String(Math.random()).slice(2, 10),
      url: vidId ? `https://www.youtube.com/watch?v=${vidId}` : sourceUrl,
      title,
      thumbnail: thumb,
      duration: 0,
      mediaType: 'video',
      downloadUrl: '',
      stats: { views }
    };
  }).filter((it) => it.url);

  if (!allItems.length) return null;

  const sliced = allItems.slice(offset, offset + pageSize);
  const hasMore = offset + pageSize < allItems.length;
  return buildProfileFeedResult({
    engine: 'youtube_rss_feed',
    platform: 'YouTube',
    platformKey: 'youtube',
    url: sourceUrl,
    title: chName,
    author: chName,
    handle: chId ? `@${chId}` : '',
    avatar: '',
    bio: '',
    stats: { posts: allItems.length },
    page,
    pageSize,
    hasMore,
    nextCursor: hasMore ? String(offset + pageSize) : null,
    items: sliced
  });
}

export function parseYouTubeChannelHtml(html, sourceUrl, opts = {}) {
  const initialData = extractBalancedJson(html, /(?:var\s+ytInitialData|window\["ytInitialData"\])\s*=\s*/);
  if (!initialData) return null;

  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;

  const meta = initialData?.metadata?.channelMetadataRenderer || {};
  const c4 = initialData?.header?.c4TabbedHeaderRenderer || {};
  const pageHeader = initialData?.header?.pageHeaderRenderer?.content?.pageHeaderViewModel || {};
  const author = meta.title || c4.title || runsToText(pageHeader.title?.dynamicTextViewModel?.text) || 'YouTube Channel';
  const bio = meta.description || '';
  const avatar = bestThumb(meta.avatar?.thumbnails || c4.avatar?.thumbnails || pageHeader.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources);
  const handleMatch = /youtube\.com\/(@[^/?#]+)/i.exec(meta.vanityChannelUrl || sourceUrl);
  const handle = handleMatch ? handleMatch[1] : '';
  const subText = runsToText(c4.subscriberCountText) || '';
  const followers = parseHumanCount(subText);

  const seenIds = new Set();
  const rawVideos = [
    ...findRenderers(initialData, 'videoRenderer'),
    ...findRenderers(initialData, 'gridVideoRenderer')
  ];
  const allItems = [];
  for (const v of rawVideos) {
    const vidId = v?.videoId;
    if (!vidId || seenIds.has(vidId)) continue;
    seenIds.add(vidId);
    allItems.push({
      id: vidId,
      url: `https://www.youtube.com/watch?v=${vidId}`,
      title: runsToText(v.title) || 'YouTube Video',
      thumbnail: bestThumb(v.thumbnail?.thumbnails) || `https://i.ytimg.com/vi/${vidId}/hqdefault.jpg`,
      duration: parseDurationSeconds(runsToText(v.lengthText)),
      mediaType: 'video',
      downloadUrl: '',
      stats: {
        views: parseHumanCount(runsToText(v.viewCountText || v.shortViewCountText))
      }
    });
  }

  if (!allItems.length && !meta.title && !c4.title) return null;

  const sliced = allItems.slice(offset, offset + pageSize);
  const hasMore = offset + pageSize < allItems.length;
  return buildProfileFeedResult({
    engine: 'youtube_channel_feed',
    platform: 'YouTube',
    platformKey: 'youtube',
    url: meta.channelUrl || sourceUrl,
    title: handle ? `${author} (${handle})` : author,
    author,
    handle,
    avatar,
    bio,
    stats: { followers, posts: allItems.length },
    page,
    pageSize,
    hasMore,
    nextCursor: hasMore ? String(offset + pageSize) : null,
    items: sliced
  });
}

export async function extractYouTubeProfileFeed(url, opts = {}, ctx = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const cleanBase = url.split('?')[0].replace(/\/+(?:videos|shorts|streams|featured)?$/i, '');
  const videosUrl = `${cleanBase}/videos`;

  const res = await ctx.fetchText(videosUrl, {
    headers: { Cookie: ctx.cookies || 'SOCS=CAI; CONSENT=YES+cb.20210328-17-p0.en+FX+299' }
  });
  let feed = parseYouTubeChannelHtml(res.body, cleanBase, { page, pageSize, cursor: opts.cursor });

  if (!feed || !feed.items.length) {
    const channelIdM = /youtube\.com\/channel\/(UC[A-Za-z0-9_-]+)/i.exec(cleanBase) ||
      /"(?:externalId|channelId)"\s*:\s*"(UC[A-Za-z0-9_-]+)"/.exec(res.body || '');
    if (channelIdM) {
      const rss = await ctx.fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelIdM[1]}`);
      if (rss.ok && rss.body) {
        const rssFeed = parseYouTubeRssXml(rss.body, cleanBase, { page, pageSize, cursor: opts.cursor });
        if (rssFeed) {
          if (feed) {
            feed.items = rssFeed.items;
            feed.hasMore = rssFeed.hasMore;
            feed.nextCursor = rssFeed.nextCursor;
            feed.stats.posts = Math.max(feed.stats.posts, rssFeed.stats.posts);
          } else {
            feed = rssFeed;
          }
        }
      }
    }
  }

  if (feed) return feed;
  return buildErrorResult(url, 'Could not load YouTube channel videos feed', { platform: 'YouTube', platformKey: 'youtube' });
}

export async function extractYouTube(url, ctx) {
  if (isYouTubeCommunityPostUrl(url)) {
    const res = await ctx.fetchText(url, {
      headers: {
        Cookie: ctx.cookies || 'SOCS=CAI; CONSENT=YES+cb.20210328-17-p0.en+FX+299'
      }
    });

    let parsed = parseYouTubeCommunityHtml(res.body, url);
    if (!parsed && (isWafChallenge(res.status, res.headers, res.body) || !res.ok) && ctx.waguri) {
      const w = await ctx.waguri.solveAndFetch(url, { mode: 'auto', captureContent: true });
      if (w.ok && w.html) parsed = parseYouTubeCommunityHtml(w.html, url);
    }

    if (parsed) return parsed;

    const ogTitle = /<meta\s+(?:property="og:title"|name="title")\s+content="([^"]+)"/i.exec(res.body);
    const ogDesc = /<meta\s+(?:property="og:description"|name="description")\s+content="([^"]+)"/i.exec(res.body);
    const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(res.body);
    if (ogTitle || ogDesc || ogImg) {
      let imgUrl = ogImg ? decodeHtmlEntities(ogImg[1]) : '';
      if ((imgUrl.includes('yt3.ggpht.com') || imgUrl.includes('googleusercontent.com')) && /=[swh]\d+/.test(imgUrl)) {
        imgUrl = imgUrl.replace(/=[swh]\d+[^?&#]*/, '=s0');
      }
      return buildMediaResult({
        engine: 'youtube_community_og',
        platform: 'YouTube Community',
        platformKey: 'youtube',
        contentType: 'community_post',
        title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'YouTube Community Post',
        caption: ogDesc ? decodeHtmlEntities(ogDesc[1]) : '',
        thumbnail: imgUrl,
        items: imgUrl ? [{ index: 0, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'png', sniffType: true, title: 'Post attachment' }] : [],
        formats: imgUrl ? [{ id: 'og_img', label: 'Image (OG)', ext: 'png', sniffType: true, quality: 'OG', url: imgUrl, hasVideo: false, hasAudio: false }] : [],
        sourceUrl: url,
        warnings: ['Extracted via OpenGraph fallback; use Cloak-Waguri or Live Sniffer for full carousel/poll data if gated.']
      });
    }
    return buildErrorResult(url, 'Could not parse YouTube Community Post metadata', { platform: 'YouTube Community', platformKey: 'youtube' });
  }

  if (isYouTubeProfileUrl(url)) {
    return extractYouTubeProfileFeed(url, { page: 1, pageSize: 8 }, ctx);
  }

  const videoId = extractYouTubeVideoId(url);
  const pageRes = await ctx.fetchText(url, {
    headers: { Cookie: ctx.cookies || 'SOCS=CAI; CONSENT=YES+cb.20210328-17-p0.en+FX+299' }
  });

  const player = extractBalancedJson(pageRes.body, /var\s+ytInitialPlayerResponse\s*=\s*/);
  let details = player?.videoDetails;
  let formats = parseStreamingFormats(player?.streamingData);

  if (!formats.length && videoId) {
    const apiKeyMatch = /"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/.exec(pageRes.body);
    const itRes = await fetchInnerTubeStreams(videoId, apiKeyMatch?.[1] || '', ctx);
    if (itRes?.formats?.length) {
      formats = itRes.formats;
      if (!details) details = itRes.details;
    }
  }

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
    warnings.push('Direct streams signature-protected; open Live Sniffer or use Native Engine for full muxed streams.');
  }

  return buildMediaResult({
    engine: formats.length ? 'youtube_innertube' : 'youtube_meta',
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
