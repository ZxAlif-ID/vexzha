import { cleanUrl, parseUrlHost, buildErrorResult } from './core/normalize.js';
import { fetchText, fetchJson, resolveRedirects } from './core/httpClient.js';
import { CloakWaguriClient } from './core/waguriClient.js';
import { CompanionClient } from './core/companionClient.js';

import { extractYouTube } from './extractors/youtube.js';
import { extractTikTok } from './extractors/tiktok.js';
import { extractInstagram } from './extractors/instagram.js';
import { extractTwitter } from './extractors/twitter.js';
import { extractPinterest } from './extractors/pinterest.js';
import { extractThreads } from './extractors/threads.js';
import { extractReddit } from './extractors/reddit.js';
import { extractFacebook } from './extractors/facebook.js';
import { extractSoundCloud, extractBandcamp, extractSpotify, extractAppleMusic } from './extractors/music.js';
import { extractBilibili, extractPixiv, extractRedNote, extractDouyinWeiboTerabox } from './extractors/asiaSocial.js';
import { extractTelegram } from './extractors/telegram.js';
import { extractBluesky } from './extractors/bluesky.js';
import { extractVideoExtended } from './extractors/videoExtended.js';
import { extractImageboards } from './extractors/imageboards.js';
import { extractAdult } from './extractors/adult.js';
import { extractGeneric } from './extractors/generic.js';

export const PLATFORM_CATALOG = [
  { key: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be', 'music.youtube.com'], category: 'video', adult: false, features: 'Videos, Shorts, Playlists, Community Posts & Polls' },
  { key: 'tiktok', name: 'TikTok', hosts: ['tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com'], category: 'social', adult: false, features: 'No-Watermark Video, Photo Slideshows, Audio' },
  { key: 'instagram', name: 'Instagram', hosts: ['instagram.com', 'instagr.am', 'ddinstagram.com'], category: 'social', adult: false, features: 'Reels, Stories, Multi-Photo Carousels' },
  { key: 'twitter', name: 'X / Twitter', hosts: ['twitter.com', 'x.com', 'fxtwitter.com'], category: 'social', adult: false, features: 'HD Video, GIFs, Multi-Photo Threads, Polls' },
  { key: 'pinterest', name: 'Pinterest', hosts: ['pinterest.com', 'pin.it'], category: 'gallery', adult: false, features: 'HD Pins, Video Pins, Idea Pins, Boards' },
  { key: 'threads', name: 'Threads', hosts: ['threads.net', 'threads.com'], category: 'social', adult: false, features: 'Videos, Photo Carousels' },
  { key: 'reddit', name: 'Reddit', hosts: ['reddit.com', 'redd.it', 'v.redd.it', 'i.redd.it'], category: 'social', adult: false, features: 'DASH Video + Audio, Multi-Image Galleries' },
  { key: 'facebook', name: 'Facebook', hosts: ['facebook.com', 'fb.watch', 'fb.com'], category: 'social', adult: false, features: 'Reels, HD Video, Photos' },
  { key: 'spotify', name: 'Spotify', hosts: ['open.spotify.com', 'spotify.link'], category: 'audio', adult: false, features: 'Tracks, Albums, Playlists, Audio Pipeline' },
  { key: 'applemusic', name: 'Apple Music', hosts: ['music.apple.com'], category: 'audio', adult: false, features: 'Tracks, Albums, Playlists' },
  { key: 'soundcloud', name: 'SoundCloud', hosts: ['soundcloud.com', 'on.soundcloud.com'], category: 'audio', adult: false, features: 'Direct MP3 & HLS Audio Streams' },
  { key: 'bandcamp', name: 'Bandcamp', hosts: ['bandcamp.com'], category: 'audio', adult: false, features: 'Tracks & Full Albums' },
  { key: 'bilibili', name: 'Bilibili', hosts: ['bilibili.com', 'b23.tv', 'bilibili.tv'], category: 'video', adult: false, features: 'DASH 1080p Video & Audio' },
  { key: 'pixiv', name: 'Pixiv', hosts: ['pixiv.net'], category: 'gallery', adult: false, features: 'Original Artworks & Ugoira Animations' },
  { key: 'douyin', name: 'Douyin', hosts: ['douyin.com', 'v.douyin.com', 'iesdouyin.com'], category: 'social', adult: false, features: 'No-Watermark Videos & Slides' },
  { key: 'rednote', name: 'RedNote', hosts: ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com'], category: 'social', adult: false, features: 'HD Notes, Images & Videos' },
  { key: 'weibo', name: 'Weibo', hosts: ['weibo.com', 'weibo.cn'], category: 'social', adult: false, features: 'Multi-Photo Posts & Weibo TV' },
  { key: 'terabox', name: 'TeraBox', hosts: ['terabox.com', 'teraboxapp.com', '1024tera.com'], category: 'file', adult: false, features: 'Direct Shared Files & Streams' },
  { key: 'telegram', name: 'Telegram', hosts: ['t.me', 'telegram.me'], category: 'social', adult: false, features: 'Public Channel Albums, Videos & Docs' },
  { key: 'bluesky', name: 'Bluesky', hosts: ['bsky.app'], category: 'social', adult: false, features: 'HLS Video & Image Carousels via ATProto' },
  { key: 'vimeo', name: 'Vimeo', hosts: ['vimeo.com'], category: 'video', adult: false, features: 'Progressive MP4 & HLS' },
  { key: 'dailymotion', name: 'Dailymotion', hosts: ['dailymotion.com', 'dai.ly'], category: 'video', adult: false, features: 'Adaptive HLS Video' },
  { key: 'twitch', name: 'Twitch', hosts: ['twitch.tv', 'clips.twitch.tv'], category: 'video', adult: false, features: 'Clips & VOD Metadata' },
  { key: 'rumble', name: 'Rumble', hosts: ['rumble.com'], category: 'video', adult: false, features: 'MP4 & HLS Video' },
  { key: 'odysee', name: 'Odysee', hosts: ['odysee.com'], category: 'video', adult: false, features: 'MP4 & HLS Video' },
  { key: 'streamable', name: 'Streamable', hosts: ['streamable.com'], category: 'video', adult: false, features: 'MP4 Video' },
  { key: 'nicovideo', name: 'NicoNico', hosts: ['nicovideo.jp'], category: 'video', adult: false, features: 'Video Metadata & Streams' },
  { key: 'tumblr', name: 'Tumblr', hosts: ['tumblr.com'], category: 'social', adult: false, features: 'Videos & Photo Posts' },
  { key: 'wallhaven', name: 'Wallhaven', hosts: ['wallhaven.cc'], category: 'gallery', adult: false, features: '4K/8K Wallpapers' },
  { key: 'danbooru', name: 'Danbooru', hosts: ['danbooru.donmai.us'], category: 'gallery', adult: false, features: 'Original Artworks & Videos' },
  { key: 'gelbooru', name: 'Gelbooru', hosts: ['gelbooru.com'], category: 'gallery', adult: false, features: 'Original Artworks' },
  { key: 'konachan', name: 'Konachan', hosts: ['konachan.com', 'konachan.net'], category: 'gallery', adult: false, features: 'High-Res Anime Art' },
  { key: 'yandere', name: 'Yande.re', hosts: ['yande.re'], category: 'gallery', adult: false, features: 'Original Scans & Art' },
  { key: 'e621', name: 'e621', hosts: ['e621.net'], category: 'gallery', adult: false, features: 'Original Artworks & WebM' },
  { key: 'rule34', name: 'Rule34', hosts: ['rule34.xxx', 'rule34.paheal.net'], category: 'gallery', adult: true, features: 'Original Art & Video (18+)' },
  { key: 'imgur', name: 'Imgur', hosts: ['imgur.com'], category: 'gallery', adult: false, features: 'Albums & Videos' },
  { key: 'deviantart', name: 'DeviantArt', hosts: ['deviantart.com'], category: 'gallery', adult: false, features: 'Artworks & Deviations' },
  { key: 'artstation', name: 'ArtStation', hosts: ['artstation.com'], category: 'gallery', adult: false, features: 'Multi-Asset Project Galleries' },
  { key: 'unsplash', name: 'Unsplash', hosts: ['unsplash.com'], category: 'gallery', adult: false, features: 'Full-Resolution Photography' },
  { key: 'mangadex', name: 'MangaDex', hosts: ['mangadex.org'], category: 'gallery', adult: false, features: 'Full Manga Chapters (PDF ready)' },
  { key: 'kemono', name: 'Kemono', hosts: ['kemono.su', 'kemono.party'], category: 'gallery', adult: false, features: 'Creator Post Attachments' },
  { key: 'coomer', name: 'Coomer', hosts: ['coomer.su', 'coomer.party'], category: 'gallery', adult: true, features: 'Creator Media Vault (18+)' },
  { key: 'pornhub', name: 'PornHub', hosts: ['pornhub.com'], category: 'adult', adult: true, features: 'HD MP4 & HLS (18+)' },
  { key: 'xvideos', name: 'XVideos', hosts: ['xvideos.com'], category: 'adult', adult: true, features: 'HD MP4 & HLS (18+)' },
  { key: 'xhamster', name: 'XHamster', hosts: ['xhamster.com'], category: 'adult', adult: true, features: 'MP4 & HLS (18+)' },
  { key: 'redtube', name: 'RedTube', hosts: ['redtube.com'], category: 'adult', adult: true, features: 'MP4 & HLS (18+)' },
  { key: 'spankbang', name: 'SpankBang', hosts: ['spankbang.com'], category: 'adult', adult: true, features: 'HD Video & HLS (18+)' },
  { key: 'xnxx', name: 'XNXX', hosts: ['xnxx.com'], category: 'adult', adult: true, features: 'MP4 & HLS (18+)' },
  { key: 'eporner', name: 'Eporner', hosts: ['eporner.com'], category: 'adult', adult: true, features: '4K/HD MP4 (18+)' },
  { key: 'thisvid', name: 'ThisVid', hosts: ['thisvid.com'], category: 'adult', adult: true, features: 'MP4 Video (18+)' },
  { key: 'nhentai', name: 'nHentai', hosts: ['nhentai.net'], category: 'adult', adult: true, features: 'Full Doujin Galleries (18+)' }
];

export function detectPlatform(url) {
  const host = parseUrlHost(url);
  if (!host) return { key: 'generic', name: 'Web', category: 'generic', adult: false };
  for (const entry of PLATFORM_CATALOG) {
    if (entry.hosts.some((h) => host === h || host.endsWith('.' + h))) {
      return entry;
    }
  }
  return { key: 'generic', name: host, category: 'generic', adult: false };
}

export async function extract(rawUrl, options = {}) {
  const url = cleanUrl(rawUrl);
  if (!url) {
    return buildErrorResult(rawUrl, 'Invalid HTTP/HTTPS URL', { code: 'INVALID_URL' });
  }

  const platform = detectPlatform(url);
  const waguri = options.waguriEnabled !== false
    ? new CloakWaguriClient({ baseUrl: options.waguriUrl, transport: options.transport })
    : null;
  const companion = options.companionUrl
    ? new CompanionClient({ baseUrl: options.companionUrl, transport: options.transport })
    : null;

  const ctx = {
    allowAdult: Boolean(options.allowAdult),
    cookies: options.cookies || (waguri ? waguri.getCachedCookies(url) : ''),
    transport: options.transport,
    waguri,
    companion,
    fetchText: (u, o = {}) => fetchText(u, { transport: options.transport, ...o }),
    fetchJson: (u, o = {}) => fetchJson(u, { transport: options.transport, ...o }),
    resolveRedirects: (u, o = {}) => resolveRedirects(u, { transport: options.transport, ...o })
  };

  if (platform.adult && !ctx.allowAdult) {
    return buildErrorResult(url, '18+ domain blocked by local Age Gate. Enable Adult Mode in Settings.', {
      platform: platform.name,
      platformKey: platform.key,
      isAdult: true,
      code: 'ADULT_GATE_REQUIRED'
    });
  }

  let result;
  const key = platform.key;

  if (key === 'youtube') result = await extractYouTube(url, ctx);
  else if (key === 'tiktok') result = await extractTikTok(url, ctx);
  else if (key === 'instagram') result = await extractInstagram(url, ctx);
  else if (key === 'twitter') result = await extractTwitter(url, ctx);
  else if (key === 'pinterest') result = await extractPinterest(url, ctx);
  else if (key === 'threads') result = await extractThreads(url, ctx);
  else if (key === 'reddit') result = await extractReddit(url, ctx);
  else if (key === 'facebook') result = await extractFacebook(url, ctx);
  else if (key === 'soundcloud') result = await extractSoundCloud(url, ctx);
  else if (key === 'bandcamp') result = await extractBandcamp(url, ctx);
  else if (key === 'spotify') result = await extractSpotify(url, ctx);
  else if (key === 'applemusic') result = await extractAppleMusic(url, ctx);
  else if (key === 'bilibili') result = await extractBilibili(url, ctx);
  else if (key === 'pixiv') result = await extractPixiv(url, ctx);
  else if (key === 'rednote') result = await extractRedNote(url, ctx);
  else if (key === 'douyin' || key === 'weibo' || key === 'terabox') result = await extractDouyinWeiboTerabox(url, ctx, key);
  else if (key === 'telegram') result = await extractTelegram(url, ctx);
  else if (key === 'bluesky') result = await extractBluesky(url, ctx);
  else if (['vimeo', 'dailymotion', 'twitch', 'rumble', 'odysee', 'streamable', 'nicovideo', 'tumblr'].includes(key)) {
    result = await extractVideoExtended(url, ctx, key);
  } else if (['wallhaven', 'danbooru', 'gelbooru', 'konachan', 'yandere', 'e621', 'rule34', 'imgur', 'deviantart', 'artstation', 'unsplash', 'mangadex', 'kemono', 'coomer'].includes(key)) {
    result = await extractImageboards(url, ctx, key);
  } else if (['pornhub', 'xvideos', 'xhamster', 'redtube', 'spankbang', 'xnxx', 'eporner', 'thisvid', 'nhentai'].includes(key)) {
    result = await extractAdult(url, ctx, key);
  } else {
    result = await extractGeneric(url, ctx);
  }

  // Tier 3 Escalation: Optional Companion Bridge (yt-dlp + gallery-dl for 1,800+ sites)
  if ((!result?.ok || !result.formats?.length) && companion) {
    const comp = await companion.extract(url, { allowAdult: ctx.allowAdult });
    if (comp?.ok) return comp;
  }

  return result;
}

export { cleanUrl, parseUrlHost, CloakWaguriClient, CompanionClient };
