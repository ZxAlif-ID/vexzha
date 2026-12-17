import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities, parseHumanCount } from '../core/normalize.js';

export function normalizeTelegramWebUrl(url) {
  const m = /(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]+)(?:\/(\d+))?/i.exec(url);
  if (!m) return url;
  const channel = m[1];
  const msgId = m[2];
  return msgId ? `https://t.me/s/${channel}/${msgId}` : `https://t.me/s/${channel}`;
}

export function isTelegramProfileUrl(url) {
  const clean = String(url || '').split('?')[0];
  return /(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]+)\/?$/i.test(clean);
}

export function parseTelegramHtml(html, sourceUrl) {
  const items = [];
  const formats = [];
  const seen = new Set();

  // Extract photos from tgme_widget_message_photo_wrap background-image:url('...')
  for (const m of html.matchAll(/tgme_widget_message_photo_wrap[^>]+style="[^"]*background-image:url\('([^']+)'\)/gi)) {
    const u = decodeHtmlEntities(m[1]);
    if (!seen.has(u)) {
      seen.add(u);
      items.push({ index: items.length, type: 'image', url: u, thumbnail: u, ext: 'jpg', title: `Telegram photo ${items.length + 1}` });
      formats.push({ id: `tg_img_${formats.length}`, label: `Photo ${formats.length + 1}`, ext: 'jpg', quality: 'Original', url: u, hasVideo: false, hasAudio: false });
    }
  }

  // Extract videos from <video ... src="...">
  for (const m of html.matchAll(/<video[^>]+src="([^"]+)"/gi)) {
    const u = decodeHtmlEntities(m[1]);
    if (!seen.has(u)) {
      seen.add(u);
      items.push({ index: items.length, type: 'video', url: u, thumbnail: '', ext: 'mp4', title: `Telegram video ${items.length + 1}` });
      formats.push({ id: `tg_vid_${formats.length}`, label: `Video ${formats.length + 1} (MP4)`, ext: 'mp4', quality: 'HD', url: u, hasVideo: true, hasAudio: true });
    }
  }

  if (!formats.length) return null;

  const titleMatch = /<div class="tgme_channel_info_header_title"[^>]*><span[^>]*>([^<]+)<\/span>/i.exec(html);
  const textMatch = /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const caption = textMatch ? decodeHtmlEntities(textMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';

  return buildMediaResult({
    engine: 'telegram_web',
    platform: 'Telegram',
    platformKey: 'telegram',
    contentType: items.length > 1 ? 'carousel' : items[0].type,
    title: titleMatch ? decodeHtmlEntities(titleMatch[1]) : 'Telegram Post',
    caption,
    thumbnail: items.find((i) => i.type === 'image')?.url || '',
    items,
    formats,
    sourceUrl
  });
}

export function parseTelegramChannelHtml(html, sourceUrl, opts = {}) {
  const text = String(html || '');
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);

  const chMatch = /t\.me\/s\/([A-Za-z0-9_]+)/i.exec(sourceUrl);
  const channel = chMatch?.[1] || 'channel';

  const titleM = /<div class="tgme_channel_info_header_title"[^>]*><span[^>]*>([^<]+)<\/span>/i.exec(text);
  const descM = /<div class="tgme_channel_info_description"[^>]*>([\s\S]*?)<\/div>/i.exec(text);
  const avatarM = /<i[^>]+class="tgme_page_photo_image[^"]*"[^>]*>\s*<img[^>]+src="([^"]+)"/i.exec(text);
  const subsM = /<span class="counter_value">([^<]+)<\/span>\s*<span class="counter_type">subscribers/i.exec(text);

  const blocks = text.split(/<div class="tgme_widget_message_wrap/i).slice(1);
  const posts = [];
  let minId = Infinity;

  for (const block of blocks) {
    const idM = /data-post="[^/"]+\/(\d+)"/i.exec(block);
    const msgId = idM ? Number(idM[1]) : 0;
    if (msgId && msgId < minId) minId = msgId;

    const photos = [...block.matchAll(/tgme_widget_message_photo_wrap[^>]+style="[^"]*background-image:url\('([^']+)'\)/gi)].map((m) => decodeHtmlEntities(m[1]));
    const videos = [...block.matchAll(/<video[^>]+src="([^"]+)"/gi)].map((m) => decodeHtmlEntities(m[1]));
    if (!photos.length && !videos.length) continue;

    const msgTextM = /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const msgText = msgTextM ? decodeHtmlEntities(msgTextM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
    const viewsM = /<span class="tgme_widget_message_views">([^<]+)<\/span>/i.exec(block);

    const mediaType = videos.length ? 'video' : (photos.length > 1 ? 'carousel' : 'image');
    posts.push({
      id: msgId ? String(msgId) : String(posts.length),
      msgId,
      url: msgId ? `https://t.me/s/${channel}/${msgId}` : sourceUrl,
      title: msgText.slice(0, 80) || `${channel} #${msgId || posts.length + 1}`,
      thumbnail: photos[0] || '',
      duration: 0,
      mediaType,
      downloadUrl: videos[0] || photos[0] || '',
      stats: { views: parseHumanCount(viewsM?.[1] || '') }
    });
  }

  if (!posts.length && !titleM) return null;

  // Telegram web view renders oldest->newest; reverse so newest posts appear first, slice pageSize
  const ordered = [...posts].reverse();
  const sliced = ordered.slice(0, pageSize);
  const beforeLink = /\?before=(\d+)/i.exec(text);
  const lowestShownId = sliced.reduce((min, it) => (it.msgId && it.msgId < min ? it.msgId : min), Infinity);
  const hasMore = Boolean(beforeLink || (ordered.length > pageSize && Number.isFinite(lowestShownId) && lowestShownId > 1));
  const nextCursor = hasMore
    ? String(ordered.length > pageSize && Number.isFinite(lowestShownId) ? lowestShownId : (beforeLink?.[1] || minId))
    : null;

  const author = titleM ? decodeHtmlEntities(titleM[1]) : channel;
  return buildProfileFeedResult({
    engine: 'telegram_channel_feed',
    platform: 'Telegram',
    platformKey: 'telegram',
    url: `https://t.me/s/${channel}`,
    title: `${author} (@${channel})`,
    author,
    handle: `@${channel}`,
    avatar: avatarM ? decodeHtmlEntities(avatarM[1]) : '',
    bio: descM ? decodeHtmlEntities(descM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '',
    stats: {
      followers: parseHumanCount(subsM?.[1] || ''),
      posts: posts.length
    },
    page,
    pageSize,
    hasMore,
    nextCursor,
    items: sliced
  });
}

export async function extractTelegramProfile(url, opts = {}, ctx = {}) {
  const baseWebUrl = normalizeTelegramWebUrl(url).replace(/\/\d+$/, '');
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const cursor = opts.cursor ? String(opts.cursor) : '';
  const fetchUrl = cursor ? `${baseWebUrl}?before=${encodeURIComponent(cursor)}` : baseWebUrl;

  const res = await ctx.fetchText(fetchUrl);
  const feed = parseTelegramChannelHtml(res.body, baseWebUrl, { page, pageSize });
  if (feed) return feed;
  return buildErrorResult(url, 'No public channel feed found on Telegram web view', { platform: 'Telegram', platformKey: 'telegram' });
}

export async function extractTelegram(url, ctx) {
  if (isTelegramProfileUrl(url)) {
    return extractTelegramProfile(url, { page: 1, pageSize: 8 }, ctx);
  }
  const webUrl = normalizeTelegramWebUrl(url);
  const res = await ctx.fetchText(webUrl);
  const parsed = parseTelegramHtml(res.body, webUrl);
  if (parsed) return parsed;
  return buildErrorResult(url, 'No public media found on Telegram web view', { platform: 'Telegram', platformKey: 'telegram' });
}
