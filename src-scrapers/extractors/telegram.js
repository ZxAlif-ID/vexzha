import { buildErrorResult, buildMediaResult, decodeHtmlEntities } from '../core/normalize.js';

export function normalizeTelegramWebUrl(url) {
  const m = /t\.me\/(?:s\/)?([A-Za-z0-9_]+)(?:\/(\d+))?/i.exec(url);
  if (!m) return url;
  const channel = m[1];
  const msgId = m[2];
  return msgId ? `https://t.me/s/${channel}/${msgId}` : `https://t.me/s/${channel}`;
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

export async function extractTelegram(url, ctx) {
  const webUrl = normalizeTelegramWebUrl(url);
  const res = await ctx.fetchText(webUrl);
  const parsed = parseTelegramHtml(res.body, webUrl);
  if (parsed) return parsed;
  return buildErrorResult(url, 'No public media found on Telegram web view', { platform: 'Telegram', platformKey: 'telegram' });
}
