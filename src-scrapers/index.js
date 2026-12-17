import {
  cleanUrl,
  parseUrlHost,
  buildErrorResult,
  buildMediaResult,
  buildProfileFeedResult,
  resolveCookieHeader
} from './core/normalize.js';
import { fetchText, fetchJson, resolveRedirects, sniffMediaType, httpMultipartUpload } from './core/httpClient.js';
import { getImageProxyHeaders, isValidImageContentType } from './core/imageHeaders.js';
import { CloakWaguriClient } from './core/waguriClient.js';
import { CompanionClient } from './core/companionClient.js';

import { extractYouTube, extractYouTubeProfileFeed, isYouTubeCommunityPostUrl, isYouTubeProfileUrl } from './extractors/youtube.js';
import { extractTikTok, fetchTikTokProfilePage, isTikTokProfileUrl, lookupTikTokProfile } from './extractors/tiktok.js';
import { extractInstagram, extractInstagramProfile, isInstagramProfileUrl } from './extractors/instagram.js';
import { extractTwitter, extractTwitterProfile, isTwitterProfileUrl } from './extractors/twitter.js';
import { extractPinterest, extractPinterestProfile, isPinterestProfileUrl } from './extractors/pinterest.js';
import { extractThreads } from './extractors/threads.js';
import { extractReddit, extractRedditProfile, isRedditProfileUrl } from './extractors/reddit.js';
import { extractFacebook, extractFacebookProfile, isFacebookProfileUrl } from './extractors/facebook.js';
import {
  extractSoundCloud,
  extractSoundCloudProfile,
  isSoundCloudProfileUrl,
  extractBandcamp,
  extractSpotify,
  extractAppleMusic,
  extractExtendedAudio
} from './extractors/music.js';
import {
  extractBilibili,
  extractBilibiliProfile,
  isBilibiliProfileUrl,
  extractPixiv,
  extractPixivProfile,
  isPixivProfileUrl,
  extractRedNote,
  extractRedNoteProfile,
  isRedNoteProfileUrl,
  extractDouyinWeibo,
  extractDouyinProfile,
  isDouyinProfileUrl
} from './extractors/asiaSocial.js';
import { extractTelegram, extractTelegramProfile, isTelegramProfileUrl } from './extractors/telegram.js';
import { extractBluesky, extractBlueskyProfile, isBlueskyProfileUrl } from './extractors/bluesky.js';
import { extractVideoExtended } from './extractors/videoExtended.js';
import { extractImageboards, extractImageboardProfile, isImageboardProfileUrl } from './extractors/imageboards.js';
import { extractAdult } from './extractors/adult.js';
import { extractFediverseAndTumblr, extractMastodonProfile, isMastodonProfileUrl } from './extractors/fediverse.js';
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
  // Video & Streaming
  { key: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be', 'music.youtube.com'], category: 'video', tier: 'direct', adult: false, features: 'Community Posts & Polls, Adaptive HD+Audio, Channel Feeds' },
  { key: 'tiktok', name: 'TikTok', hosts: ['tiktok.com', 'vt.tiktok.com', 'vm.tiktok.com'], category: 'social', tier: 'direct', adult: false, features: 'No-Watermark Video, Photo Slideshows, Profile Feeds' },
  { key: 'instagram', name: 'Instagram', hosts: ['instagram.com', 'instagr.am', 'ddinstagram.com'], category: 'social', tier: 'sniffer_assisted', adult: false, features: 'Reels, Carousels, Stories (session/sniffer)' },
  { key: 'twitter', name: 'X / Twitter', hosts: ['twitter.com', 'x.com', 'fxtwitter.com'], category: 'social', tier: 'direct', adult: false, features: 'HD Video, GIFs, Multi-Photo Threads, Polls' },
  { key: 'pinterest', name: 'Pinterest', hosts: ['pinterest.com', 'pin.it'], category: 'gallery', tier: 'direct', adult: false, features: 'HD Pins, Video Pins, Idea Pins' },
  { key: 'threads', name: 'Threads', hosts: ['threads.net', 'threads.com'], category: 'social', tier: 'sniffer_assisted', adult: false, features: 'Videos & Photo Carousels' },
  { key: 'reddit', name: 'Reddit', hosts: ['reddit.com', 'redd.it', 'v.redd.it', 'i.redd.it'], category: 'social', tier: 'direct', adult: false, features: 'DASH Video + Audio, Galleries, User/Sub Feeds' },
  { key: 'facebook', name: 'Facebook', hosts: ['facebook.com', 'fb.watch', 'fb.com'], category: 'social', tier: 'sniffer_assisted', adult: false, features: 'Reels, HD Video, Photos' },
  { key: 'bilibili', name: 'Bilibili', hosts: ['bilibili.com', 'b23.tv', 'bilibili.tv'], category: 'video', tier: 'direct', adult: false, features: 'DASH 1080p+ Video/Audio, Multi-Part & Space Feeds' },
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
  { key: 'telegram', name: 'Telegram', hosts: ['t.me', 'telegram.me'], category: 'social', tier: 'direct', adult: false, features: 'Public Channel Feeds, Albums, Videos & Docs' },
  { key: 'bluesky', name: 'Bluesky', hosts: ['bsky.app'], category: 'social', tier: 'direct', adult: false, features: 'HLS Video, Carousels & Profile Feeds via ATProto' },
  { key: 'rednote', name: 'RedNote', hosts: ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com'], category: 'social', tier: 'direct', adult: false, features: 'HD Notes, xsec_token Protected' },
  { key: 'weibo', name: 'Weibo', hosts: ['weibo.com', 'weibo.cn'], category: 'social', tier: 'direct', adult: false, features: 'Multi-Photo Posts & Weibo TV' },
  { key: 'mastodon', name: 'Mastodon', hosts: ['mastodon.social', 'mstdn.jp', 'pawoo.net', 'baraag.net'], category: 'social', tier: 'direct', adult: false, features: 'Fediverse Status & Profile Feeds API' },
  { key: 'misskey', name: 'Misskey', hosts: ['misskey.io'], category: 'social', tier: 'direct', adult: false, features: 'Fediverse Notes Show API' },
  { key: 'tumblr', name: 'Tumblr', hosts: ['tumblr.com'], category: 'social', tier: 'direct', adult: false, features: 'Videos & Photo Sets' },
  { key: 'flickr', name: 'Flickr', hosts: ['flickr.com', 'flic.kr'], category: 'gallery', tier: 'direct', adult: false, features: 'High-Res Photo oEmbed' },

  // Audio & Music
  { key: 'soundcloud', name: 'SoundCloud', hosts: ['soundcloud.com', 'on.soundcloud.com'], category: 'audio', tier: 'direct', adult: false, features: 'Dynamic JS client_id + MP3/HLS + Artist Feeds' },
  { key: 'bandcamp', name: 'Bandcamp', hosts: ['bandcamp.com'], category: 'audio', tier: 'direct', adult: false, features: 'Tracks & Full Albums' },
  { key: 'spotify', name: 'Spotify', hosts: ['open.spotify.com', 'spotify.link'], category: 'audio', tier: 'sniffer_assisted', adult: false, features: 'Cover Art + Preview + Metadata' },
  { key: 'applemusic', name: 'Apple Music', hosts: ['music.apple.com'], category: 'audio', tier: 'sniffer_assisted', adult: false, features: 'Artwork + AAC Preview' },
  { key: 'mixcloud', name: 'Mixcloud', hosts: ['mixcloud.com'], category: 'audio', tier: 'direct', adult: false, features: 'DJ Mixes M4A/HLS' },
  { key: 'audiomack', name: 'Audiomack', hosts: ['audiomack.com'], category: 'audio', tier: 'direct', adult: false, features: 'Audio Tracks & Streams' },
  { key: 'vocaroo', name: 'Vocaroo', hosts: ['vocaroo.com', 'voca.ro'], category: 'audio', tier: 'direct', adult: false, features: 'Direct MP3 Voice Clips' },

  // Art, Anime, Manga & Booru
  { key: 'pixiv', name: 'Pixiv', hosts: ['pixiv.net'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Artworks & Ugoira Animations' },
  { key: 'wallhaven', name: 'Wallhaven', hosts: ['wallhaven.cc'], category: 'gallery', tier: 'direct', adult: false, features: '4K/8K Wallpapers API' },
  { key: 'danbooru', name: 'Danbooru', hosts: ['danbooru.donmai.us'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Artworks, Tag Feeds & MD5 Lens' },
  { key: 'gelbooru', name: 'Gelbooru', hosts: ['gelbooru.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Artworks DAPI JSON & Tag Feeds' },
  { key: 'konachan', name: 'Konachan', hosts: ['konachan.com', 'konachan.net'], category: 'gallery', tier: 'direct', adult: false, features: 'High-Res Anime Art JSON API & Tag Feeds' },
  { key: 'yandere', name: 'Yande.re', hosts: ['yande.re'], category: 'gallery', tier: 'direct', adult: false, features: 'Original Scans & Art JSON API & Tag Feeds' },
  { key: 'safebooru', name: 'Safebooru', hosts: ['safebooru.org'], category: 'gallery', tier: 'direct', adult: false, features: 'Safe Anime Art DAPI JSON' },
  { key: 'e621', name: 'e621', hosts: ['e621.net'], category: 'gallery', tier: 'direct', adult: true, features: 'Original Artworks & WebM' },
  { key: 'rule34', name: 'Rule34', hosts: ['rule34.xxx', 'rule34.paheal.net'], category: 'gallery', tier: 'direct', adult: true, features: 'Original Art & Video JSON API (18+)' },
  { key: 'imgur', name: 'Imgur', hosts: ['imgur.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Multi-Item Albums & Videos API' },
  { key: 'deviantart', name: 'DeviantArt', hosts: ['deviantart.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Artworks via Backend oEmbed' },
  { key: 'artstation', name: 'ArtStation', hosts: ['artstation.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Multi-Asset Project Galleries' },
  { key: 'unsplash', name: 'Unsplash', hosts: ['unsplash.com'], category: 'gallery', tier: 'direct', adult: false, features: 'Full-Resolution Photography' },
  { key: 'mangadex', name: 'MangaDex', hosts: ['mangadex.org'], category: 'gallery', tier: 'direct', adult: false, features: 'Full Manga Chapters (PDF ready)' },
  { key: 'kemono', name: 'Kemono', hosts: ['kemono.su', 'kemono.party'], category: 'gallery', tier: 'direct', adult: true, features: 'Creator Post Attachments & Feeds' },
  { key: 'coomer', name: 'Coomer', hosts: ['coomer.su', 'coomer.party'], category: 'gallery', tier: 'direct', adult: true, features: 'Creator Media Vault & Feeds (18+)' },

  // Cloud Drives & File Hosts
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

  // 18+ Adult Vault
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

export function normalizeYtDlpResult(rawYtData, sourceUrl, opts = {}) {
  let yt = rawYtData;
  if (typeof yt === 'string') {
    try { yt = JSON.parse(yt); } catch { return null; }
  }
  if (!yt || typeof yt !== 'object') return null;

  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);

  // Playlist / Channel / Profile entries
  if (Array.isArray(yt.entries) && (opts.asProfileFeed || yt._type === 'playlist' || yt.entries.length > 1)) {
    const entries = yt.entries.filter(Boolean);
    const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : 0;
    const sliced = entries.slice(offset, offset + pageSize).map((e, idx) => {
      const hasV = e.vcodec ? e.vcodec !== 'none' : true;
      const thumb = e.thumbnail || (Array.isArray(e.thumbnails) && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : '');
      return {
        id: String(e.id || idx),
        url: e.webpage_url || e.original_url || e.url || sourceUrl,
        title: e.title || `Item ${idx + 1}`,
        thumbnail: thumb,
        duration: Number(e.duration) || 0,
        mediaType: hasV ? 'video' : 'audio',
        downloadUrl: (!e.webpage_url && e.url) ? e.url : '',
        stats: {
          views: Number(e.view_count) || 0,
          likes: Number(e.like_count) || 0
        }
      };
    });
    const hasMore = offset + pageSize < entries.length;
    return buildProfileFeedResult({
      engine: 'yt-dlp_native',
      tier: 'native',
      platform: yt.extractor_key || yt.extractor || opts.platformKey || 'yt-dlp',
      platformKey: opts.platformKey || String(yt.extractor_key || 'generic').toLowerCase(),
      url: yt.webpage_url || sourceUrl,
      title: yt.title || yt.uploader || yt.channel || 'Creator Feed',
      author: yt.uploader || yt.channel || '',
      handle: yt.uploader_id ? `@${String(yt.uploader_id).replace(/^@/, '')}` : '',
      avatar: yt.thumbnail || (Array.isArray(yt.thumbnails) && yt.thumbnails.length ? yt.thumbnails[yt.thumbnails.length - 1].url : ''),
      bio: yt.description || '',
      stats: {
        followers: Number(yt.channel_follower_count) || 0,
        posts: Number(yt.playlist_count) || entries.length
      },
      page,
      pageSize,
      hasMore,
      nextCursor: hasMore ? String(offset + pageSize) : null,
      items: sliced
    });
  }

  // Unwrap single-entry playlist wrapper
  const itemData = (Array.isArray(yt.entries) && yt.entries.length === 1 && yt.entries[0]) ? yt.entries[0] : yt;
  const rawFormats = Array.isArray(itemData.formats) ? itemData.formats : [];
  const audioTracks = rawFormats
    .filter((f) => f?.url && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
    .sort((a, b) => (Number(b.abr || b.tbr) || 0) - (Number(a.abr || a.tbr) || 0));
  const bestM4a = audioTracks.find((a) => ['m4a', 'mp4', 'aac'].includes(String(a.ext || '').toLowerCase())) || null;
  const bestWebm = audioTracks.find((a) => ['webm', 'opus', 'ogg'].includes(String(a.ext || '').toLowerCase())) || null;
  const bestAnyAudio = audioTracks[0] || null;

  const formats = [];
  for (const f of rawFormats) {
    if (!f?.url) continue;
    const hasVideo = Boolean(f.vcodec && f.vcodec !== 'none');
    const hasInlineAudio = Boolean(f.acodec && f.acodec !== 'none');
    const isHls = String(f.protocol || '').toLowerCase().includes('m3u8') || /\.m3u8(?:[?#]|$)/i.test(f.url);
    const isDash = String(f.protocol || '').toLowerCase().includes('dash') || /\.mpd(?:[?#]|$)/i.test(f.url);
    const ext = String(f.ext || (hasVideo ? 'mp4' : 'm4a')).toLowerCase();
    const pairedAudio = (hasVideo && !hasInlineAudio)
      ? (((ext === 'mp4' || ext === 'm4v') ? bestM4a : (ext === 'webm' ? bestWebm : null)) || bestAnyAudio)
      : null;
    const needsMux = Boolean(pairedAudio);
    const planKind = (isHls || isDash) ? 'manifest' : (needsMux ? 'split' : 'direct');
    const fmtId = String(f.format_id || formats.length);
    const formatSpec = (needsMux && pairedAudio?.format_id) ? `${fmtId}+${pairedAudio.format_id}` : fmtId;
    const q = f.height ? `${f.height}p` : (f.format_note || (hasVideo ? 'Video' : 'Audio'));
    const aExt = pairedAudio ? String(pairedAudio.ext || 'm4a').toLowerCase() : '';
    const aMime = aExt === 'webm' || aExt === 'opus'
      ? 'audio/webm'
      : (aExt === 'ogg' ? 'audio/ogg' : 'audio/mp4');
    formats.push({
      id: fmtId,
      type: hasVideo ? 'video' : 'audio',
      label: hasVideo
        ? (needsMux ? `${q} (${ext.toUpperCase()} + Audio Mux)` : `${q} (${ext.toUpperCase()})`)
        : `Audio Only (${ext.toUpperCase()} ${Math.round(Number(f.abr || f.tbr) || 128)}kbps)`,
      ext,
      mime: hasVideo ? `video/${ext === 'mp4' ? 'mp4' : ext}` : `audio/${ext === 'm4a' ? 'mp4' : ext}`,
      quality: q,
      bitrate: Math.round((Number(f.tbr || f.vbr || f.abr) || 0) * 1000),
      filesize: Number(f.filesize || f.filesize_approx) || 0,
      url: f.url,
      headers: f.http_headers || itemData.http_headers || {},
      hasVideo,
      hasAudio: hasInlineAudio || needsMux,
      isHls,
      needsMux,
      planKind,
      formatSpec,
      ...(needsMux ? {
        audioUrl: pairedAudio.url,
        audioMime: aMime,
        audioExt: aExt,
        audioFormatId: pairedAudio.format_id ? String(pairedAudio.format_id) : ''
      } : {})
    });
  }

  if (!formats.length && itemData.url) {
    const ext = String(itemData.ext || 'mp4').toLowerCase();
    const isAud = itemData.vcodec === 'none';
    const isHls = /\.m3u8(?:[?#]|$)/i.test(itemData.url);
    const isDash = /\.mpd(?:[?#]|$)/i.test(itemData.url);
    const fmtId = String(itemData.format_id || 'native_0');
    formats.push({
      id: fmtId,
      type: isAud ? 'audio' : 'video',
      label: `${itemData.resolution || 'Best'} (${ext.toUpperCase()})`,
      ext,
      quality: itemData.resolution || 'Best',
      url: itemData.url,
      headers: itemData.http_headers || {},
      hasVideo: !isAud,
      hasAudio: true,
      isHls,
      needsMux: false,
      planKind: (isHls || isDash) ? 'manifest' : 'direct',
      formatSpec: fmtId
    });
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

  if (!formats.length) return null;

  const hasVideo = formats.some((f) => f.hasVideo);
  const thumb = itemData.thumbnail || (Array.isArray(itemData.thumbnails) && itemData.thumbnails.length ? itemData.thumbnails[itemData.thumbnails.length - 1].url : '');
  return buildMediaResult({
    engine: 'yt-dlp_native',
    tier: 'native',
    platform: itemData.extractor_key || itemData.extractor || opts.platformKey || 'yt-dlp',
    platformKey: opts.platformKey || String(itemData.extractor_key || 'generic').toLowerCase(),
    contentType: hasVideo ? 'video' : 'audio',
    title: itemData.title || 'Media',
    author: itemData.uploader || itemData.channel || '',
    authorHandle: itemData.uploader_id ? `@${String(itemData.uploader_id).replace(/^@/, '')}` : '',
    caption: itemData.description || '',
    thumbnail: thumb,
    duration: Number(itemData.duration) || 0,
    stats: {
      views: Number(itemData.view_count) || 0,
      likes: Number(itemData.like_count) || 0,
      comments: Number(itemData.comment_count) || 0
    },
    headers: itemData.http_headers || {},
    items: [{ index: 0, type: hasVideo ? 'video' : 'audio', url: formats[0].url, thumbnail: thumb, ext: formats[0].ext, title: itemData.title || 'Media' }],
    formats,
    sourceUrl: itemData.webpage_url || sourceUrl
  });
}

function buildContext(url, options = {}) {
  const waguri = options.waguriEnabled !== false
    ? (options.waguri || new CloakWaguriClient({ baseUrl: options.waguriUrl, transport: options.transport }))
    : null;
  const companion = options.companionUrl
    ? (options.companion || new CompanionClient({ baseUrl: options.companionUrl, transport: options.transport }))
    : (options.companion || null);
  const nativeEngine = options.nativeEngine ||
    (options.useNativeEngine !== false ? (globalThis.VexzhaEngine || globalThis.Capacitor?.Plugins?.VexzhaEngine || null) : null);

  const getCookiesForUrl = (u) => {
    const target = u || url;
    if (options.cookieHeader) return String(options.cookieHeader);
    const resolved = resolveCookieHeader(target, options);
    if (resolved) return resolved;
    return waguri ? waguri.getCachedCookies(target) : '';
  };

  return {
    allowAdult: Boolean(options.allowAdult),
    cookiesByDomain: options.cookiesByDomain || null,
    cookieHeader: options.cookieHeader || (typeof options.cookies === 'string' ? options.cookies : ''),
    cookies: getCookiesForUrl(url),
    getCookiesForUrl,
    transport: options.transport,
    waguri,
    companion,
    nativeEngine,
    normalizeYtDlp: normalizeYtDlpResult,
    fetchText: (u, o = {}) => {
      const ck = getCookiesForUrl(u);
      return fetchText(u, {
        transport: options.transport,
        cookiesByDomain: options.cookiesByDomain,
        cookieHeader: ck,
        ...o
      });
    },
    fetchJson: (u, o = {}) => {
      const ck = getCookiesForUrl(u);
      return fetchJson(u, {
        transport: options.transport,
        cookiesByDomain: options.cookiesByDomain,
        cookieHeader: ck,
        ...o
      });
    },
    resolveRedirects: (u, o = {}) => resolveRedirects(u, { transport: options.transport, ...o })
  };
}

export async function fetchProfilePage(rawUrl, opts = { cursor: null, page: 1, pageSize: 8 }, options = {}) {
  const url = cleanUrl(rawUrl) || (isTikTokProfileUrl(rawUrl) ? rawUrl : '');
  const isHandle = !url && /^@[A-Za-z0-9._]+$/.test(String(rawUrl || '').trim());
  const effectiveUrl = isHandle ? `https://www.tiktok.com/${String(rawUrl).trim()}` : url;
  if (!effectiveUrl) {
    return buildErrorResult(rawUrl, 'Invalid profile URL', { code: 'INVALID_URL' });
  }

  const platform = detectPlatform(effectiveUrl);
  const ctx = buildContext(effectiveUrl, options);
  const pageOpts = {
    cursor: opts?.cursor ?? null,
    page: Math.max(1, Number(opts?.page) || 1),
    pageSize: Math.max(1, Number(opts?.pageSize) || 8)
  };

  if (platform.adult && !ctx.allowAdult) {
    return buildErrorResult(effectiveUrl, '18+ domain blocked by local Age Gate. Enable Adult Mode in Settings.', {
      platform: platform.name,
      platformKey: platform.key,
      isAdult: true,
      code: 'ADULT_GATE_REQUIRED'
    });
  }

  const key = platform.key;
  let result = null;
  if (key === 'tiktok') result = await fetchTikTokProfilePage(effectiveUrl, pageOpts, ctx);
  else if (key === 'youtube') result = await extractYouTubeProfileFeed(effectiveUrl, pageOpts, ctx);
  else if (key === 'reddit') result = await extractRedditProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'bluesky') result = await extractBlueskyProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'mastodon') result = await extractMastodonProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'telegram') result = await extractTelegramProfile(effectiveUrl, pageOpts, ctx);
  else if (IMAGEBOARD_KEYS.has(key)) result = await extractImageboardProfile(effectiveUrl, pageOpts, ctx, key);
  else if (key === 'soundcloud') result = await extractSoundCloudProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'bilibili') result = await extractBilibiliProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'instagram') result = await extractInstagramProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'twitter') result = await extractTwitterProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'pinterest') result = await extractPinterestProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'facebook') result = await extractFacebookProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'pixiv') result = await extractPixivProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'rednote') result = await extractRedNoteProfile(effectiveUrl, pageOpts, ctx);
  else if (key === 'douyin') result = await extractDouyinProfile(effectiveUrl, pageOpts, ctx);

  if ((!result || !result.ok || (result.needsCookies && !result.items?.length)) && ctx.nativeEngine?.extractWithYtDlp) {
    try {
      const start = (pageOpts.page - 1) * pageOpts.pageSize + 1;
      const end = start + pageOpts.pageSize - 1;
      const ytRes = await ctx.nativeEngine.extractWithYtDlp({
        url: effectiveUrl,
        cookieHeader: ctx.getCookiesForUrl(effectiveUrl),
        playlistItems: `${start}:${end}`
      });
      if (ytRes?.ok && ytRes.data) {
        const norm = normalizeYtDlpResult(ytRes.data, effectiveUrl, {
          asProfileFeed: true,
          page: pageOpts.page,
          pageSize: pageOpts.pageSize,
          platformKey: key
        });
        if (norm?.ok && norm.items?.length) return norm;
      }
    } catch {}
  }

  return result || buildErrorResult(effectiveUrl, `Profile feed not supported for ${platform.name}`, {
    platform: platform.name,
    platformKey: key
  });
}

export async function extract(rawUrl, options = {}) {
  const cloudParsed = parseCloudShareText(rawUrl);
  const url = cleanUrl(cloudParsed.matched ? cloudParsed.cleanLink : rawUrl);
  if (!url) {
    return buildErrorResult(rawUrl, 'Invalid HTTP/HTTPS URL or cloud share link', { code: 'INVALID_URL' });
  }

  const platform = detectPlatform(url);
  const ctx = buildContext(url, options);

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

  // Never override adult gate or already-succeeded YouTube Community Post
  if (result?.code === 'ADULT_GATE_REQUIRED') return result;
  const isYtPost = key === 'youtube' && isYouTubeCommunityPostUrl(url) && result?.ok && result.formats?.length;
  const isProfileFeedOk = result?.ok && result.contentType === 'profile_feed';
  const needsFallback = !isYtPost && !isProfileFeedOk && (!result?.ok || !result.formats?.length);

  if (needsFallback && ctx.nativeEngine && typeof ctx.nativeEngine.extractWithYtDlp === 'function') {
    try {
      const ytRes = await ctx.nativeEngine.extractWithYtDlp({
        url,
        cookieHeader: ctx.getCookiesForUrl(url)
      });
      if (ytRes?.ok && ytRes.data) {
        const norm = normalizeYtDlpResult(ytRes.data, url, { platformKey: key });
        if (norm?.ok && (norm.formats?.length || norm.items?.length)) return norm;
      }
    } catch {}
  }

  if (needsFallback && ctx.companion) {
    const comp = await ctx.companion.extract(url, { allowAdult: ctx.allowAdult });
    if (comp?.ok) return comp;
  }

  return result;
}

export const extractMedia = extract;

export {
  cleanUrl,
  parseUrlHost,
  buildMediaResult,
  buildProfileFeedResult,
  buildErrorResult,
  resolveCookieHeader,
  sniffMediaType,
  httpMultipartUpload,
  getImageProxyHeaders,
  isValidImageContentType,
  lookupTikTokProfile,
  fetchTikTokProfilePage,
  isTikTokProfileUrl,
  isYouTubeProfileUrl,
  isRedditProfileUrl,
  isBlueskyProfileUrl,
  isTelegramProfileUrl,
  isMastodonProfileUrl,
  isImageboardProfileUrl,
  isSoundCloudProfileUrl,
  isBilibiliProfileUrl,
  isInstagramProfileUrl,
  isTwitterProfileUrl,
  isPinterestProfileUrl,
  isFacebookProfileUrl,
  isPixivProfileUrl,
  isRedNoteProfileUrl,
  isDouyinProfileUrl,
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
