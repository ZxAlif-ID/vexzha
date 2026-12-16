import { cleanUrl, parseUrlHost, buildErrorResult } from './core/normalize.js';
import { fetchText, fetchJson, resolveRedirects, sniffMediaType, httpMultipartUpload } from './core/httpClient.js';
import { CloakWaguriClient } from './core/waguriClient.js';
import { CompanionClient } from './core/companionClient.js';

import { extractYouTube, isYouTubeCommunityPostUrl } from './extractors/youtube.js';
import { extractTikTok, lookupTikTokProfile } from './extractors/tiktok.js';
import { extractInstagram } from './extractors/instagram.js';
import { extractTwitter } from './extractors/twitter.js';
import { extractPinterest } from './extractors/pinterest.js';
import { extractThreads } from './extractors/threads.js';
import { extractReddit } from './extractors/reddit.js';
import { extractFacebook } from './extractors/facebook.js';
import { extractSoundCloud, extractBandcamp, extractSpotify, extractAppleMusic, extractExtendedAudio } from './extractors/music.js';
import { extractBilibili, extractPixiv, extractRedNote, extractDouyinWeibo } from './extractors/asiaSocial.js';
import { extractTelegram } from './extractors/telegram.js';
import { extractBluesky } from './extractors/bluesky.js';
import { extractVideoExtended } from './extractors/videoExtended.js';
import { extractImageboards } from './extractors/imageboards.js';
import { extractAdult } from './extractors/adult.js';
import { extractFediverseAndTumblr } from './extractors/fediverse.js';
import { extractCloudShare, parseCloudShareText } from './extractors/cloudShare.js';
import { extractGeneric } from './extractors/generic.js';

import { resolveLink } from './tools/linkResolver.js';
import { checkUsernameAcrossPlatforms, checkDomainsDoH } from './tools/usernameChecker.js';
import {
  inspectMediaOrigin,
  computeMd5Hex,
  inspectExifC2pa,
  lookupBooruMd5,
  uploadEphemeralImage,
  searchTraceMoe,
  searchIqdb,
  parseIqdbHtml,
  buildVisualEngineLinks
} from './tools/originFinder.js';

export const PLATFORM_CATALOG = [
  // Video & Streaming (15)
  { key: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be', 'music.youtube.com'], category: 'video', tier: 'direct', adult: false, features: 'Community Posts & Polls, InnerTube Videos & Shorts' },
  { key: 'tiktok', name: 'TikTok', hosts: ['tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com'], category: 'social', tier: 'direct', adult: false, features: 'No-Watermark Video, Photo Slideshows, Audio' },
  { key: 'instagram', name: 'Instagram', hosts: ['instagram.com', 'instagr.am', 'ddinstagram.com'], category: 'social', tier: 'sniffer_assisted', adult: false, features: 'Reels, Carousels, Stories (session/sniffer)' },
  { key: 'twitter', name: 'X / Twitter', hosts: ['twitter.com', 'x.com', 'fxtwitter.com'], category: 'social', tier: 'direct', adult: false, features: 'HD Video, GIFs, Multi-Photo Threads, Polls' },
  { key: 'pinterest', name: 'Pinterest', hosts: ['pinterest.com', 'pin.it'], category: 'gallery', tier: 'direct', adult: false, features: 'HD Pins, Video Pins, Idea Pins' },
  { key: 'threads', name: 'Threads', hosts: ['threads.net', 'threads.com'], category: 'social', tier: 'sniffer_assisted', adult: false, features: 'Videos & Photo Carousels' },
  { key: 'reddit', name: 'Reddit', hosts: ['reddit.com', 'redd.it', 'v.redd.it', 'i.redd.it'], category: 'social', tier: 'direct', adult: false, features: 'DASH Video + Audio, Ordered Multi-Image Galleries' },
  { key: 'facebook', name: 'Facebook', hosts: ['facebook.com', 'fb.watch', 'fb.com'], category: 'social', tier: 'sniffer_assisted', adult: false, features: 'Reels, HD Video, Photos' },
  { key: 'bilibili', name: 'Bilibili', hosts: ['bilibili.com', 'b23.tv', 'bilibili.tv'], category: 'video', tier: 'direct', adult: false, features: 'DASH 1080p+ Video/Audio & Multi-Part ?p=' },
  { key: 'douyin', name: 'Douyin', hosts: ['douyin.com', 'v.douyin.com', 'iesdouyin.com'], category: 'social', tier: 'sniffer_assisted', adult: false, features: 'No-Watermark Videos & Slides' },
  { key: 'vimeo', name: 'Vimeo', hosts: ['vimeo.com'], category: 'video', tier: 'direct', adult: false, features: 'Progressive MP4 & HLS Config' },
  { key: 'dailymotion', name: 'Dailymotion', hosts: ['dailymotion.com', 'dai.ly'], category: 'video', tier: 'direct', adult: false, features: 'Adaptive HLS Video' },
  { key: 'twitch', name: 'Twitch', hosts: ['twitch.tv', 'clips.twitch.tv'], category: 'video', tier: 'direct', adult: false, features: 'Clips & VOD via GQL API' },
  { key: 'kick', name: 'Kick', hosts: ['kick.com'], category: 'video', tier: 'direct', adult: false, features: 'Clips & VOD JSON API' },
  { key: 'streamable', name: 'Streamable', hosts: ['streamable.com'], category: 'video', tier: 'direct', adult: false, features: 'MP4 Video API' },
  { key: 'rumble', name: 'Rumble', hosts: ['rumble.com'], category: 'video', tier: 'sniffer_assisted', adult: false, features: 'MP4 & HLS Video' },
  { key: 'odysee', name: 'Odysee', hosts: ['odysee.com'], category: 'video', tier: 'sniffer_assisted', adult: false, features: 'MP4 & HLS Video' },
  { key: 'nicovideo', name: 'NicoNico', hosts: ['nicovideo.jp'], category: 'video', tier: 'sniffer_assisted', adult: false, features: 'Video Metadata & Live Sniffer' },
  { key: 'snapchat', name: 'Snapchat', hosts: ['snapchat.com'], category: 'video', tier: 'direct', adult: false, features: 'Spotlight MP4 Extractor' },

  // Social, Photo & Fediverse
  { key: 'telegram', name: 'Telegram', hosts: ['t.me', 'telegram.me'], category: 'social', tier: 'direct', adult: false, features: 'Public Channel Albums, Videos & Docs' },
  { key: 'bluesky', name: 'Bluesky', hosts: ['bsky.app'], category: 'social', tier: 'direct', adult: false, features: 'HLS Video & Carousels via ATProto' },
  { key: 'rednote', name: 'RedNote', hosts: ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com'], category: 'social', tier: 'direct', adult: false, features: 'HD Notes, xsec_token Protected' },
  { key: 'weibo', name: 'Weibo', hosts: ['weibo.com', 'weibo.cn'], category: 'social', tier: 'direct', adult: false, features: 'Multi-Photo Posts & Weibo TV' },
  { key: 'mastodon', name: 'Mastodon', hosts: ['mastodon.social', 'mstdn.jp', 'pawoo.net', 'baraag.net'], category: 'social', tier: 'direct', adult: false, features: 'Fediverse Status Media API' },
  { key: 'misskey', name: 'Misskey', hosts: ['misskey.io'], category: 'social', tier: 'direct', adult: false, features: 'Fediverse Notes Show API' },
  { key: 'tumblr', name: 'Tumblr', hosts: ['tumblr.com'], category: 'social', tier: 'direct', adult: false, features: 'Videos & Photo Sets' },
  { key: 'flickr', name: 'Flickr', hosts: ['flickr.com', 'flic.kr'], category: 'gallery', tier: 'direct', adult: false, features: 'High-Res Photo oEmbed' },

  // Audio & Music (7)
  { key: 'soundcloud', name: 'SoundCloud', hosts: ['soundcloud.com', 'on.soundcloud.com'], category: 'audio', tier: 'direct', adult: false, features: 'Dynamic JS client_id + MP3/HLS' },
  { key: 'bandcamp', name: 'Bandcamp', hosts: ['bandcamp.com'], category: 'audio', tier: 'direct', adult: false, features: 'Tracks & Full Albums' },
  { key: 'spotify', name: 'Spotify', hosts: ['open.spotify.com', 'spotify.link'], category: 'audio', tier: 'sniffer_assisted', adult: false, features: 'Cover Art + Preview + Metadata' },
  { key: 'applemusic', name: 'Apple Music', hosts: ['music.apple.com'], category: 'audio', tier: 'sniffer_assisted', adult: false, features: 'Artwork + AAC Preview' },
  { key: 'mixcloud', name: 'Mixcloud', hosts: ['mixcloud.com'], category: 'audio', tier: 'direct', adult: false, features: 'DJ Mixes M4A/HLS' },
  { key: 'audiomack', name: 'Audiomack', hosts: ['audiomack.com'], category: 'audio', tier: 'direct', adult: false, features: 'Audio Tracks & Streams' },
  { key: 'vocaroo', name: 'Vocaroo', hosts: ['vocaroo.com', 'voca.ro'], category: 'audio', tier: 'direct', adult: false, features: 'Direct MP3 Voice Clips' },

  // Art, Anime, Manga & Booru (15)
  { key: 'pixiv', name: 'Pixiv', hosts: ['pixiv.net'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Artworks & Ugoira Animations' },
  { key: 'wallhaven', name: 'Wallhaven', hosts: ['wallhaven.cc'], category: 'gallery', tier: 'direct', adult: false, features: '4K/8K Wallpapers API' },
  { key: 'danbooru', name: 'Danbooru', hosts: ['danbooru.donmai.us'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Artworks, Videos & MD5 Lens' },
  { key: 'gelbooru', name: 'Gelbooru', hosts: ['gelbooru.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Artworks DAPI JSON' },
  { key: 'konachan', name: 'Konachan', hosts: ['konachan.com', 'konachan.net'], category: 'gallery', tier: 'direct', adult: false, features: 'High-Res Anime Art JSON API' },
  { key: 'yandere', name: 'Yande.re', hosts: ['yande.re'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Scans & Art JSON API' },
  { key: 'safebooru', name: 'Safebooru', hosts: ['safebooru.org'], category: 'gallery', tier: 'direct', adult: false, features: 'Safe Anime Art DAPI JSON' },
  { key: 'e621', name: 'e621', hosts: ['e621.net'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Artworks & WebM' },
  { key: 'rule34', name: 'Rule34', hosts: ['rule34.xxx', 'rule34.paheal.net'], category: 'gallery', tier: 'direct', adult: true, features: 'Original Art & Video JSON API (18+)' },
  { key: 'imgur', name: 'Imgur', hosts: ['imgur.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Multi-Item Albums & Videos API' },
  { key: 'deviantart', name: 'DeviantArt', hosts: ['deviantart.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Artworks via Backend oEmbed' },
  { key: 'artstation', name: 'ArtStation', hosts: ['artstation.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Multi-Asset Project Galleries' },
  { key: 'unsplash', name: 'Unsplash', hosts: ['unsplash.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Full-Resolution Photography' },
  { key: 'mangadex', name: 'MangaDex', hosts: ['mangadex.org'], category: 'gallery', tier: 'direct', adult: false, features: 'Full Manga Chapters (PDF ready)' },
  { key: 'kemono', name: 'Kemono', hosts: ['kemono.su', 'kemono.party'], category: 'gallery', tier: 'direct', adult: false, features: 'Creator Post Attachments' },
  { key: 'coomer', name: 'Coomer', hosts: ['coomer.su', 'coomer.party'], category: 'gallery', tier: 'direct', adult: true, features: 'Creator Media Vault (18+)' },

  // Cloud Drives & File Hosts (12)
  { key: 'terabox', name: 'TeraBox', hosts: ['terabox.com', 'teraboxapp.com', '1024tera.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Share ID + surl + Access Code Decoder' },
  { key: 'quark', name: 'Quark Drive', hosts: ['pan.quark.cn'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Cloud Share + Access Code Decoder' },
  { key: 'ucdrive', name: 'UC Drive', hosts: ['drive.uc.cn'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Cloud Share + Access Code Decoder' },
  { key: 'baidu', name: 'Baidu Netdisk', hosts: ['pan.baidu.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Share ID + pwd Decoder' },
  { key: 'pan115', name: '115 Cloud', hosts: ['115.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Share ID + Access Code Decoder' },
  { key: 'pan123', name: '123Pan', hosts: ['123pan.com', '123684.com', '123865.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Share ID + Access Code Decoder' },
  { key: 'lanzou', name: 'Lanzou Cloud', hosts: ['lanzou.com', 'lanzouw.com', 'ilanzou.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Direct Link + Access Code Decoder' },
  { key: 'aliyun', name: 'Aliyun Drive', hosts: ['alipan.com', 'aliyundrive.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Share Link + Access Code Decoder' },
  { key: 'xunlei', name: 'Xunlei Pan', hosts: ['pan.xunlei.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Share Link + Access Code Decoder' },
  { key: 'cloud139', name: '139 Cloud', hosts: ['caiyun.139.com'], category: 'file', tier: 'sniffer_assisted', adult: false, features: 'Share Link + Access Code Decoder' },
  { key: 'pixeldrain', name: 'Pixeldrain', hosts: ['pixeldrain.com'], category: 'file', tier: 'direct', adult: false, features: 'Direct File & Video API' },
  { key: 'gofile', name: 'Gofile', hosts: ['gofile.io'], category: 'file', tier: 'direct', adult: false, features: 'Folder & Direct File API' },

  // 18+ Adult Vault (10)
  { key: 'pornhub', name: 'PornHub', hosts: ['pornhub.com'], category: 'adult', tier: 'direct', adult: true, features: 'HD MP4 & HLS (18+)' },
  { key: 'xvideos', name: 'XVideos', hosts: ['xvideos.com'], category: 'adult', tier: 'direct', adult: true, features: 'HD MP4 & HLS (18+)' },
  { key: 'xhamster', name: 'XHamster', hosts: ['xhamster.com'], category: 'adult', tier: 'direct', adult: true, features: 'MP4 & HLS (18+)' },
  { key: 'redtube', name: 'RedTube', hosts: ['redtube.com'], category: 'adult', tier: 'direct', adult: true, features: 'MP4 & HLS (18+)' },
  { key: 'spankbang', name: 'SpankBang', hosts: ['spankbang.com'], category: 'adult', tier: 'direct', adult: true, features: 'HD Video & HLS (18+)' },
  { key: 'xnxx', name: 'XNXX', hosts: ['xnxx.com'], category: 'adult', tier: 'direct', adult: true, features: 'MP4 & HLS (18+)' },
  { key: 'eporner', name: 'Eporner', hosts: ['eporner.com'], category: 'adult', tier: 'direct', adult: true, features: '4K/HD MP4 (18+)' },
  { key: 'thisvid', name: 'ThisVid', hosts: ['thisvid.com'], category: 'adult', tier: 'direct', adult: true, features: 'MP4 Video (18+)' },
  { key: 'nhentai', name: 'nHentai', hosts: ['nhentai.net'], category: 'adult', tier: 'direct', adult: true, features: 'Full Doujin Galleries -> PDF (18+)' },
  { key: 'ehentai', name: 'E-Hentai', hosts: ['e-hentai.org', 'exhentai.org'], category: 'adult', tier: 'direct', adult: true, features: 'Gallery API Metadata (18+)' }
];

const AUDIO_EXT_KEYS = new Set(['mixcloud', 'audiomack', 'vocaroo']);
const VIDEO_EXT_KEYS = new Set(['vimeo', 'dailymotion', 'twitch', 'kick', 'rumble', 'odysee', 'streamable', 'nicovideo', 'flickr', 'snapchat']);
const IMAGEBOARD_KEYS = new Set(['wallhaven', 'danbooru', 'gelbooru', 'konachan', 'yandere', 'safebooru', 'e621', 'rule34', 'imgur', 'deviantart', 'artstation', 'unsplash', 'mangadex', 'kemono', 'coomer']);
const CLOUD_KEYS = new Set(['terabox', 'quark', 'ucdrive', 'baidu', 'pan115', 'pan123', 'lanzou', 'aliyun', 'xunlei', 'cloud139', 'pixeldrain', 'gofile']);
const ADULT_KEYS = new Set(['pornhub', 'xvideos', 'xhamster', 'redtube', 'spankbang', 'xnxx', 'eporner', 'thisvid', 'nhentai', 'ehentai']);

export function detectPlatform(url) {
  const host = parseUrlHost(url);
  if (!host) return { key: 'generic', name: 'Web', category: 'generic', tier: 'generic', adult: false };
  for (const entry of PLATFORM_CATALOG) {
    if (entry.hosts.some((h) => host === h || host.endsWith('.' + h))) {
      return entry;
    }
  }
  return { key: 'generic', name: host, category: 'generic', tier: 'generic', adult: false };
}

export async function extract(rawUrl, options = {}) {
  const cloudParsed = parseCloudShareText(rawUrl);
  const url = cleanUrl(cloudParsed.matched ? cloudParsed.cleanLink : rawUrl);
  if (!url) {
    return buildErrorResult(rawUrl, 'Invalid HTTP/HTTPS URL or cloud share link', { code: 'INVALID_URL' });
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
  else if (AUDIO_EXT_KEYS.has(key)) result = await extractExtendedAudio(url, ctx, key);
  else if (key === 'bilibili') result = await extractBilibili(url, ctx);
  else if (key === 'pixiv') result = await extractPixiv(url, ctx);
  else if (key === 'rednote') result = await extractRedNote(url, ctx);
  else if (key === 'douyin' || key === 'weibo') result = await extractDouyinWeibo(url, ctx, key);
  else if (key === 'telegram') result = await extractTelegram(url, ctx);
  else if (key === 'bluesky') result = await extractBluesky(url, ctx);
  else if (key === 'tumblr' || key === 'mastodon' || key === 'misskey') result = await extractFediverseAndTumblr(url, ctx, key);
  else if (VIDEO_EXT_KEYS.has(key)) result = await extractVideoExtended(url, ctx, key);
  else if (IMAGEBOARD_KEYS.has(key)) result = await extractImageboards(url, ctx, key);
  else if (CLOUD_KEYS.has(key)) result = await extractCloudShare(cloudParsed.matched ? rawUrl : url, ctx, key);
  else if (ADULT_KEYS.has(key)) result = await extractAdult(url, ctx, key);
  else result = await extractGeneric(url, ctx);

  // Capability-first cascade: never override YouTube Community Post when already succeeded
  const isYtPost = key === 'youtube' && isYouTubeCommunityPostUrl(url) && result?.ok && result.formats?.length;
  if (!isYtPost && (!result?.ok || !result.formats?.length) && companion) {
    const comp = await companion.extract(url, { allowAdult: ctx.allowAdult });
    if (comp?.ok) return comp;
  }

  return result;
}

export {
  cleanUrl,
  parseUrlHost,
  sniffMediaType,
  httpMultipartUpload,
  lookupTikTokProfile,
  CloakWaguriClient,
  CompanionClient,
  parseCloudShareText,
  resolveLink,
  checkUsernameAcrossPlatforms,
  checkDomainsDoH,
  inspectMediaOrigin,
  computeMd5Hex,
  inspectExifC2pa,
  lookupBooruMd5,
  uploadEphemeralImage,
  searchTraceMoe,
  searchIqdb,
  parseIqdbHtml,
  buildVisualEngineLinks
};
