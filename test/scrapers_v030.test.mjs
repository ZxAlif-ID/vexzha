import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extract,
  fetchProfilePage,
  getImageProxyHeaders,
  isValidImageContentType,
  buildProfileFeedResult,
  normalizeYtDlpResult,
  CloakWaguriClient,
  inspectMediaOrigin,
  uploadEphemeralImage,
  lookupBooruMd5,
  searchTraceMoe
} from '../src-scrapers/index.js';

function mockTransport(routes) {
  return async (url, req = {}) => {
    for (const [matcher, handler] of routes) {
      if ((typeof matcher === 'string' && url.includes(matcher)) || (matcher instanceof RegExp && matcher.test(url))) {
        const res = typeof handler === 'function' ? await handler(url, req) : handler;
        const status = res.status ?? 200;
        return {
          ok: status >= 200 && status < 300,
          status,
          url: res.url || url,
          headers: res.headers || {},
          body: typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
        };
      }
    }
    return { ok: false, status: 404, url, headers: {}, body: '' };
  };
}

test('imageHeaders: enforces per-host Referer/Origin/Accept policy and rejects HTML 403 masquerading as images', () => {
  const yt = getImageProxyHeaders('https://yt3.ggpht.com/abc=s0', 'https://www.youtube.com/post/Ugkx123');
  assert.equal(yt.Referer, undefined);
  assert.equal(yt.Origin, undefined);
  assert.ok(!yt.Accept.includes('image/avif'));

  const ytimg = getImageProxyHeaders('https://i.ytimg.com/vi/abc/hqdefault.jpg', 'https://www.youtube.com/watch?v=abc');
  assert.equal(ytimg.Referer, undefined);
  assert.equal(ytimg.Origin, undefined);

  const guc = getImageProxyHeaders('https://lh3.googleusercontent.com/xyz=s0');
  assert.equal(guc.Referer, undefined);
  assert.equal(guc.Origin, undefined);

  const px = getImageProxyHeaders('https://i.pximg.net/img-original/img/123_p0.png');
  assert.equal(px.Referer, 'https://www.pixiv.net/');
  assert.equal(px.Origin, undefined);

  const tt = getImageProxyHeaders('https://p16-sign.tiktokcdn.com/obj/123.jpg');
  assert.match(tt['User-Agent'], /Android/i);
  assert.equal(tt.Origin, undefined);
  assert.equal(tt.Referer, 'https://www.tiktok.com/');

  const fb = getImageProxyHeaders('https://scontent.xx.fbcdn.net/v/t1/img.jpg');
  assert.match(fb['User-Agent'], /Android/i);
  assert.equal(fb.Origin, undefined);

  const ig = getImageProxyHeaders('https://scontent.cdninstagram.com/v/img.jpg');
  assert.match(ig['User-Agent'], /Android/i);
  assert.equal(ig.Origin, undefined);

  const tw = getImageProxyHeaders('https://pbs.twimg.com/media/abc.jpg');
  assert.match(tw['User-Agent'], /Android/i);
  assert.equal(tw.Origin, undefined);

  const rd = getImageProxyHeaders('https://i.redd.it/xyz.png');
  assert.match(rd['User-Agent'], /Android/i);
  assert.equal(rd.Origin, undefined);

  // Content-Type & magic byte validation
  assert.equal(isValidImageContentType('text/html; charset=utf-8'), false);
  assert.equal(isValidImageContentType('text/plain', new TextEncoder().encode('403 Forbidden')), false);
  assert.equal(isValidImageContentType('image/jpeg', new TextEncoder().encode('<!DOCTYPE html><html><body>403</body></html>')), false);
  assert.equal(isValidImageContentType('', new TextEncoder().encode('<html>Access Denied</html>')), false);
  assert.equal(isValidImageContentType('application/octet-stream', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(isValidImageContentType('image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), true);
});

test('buildProfileFeedResult and TikTok multi-strategy profile feed (@fillavar, @whq889q, SIGI_STATE, error fallback)', async () => {
  const manual = buildProfileFeedResult({
    platform: 'TikTok',
    platformKey: 'tiktok',
    url: 'https://www.tiktok.com/@fillavar',
    author: 'Filla',
    handle: '@fillavar',
    items: [{ id: '1', url: 'https://www.tiktok.com/@fillavar/video/1', title: 'Clip 1', mediaType: 'video' }],
    page: 1,
    pageSize: 8,
    hasMore: true,
    nextCursor: '1700000'
  });
  assert.equal(manual.ok, true);
  assert.equal(manual.contentType, 'profile_feed');
  assert.equal(manual.pageSize, 8);
  assert.equal(manual.hasMore, true);
  assert.equal(manual.nextCursor, '1700000');

  // Strategy A: tikwm user/posts + user/info for @fillavar with page 2 cursor
  const postsCalls = [];
  const transport = mockTransport([
    ['tikwm.com/api/user/posts', (_u, req) => {
      postsCalls.push(req.body);
      const isPage2 = String(req.body || '').includes('cursor=800');
      return {
        body: {
          code: 0,
          data: {
            hasMore: !isPage2,
            cursor: isPage2 ? 0 : 800,
            videos: Array.from({ length: isPage2 ? 3 : 8 }, (_, idx) => ({
              video_id: `${isPage2 ? 'p2_' : 'p1_'}${idx}`,
              title: `Post ${idx}`,
              cover: `https://p16.tiktokcdn.com/c_${idx}.jpg`,
              play: `https://v16.tiktokcdn.com/v_${idx}.mp4`,
              duration: 15,
              play_count: 1000 + idx,
              digg_count: 200 + idx
            }))
          }
        }
      };
    }],
    ['tikwm.com/api/user/info', {
      body: {
        code: 0,
        data: {
          user: { id: '77', uniqueId: 'fillavar', nickname: 'Fillavar', signature: 'Motion edits', avatarLarger: 'https://p16.tiktokcdn.com/av.jpg', verified: true },
          stats: { followerCount: 42000, followingCount: 15, heartCount: 350000, videoCount: 11 }
        }
      }
    }]
  ]);

  const p1 = await fetchProfilePage('https://www.tiktok.com/@fillavar', { page: 1, pageSize: 8 }, { transport });
  assert.equal(p1.ok, true);
  assert.equal(p1.contentType, 'profile_feed');
  assert.equal(p1.handle, '@fillavar');
  assert.equal(p1.items.length, 8);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.nextCursor, '800');
  assert.equal(p1.stats.followers, 42000);
  assert.ok(postsCalls[0].includes('count=8'));

  const p2 = await fetchProfilePage('https://www.tiktok.com/@fillavar', { page: 2, pageSize: 8, cursor: p1.nextCursor }, { transport });
  assert.equal(p2.items.length, 3);
  assert.equal(p2.hasMore, false);
  assert.equal(p2.items[0].id, 'p2_0');

  // Strategy B: SIGI_STATE HTML fallback for @whq889q with cookieHeader
  let seenCookie = '';
  const sigiHtml = `<script id="SIGI_STATE">${JSON.stringify({
    UserModule: {
      users: { whq889q: { id: '99', uniqueId: 'whq889q', nickname: 'WHQ', signature: 'Daily clips', avatarLarger: 'https://p16.tiktokcdn.com/whq.jpg' } },
      stats: { whq889q: { followerCount: 910, followingCount: 4, heartCount: 5400, videoCount: 2 } }
    },
    ItemModule: {
      '711': { id: '711', desc: 'Clip A', video: { duration: 12, cover: 'https://p16.tiktokcdn.com/711.jpg', playAddr: 'https://v16.tiktokcdn.com/711.mp4' }, stats: { diggCount: 50 } }
    }
  })}</script>`;
  const whq = await extract('https://www.tiktok.com/@whq889q', {
    cookieHeader: 'sessionid=tt_abc',
    transport: mockTransport([
      ['tiktok.com/@whq889q', (_u, req) => { seenCookie = req.headers?.Cookie || ''; return { body: sigiHtml }; }]
    ])
  });
  assert.equal(whq.ok, true);
  assert.equal(whq.contentType, 'profile_feed');
  assert.equal(whq.handle, '@whq889q');
  assert.equal(whq.items.length, 1);
  assert.equal(seenCookie, 'sessionid=tt_abc');

  // Strategy C: Structured error with needsCookies + engineFallback when all fail
  const blocked = await fetchProfilePage('https://www.tiktok.com/@whq889q', { page: 1, pageSize: 8 }, {
    transport: mockTransport([])
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.needsCookies, true);
  assert.equal(blocked.engineFallback, 'yt-dlp');
});

test('Multi-domain Tier-A and Tier-B profile feeds (YouTube, Reddit, Bluesky, Telegram, Mastodon, Kemono, Bilibili, Instagram)', async () => {
  // YouTube RSS fallback (10 items -> 8 on page 1, 2 on page 2)
  const entries = Array.from({ length: 10 }, (_, i) =>
    `<entry><yt:videoId>vid_${i}</yt:videoId><title>Video ${i}</title><media:thumbnail url="https://i.ytimg.com/vi/vid_${i}/hqdefault.jpg"/><media:statistics views="${100 + i}"/></entry>`
  ).join('');
  const ytRss = `<feed><yt:channelId>UC123456</yt:channelId><author><name>Chan A</name></author>${entries}</feed>`;
  const ytFeed = await fetchProfilePage('https://www.youtube.com/channel/UC123456', { page: 1, pageSize: 8 }, {
    transport: mockTransport([['feeds/videos.xml', { body: ytRss }]])
  });
  assert.equal(ytFeed.ok, true);
  assert.equal(ytFeed.contentType, 'profile_feed');
  assert.equal(ytFeed.items.length, 8);
  assert.equal(ytFeed.hasMore, true);
  assert.equal(ytFeed.nextCursor, '8');

  // Reddit subreddit feed
  const redFeed = await fetchProfilePage('https://www.reddit.com/r/wallpapers', { page: 1, pageSize: 8 }, {
    transport: mockTransport([['reddit.com/r/wallpapers.json', {
      body: {
        data: {
          after: 't3_next99',
          children: [
            { data: { id: 'p1', title: 'Skyline 4K', permalink: '/r/wallpapers/comments/p1/skyline/', url_overridden_by_dest: 'https://i.redd.it/sky.jpg', score: 340, num_comments: 12 } }
          ]
        }
      }
    }]])
  });
  assert.equal(redFeed.ok, true);
  assert.equal(redFeed.nextCursor, 't3_next99');
  assert.equal(redFeed.items[0].downloadUrl, 'https://i.redd.it/sky.jpg');

  // Bluesky profile feed
  const bskyFeed = await fetchProfilePage('https://bsky.app/profile/artist.bsky.social', { page: 1, pageSize: 8 }, {
    transport: mockTransport([
      ['getAuthorFeed', {
        body: {
          cursor: '2026-12-01T00:00:00Z',
          feed: [{ post: { uri: 'at://did:plc:1/app.bsky.feed.post/3abc', author: { handle: 'artist.bsky.social', displayName: 'Artist' }, record: { text: 'New art' }, embed: { images: [{ fullsize: 'https://cdn.bsky.app/full.jpg', thumb: 'https://cdn.bsky.app/thumb.jpg' }] }, likeCount: 88 } }]
        }
      }],
      ['getProfile', { body: { handle: 'artist.bsky.social', displayName: 'Artist', followersCount: 510 } }]
    ])
  });
  assert.equal(bskyFeed.ok, true);
  assert.equal(bskyFeed.nextCursor, '2026-12-01T00:00:00Z');
  assert.equal(bskyFeed.items[0].downloadUrl, 'https://cdn.bsky.app/full.jpg');

  // Telegram channel feed
  const tgMsgs = Array.from({ length: 10 }, (_, i) => `
    <div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="chan/${100 + i}">
      <div class="tgme_widget_message_text">Post ${100 + i}</div>
      <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn.t.me/${i}.jpg')"></a>
    </div></div>
  `).join('');
  const tgHtml = `<div class="tgme_channel_info_header_title"><span>Chan</span></div>${tgMsgs}`;
  const tgFeed = await fetchProfilePage('https://t.me/s/chan', { page: 1, pageSize: 8 }, {
    transport: mockTransport([['t.me/s/chan', { body: tgHtml }]])
  });
  assert.equal(tgFeed.ok, true);
  assert.equal(tgFeed.items.length, 8);
  assert.equal(tgFeed.hasMore, true);
  assert.ok(tgFeed.nextCursor);

  // Tier-B gated profile fallback (Instagram)
  const igGated = await fetchProfilePage('https://www.instagram.com/privcreator/', { page: 1, pageSize: 8 }, {
    transport: mockTransport([])
  });
  assert.equal(igGated.ok, true);
  assert.equal(igGated.contentType, 'profile_feed');
  assert.equal(igGated.needsCookies, true);
  assert.equal(igGated.engineFallback, 'gallery-dl');
});

test('YouTube Adaptive HD+Audio pairing (needsMux: true) and standalone Audio Only', async () => {
  const playerResp = {
    videoDetails: { title: '4K Demo', author: 'TestChan', lengthSeconds: '125', viewCount: '50000' },
    streamingData: {
      formats: [
        { itag: 18, url: 'https://cdn.example/360.mp4', mimeType: 'video/mp4; codecs="avc1"', qualityLabel: '360p', bitrate: 500000, audioQuality: 'AUDIO_QUALITY_LOW' }
      ],
      adaptiveFormats: [
        { itag: 137, url: 'https://cdn.example/1080.mp4', mimeType: 'video/mp4; codecs="avc1.640028"', qualityLabel: '1080p', height: 1080, bitrate: 3200000 },
        { itag: 271, url: 'https://cdn.example/1440.webm', mimeType: 'video/webm; codecs="vp9"', qualityLabel: '1440p', height: 1440, bitrate: 6000000 },
        { itag: 140, url: 'https://cdn.example/audio.m4a', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 },
        { itag: 251, url: 'https://cdn.example/audio.opus', mimeType: 'audio/webm; codecs="opus"', bitrate: 160000 }
      ]
    }
  };
  const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify(playerResp)};</script>`;
  const res = await extract('https://www.youtube.com/watch?v=dQw4w9WgXcQ', {
    transport: mockTransport([
      ['youtube.com/watch', { body: html }],
      ['youtube.com/oembed', { body: { title: '4K Demo', author_name: 'TestChan' } }]
    ])
  });

  assert.equal(res.ok, true);
  const hd1080 = res.formats.find((f) => f.quality === '1080p');
  assert.ok(hd1080);
  assert.equal(hd1080.needsMux, true);
  assert.equal(hd1080.audioUrl, 'https://cdn.example/audio.m4a');
  assert.equal(hd1080.audioMime, 'audio/mp4');

  const qhd1440 = res.formats.find((f) => f.quality === '1440p');
  assert.ok(qhd1440);
  assert.equal(qhd1440.needsMux, true);
  assert.equal(qhd1440.audioUrl, 'https://cdn.example/audio.opus');
  assert.equal(qhd1440.audioMime, 'audio/webm');

  const audioOnly = res.formats.filter((f) => f.type === 'audio');
  assert.equal(audioOnly.length, 2);
  assert.equal(audioOnly[0].hasVideo, false);
  assert.equal(audioOnly[0].hasAudio, true);
});

test('Adult gate, standard age cookies, cookiesByDomain, and expanded flashvars/initials/kt_player parsing', async () => {
  const gated = await extract('https://xhamster.com/videos/demo-123', { allowAdult: false });
  assert.equal(gated.ok, false);
  assert.equal(gated.code, 'ADULT_GATE_REQUIRED');

  let capturedCookie = '';
  const xhHtml = `
    <title>Demo Clip</title>
    <script>
      window.initials = {
        xplayerSettings: {
          sources: {
            hls: { h264: { url: "https:\\/\\/cdn.xhamster.com\\/hls\\/master.m3u8" } },
            standard: { mp4: [{ url: "https://cdn.xhamster.com/720p.mp4" }] }
          }
        }
      };
    </script>
  `;
  const unlocked = await extract('https://xhamster.com/videos/demo-123', {
    allowAdult: true,
    cookiesByDomain: { 'xhamster.com': 'user_sess=xyz' },
    transport: mockTransport([
      ['xhamster.com/videos', (_u, req) => { capturedCookie = req.headers?.Cookie || ''; return { body: xhHtml }; }]
    ])
  });
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.isAdult, true);
  assert.ok(capturedCookie.includes('age_verified=1'));
  assert.ok(capturedCookie.includes('user_sess=xyz'));
  assert.ok(unlocked.formats.some((f) => f.url === 'https://cdn.xhamster.com/hls/master.m3u8'));
  assert.ok(unlocked.formats.some((f) => f.url === 'https://cdn.xhamster.com/720p.mp4'));
});

test('Origin Lens: graceful fallback with MD5, Gelbooru/Konachan, trace.moe binary POST, and visualEngines when upload hosts fail', async () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const res = await inspectMediaOrigin({
    bytes: pngBytes,
    filename: 'sample.png',
    nativeUpload: async ({ endpoint }) => {
      if (endpoint.includes('trace.moe')) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({ result: [{ anilist: { id: 10, title: { romaji: 'Bocchi' } }, episode: 1, from: 42, similarity: 0.94, image: 'https://media.trace.moe/1.jpg' }] })
        };
      }
      // All ephemeral image hosts fail
      return { ok: false, status: 503, body: '' };
    },
    transport: mockTransport([
      ['gelbooru.com/index.php?page=dapi', { body: [{ id: 555, width: 1920, height: 1080, preview_url: 'https://img.gelbooru.com/p.jpg' }] }]
    ])
  });

  assert.equal(res.ok, true);
  assert.equal(res.uploadUrl, '');
  assert.ok(res.uploadError.includes('All ephemeral image hosts failed'));
  assert.ok(res.directMatches.some((m) => m.engine === 'Gelbooru MD5'));
  assert.ok(res.directMatches.some((m) => m.engine === 'trace.moe'));
  assert.equal(res.visualEngines.length, 7);
  assert.equal(res.visualEngines[0].requiresUpload, true);

  // Also check new catbox.moe / 0x0.st / uguu.se upload parsing
  const zeroRes = await uploadEphemeralImage(pngBytes, 'frame.png', 'image/png', {
    nativeUpload: async ({ endpoint }) => {
      if (endpoint.includes('0x0.st')) return { ok: true, status: 200, body: 'https://0x0.st/XyZ.png\n' };
      return { ok: false, status: 503, body: '' };
    }
  });
  assert.equal(zeroRes.ok, true);
  assert.equal(zeroRes.host, '0x0.st');
  assert.equal(zeroRes.url, 'https://0x0.st/XyZ.png');

  const md5Res = await lookupBooruMd5('900150983cd24fb0d6963f7d28e17f72', {
    transport: mockTransport([
      ['konachan.com/post.json', { body: [{ id: 321, width: 1200, height: 800, preview_url: 'https://konachan.com/p.jpg' }] }]
    ])
  });
  assert.equal(md5Res[0].engine, 'Konachan MD5');

  const traceBin = await searchTraceMoe({
    bytes: pngBytes,
    filename: 'raw.jpg',
    transport: mockTransport([
      ['api.trace.moe/search', (_u, req) => {
        if (req.multipart) return { status: 500, body: '' };
        return { status: 200, body: { result: [{ anilist: { id: 7, title: { romaji: 'Lain' } }, episode: 2, from: 15, similarity: 0.91 }] } };
      }]
    ])
  });
  assert.equal(traceBin.length, 1);
  assert.equal(traceBin[0].title, 'Lain');
});

test('Waguri health 30s TTL cache and Tier-3 nativeEngine yt-dlp JSON normalization', async () => {
  let healthCalls = 0;
  const client = new CloakWaguriClient({
    healthTtlMs: 30000,
    transport: mockTransport([
      ['127.0.0.1:8877/health', () => { healthCalls++; return { status: 0, ok: false, body: '' }; }]
    ])
  });
  const h1 = await client.health();
  const h2 = await client.health();
  assert.equal(h1.ok, false);
  assert.equal(h2.ok, false);
  assert.equal(healthCalls, 1);

  // Tier-3 nativeEngine fallback in extract()
  const ytdlpJson = {
    id: 'abc123',
    extractor_key: 'Generic',
    title: 'Native Engine Clip',
    uploader: 'Creator',
    duration: 45,
    thumbnail: 'https://cdn.example/thumb.jpg',
    webpage_url: 'https://gated.example.org/watch/1',
    formats: [
      { format_id: '137', url: 'https://cdn.example/1080.mp4', ext: 'mp4', height: 1080, vcodec: 'avc1', acodec: 'none', tbr: 2500 },
      { format_id: '140', url: 'https://cdn.example/audio.m4a', ext: 'm4a', vcodec: 'none', acodec: 'mp4a', abr: 128 }
    ]
  };
  const res = await extract('https://gated.example.org/watch/1', {
    waguriEnabled: false,
    transport: mockTransport([]),
    nativeEngine: {
      extractWithYtDlp: async () => ({ ok: true, data: ytdlpJson })
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.engine, 'yt-dlp_native');
  assert.equal(res.formats[0].needsMux, true);
  assert.equal(res.formats[0].audioUrl, 'https://cdn.example/audio.m4a');

  const normPlaylist = normalizeYtDlpResult({
    _type: 'playlist',
    title: 'Creator Feed',
    uploader: 'Creator',
    entries: Array.from({ length: 10 }, (_, i) => ({ id: `e${i}`, title: `Item ${i}`, webpage_url: `https://example.com/${i}`, duration: 20 }))
  }, 'https://example.com/user', { asProfileFeed: true, page: 1, pageSize: 8 });
  assert.equal(normPlaylist.contentType, 'profile_feed');
  assert.equal(normPlaylist.items.length, 8);
  assert.equal(normPlaylist.hasMore, true);
});
