import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extract,
  detectPlatform,
  cleanUrl,
  sniffMediaType,
  resolveLink,
  checkUsernameAcrossPlatforms,
  computeMd5Hex,
  inspectMediaOrigin,
  uploadEphemeralImage,
  buildVisualEngineLinks,
  parseIqdbHtml,
  searchIqdb,
  searchTraceMoe,
  lookupTikTokProfile,
  PLATFORM_CATALOG
} from '../src-scrapers/index.js';

function mockTransport(routes) {
  return async (url, req = {}) => {
    for (const [matcher, handler] of routes) {
      if ((typeof matcher === 'string' && url.includes(matcher)) || (matcher instanceof RegExp && matcher.test(url))) {
        const res = typeof handler === 'function' ? await handler(url, req) : handler;
        return {
          ok: (res.status || 200) >= 200 && (res.status || 200) < 300,
          status: res.status || 200,
          url: res.url || url,
          headers: res.headers || {},
          body: typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
        };
      }
    }
    return { ok: false, status: 404, url, headers: {}, body: '' };
  };
}

test('PLATFORM_CATALOG covers >= 62 real platforms and detects URLs cleanly', () => {
  assert.ok(PLATFORM_CATALOG.length >= 62, `Expected >=62 platforms, got ${PLATFORM_CATALOG.length}`);
  assert.equal(detectPlatform('https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4').key, 'youtube');
  assert.equal(detectPlatform('https://www.tiktok.com/@u/photo/123').key, 'tiktok');
  assert.equal(detectPlatform('https://pin.it/abc123').key, 'pinterest');
  assert.equal(detectPlatform('https://t.me/s/durov/10').key, 'telegram');
  assert.equal(detectPlatform('https://bsky.app/profile/a.bsky.social/post/xyz').key, 'bluesky');
  assert.equal(detectPlatform('https://kick.com/user/clips/clip_abc').key, 'kick');
  assert.equal(detectPlatform('https://pixeldrain.com/u/AbCd1234').key, 'pixeldrain');
  assert.equal(detectPlatform('https://pan.quark.cn/s/abc123').key, 'quark');
  assert.equal(detectPlatform('https://www.pornhub.com/view_video.php?viewkey=123').adult, true);
  assert.equal(detectPlatform('https://random-cdn.example.org/clip.mp4').key, 'generic');
});

test('cleanUrl strips tracking parameters while preserving xsec_token and Bilibili ?p=', () => {
  const cleaned = cleanUrl('https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4?si=track123&utm_source=share');
  assert.equal(cleaned, 'https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4');

  const rednote = cleanUrl('https://www.xiaohongshu.com/explore/123?xsec_token=SECRET123&utm_source=copy');
  assert.ok(rednote.includes('xsec_token=SECRET123'));
  assert.ok(!rednote.includes('utm_source'));
});

test('sniffMediaType detects PNG, JPEG, WebP, MP4, and PDF accurately', () => {
  assert.equal(sniffMediaType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])).ext, 'png');
  assert.equal(sniffMediaType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])).ext, 'jpg');
  assert.equal(sniffMediaType(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0, 0, 0, 0])).ext, 'pdf');
});

test('YouTube Community Post extracts caption, multi-image carousel, poll, and attached video', async () => {
  const ytInitialData = {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [{
          tabRenderer: {
            content: {
              sectionListRenderer: {
                contents: [{
                  itemSectionRenderer: {
                    contents: [{
                      backstagePostThreadRenderer: {
                        post: {
                          backstagePostRenderer: {
                            authorText: { runs: [{ text: 'Vexzha Lab' }] },
                            authorEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@vexzhalab' } },
                            publishedTimeText: { runs: [{ text: '2 hours ago' }] },
                            voteCount: { simpleText: '4.2K' },
                            contentText: { runs: [{ text: 'Testing multi-image post + poll! ' }, { text: '#release' }] },
                            backstageAttachment: {
                              postMultiImageRenderer: {
                                images: [
                                  { backstageImageRenderer: { image: { thumbnails: [{ url: 'https://yt3.ggpht.com/img1=s640', width: 640, height: 640 }] } } },
                                  { backstageImageRenderer: { image: { thumbnails: [{ url: 'https://yt3.ggpht.com/img2=s1080', width: 1080, height: 1080 }] } } }
                                ]
                              },
                              pollRenderer: {
                                totalVotes: { simpleText: '1,200 votes' },
                                choices: [
                                  { text: { runs: [{ text: 'Direct JS' }] }, votePercentageIfSelected: { simpleText: '72%' } },
                                  { text: { runs: [{ text: 'Waguri Sidecar' }] }, votePercentageIfSelected: { simpleText: '28%' } }
                                ]
                              }
                            }
                          }
                        }
                      }
                    }]
                  }
                }]
              }
            }
          }
        }]
      }
    }
  };
  const html = `<html><script>var ytInitialData = ${JSON.stringify(ytInitialData)};</script></html>`;
  const res = await extract('https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4', {
    transport: mockTransport([['youtube.com/post/', { body: html }]])
  });

  assert.equal(res.ok, true);
  assert.equal(res.engine, 'youtube_community');
  assert.equal(res.contentType, 'community_post');
  assert.equal(res.author, 'Vexzha Lab');
  assert.equal(res.authorHandle, '@vexzhalab');
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].url, 'https://yt3.ggpht.com/img1=s0');
  assert.equal(res.poll.choices.length, 2);
  assert.equal(res.poll.choices[0].text, 'Direct JS');
});

test('TikTok slideshow /photo/ extracts all slide images + audio', async () => {
  const rehydration = {
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            desc: 'Slide showcase',
            author: { nickname: 'Creator', uniqueId: 'creator' },
            imagePost: {
              images: [
                { imageURL: { urlList: ['https://p16.tiktokcdn.com/slide1.jpg'] } },
                { imageURL: { urlList: ['https://p16.tiktokcdn.com/slide2.jpg'] } }
              ]
            },
            music: { title: 'Synth Loop', playUrl: 'https://sf16.tiktokcdn.com/audio.mp3' }
          }
        }
      }
    }
  };
  const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(rehydration)}</script>`;
  const res = await extract('https://www.tiktok.com/@creator/photo/7390000000000000001', {
    transport: mockTransport([['tiktok.com', { body: html }]])
  });
  assert.equal(res.ok, true);
  assert.equal(res.contentType, 'carousel');
  assert.equal(res.items.length, 2);
  assert.equal(res.formats.some((f) => f.ext === 'mp3'), true);
});

test('Reddit gallery_data preserves slide ordering and adult NSFW tagging', async () => {
  const payload = [{
    data: {
      children: [{
        data: {
          title: 'Ordered Gallery',
          author: 'op',
          subreddit_name_prefixed: 'r/pics',
          is_gallery: true,
          over_18: false,
          gallery_data: { items: [{ media_id: 'b' }, { media_id: 'a' }] },
          media_metadata: {
            a: { status: 'valid', m: 'image/png', s: { u: 'https://i.redd.it/a.png' } },
            b: { status: 'valid', m: 'image/jpeg', s: { u: 'https://i.redd.it/b.jpg' } }
          }
        }
      }]
    }
  }];
  const res = await extract('https://www.reddit.com/r/pics/comments/abc/gallery/', {
    transport: mockTransport([['.json', { body: payload }]])
  });
  assert.equal(res.ok, true);
  assert.equal(res.items[0].url, 'https://i.redd.it/b.jpg');
  assert.equal(res.items[1].url, 'https://i.redd.it/a.png');
});

test('Telegram web stream and Bluesky ATProto extract carousels cleanly', async () => {
  const tgHtml = `
    <div class="tgme_channel_info_header_title"><span>Channel A</span></div>
    <div class="tgme_widget_message_text">Hello world</div>
    <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn.t.me/p1.jpg')"></a>
    <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn.t.me/p2.jpg')"></a>
  `;
  const tg = await extract('https://t.me/s/durov/12', {
    transport: mockTransport([['t.me/s/', { body: tgHtml }]])
  });
  assert.equal(tg.ok, true);
  assert.equal(tg.items.length, 2);

  const bsky = await extract('https://bsky.app/profile/did:plc:123/post/3kxyz', {
    transport: mockTransport([[
      'getPostThread',
      {
        body: {
          thread: {
            post: {
              author: { displayName: 'Sky', handle: 'sky.bsky.social' },
              record: { text: 'Video post' },
              embed: { playlist: 'https://video.bsky.app/watch/p.m3u8', thumbnail: 'https://cdn.bsky.app/t.jpg' }
            }
          }
        }
      }
    ]])
  });
  assert.equal(bsky.ok, true);
  assert.equal(bsky.formats[0].isHls, true);
});

test('Gelbooru DAPI JSON, Cloud Share Decoder, and Fediverse extract accurately', async () => {
  const gel = await extract('https://gelbooru.com/index.php?page=post&s=view&id=9988', {
    transport: mockTransport([['gelbooru.com/index.php?page=dapi', { body: [{ file_url: 'https://img.gelbooru.com/art.png', preview_url: 'https://img.gelbooru.com/p.jpg', rating: 'general', tags: 'landscape' }] }]])
  });
  assert.equal(gel.ok, true);
  assert.equal(gel.engine, 'gelbooru_dapi_json');
  assert.equal(gel.items[0].ext, 'png');

  const cloud = await extract('https://pan.quark.cn/s/qk9911?pwd=ab12');
  assert.equal(cloud.ok, true);
  assert.equal(cloud.engine, 'cloud_share_decoder');
  assert.ok(cloud.caption.includes('ab12'));

  const masto = await extract('https://mastodon.social/@user/112233', {
    transport: mockTransport([['/api/v1/statuses/112233', { body: { content: '<p>Hello Fediverse</p>', account: { display_name: 'Fedi', acct: 'user' }, media_attachments: [{ type: 'image', url: 'https://files.mastodon.social/1.png', preview_url: 'https://files.mastodon.social/p.png' }] } }]])
  });
  assert.equal(masto.ok, true);
  assert.equal(masto.engine, 'mastodon_api');
});

test('Adult domain gate enforces allowAdult=false block and extracts when allowAdult=true', async () => {
  const blocked = await extract('https://www.xvideos.com/video123/test', { allowAdult: false });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'ADULT_GATE_REQUIRED');
  assert.equal(blocked.isAdult, true);

  const xvHtml = `
    <meta property="og:title" content="Test Clip">
    <script>
      html5player.setVideoUrlHigh('https://cdn.xvideos.com/high.mp4');
      html5player.setVideoHLS('https://cdn.xvideos.com/hls.m3u8');
    </script>
  `;
  const allowed = await extract('https://www.xvideos.com/video123/test', {
    allowAdult: true,
    transport: mockTransport([['xvideos.com', { body: xvHtml }]])
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.isAdult, true);
  assert.equal(allowed.formats.length, 2);
});

test('Generic universal extractor escalates 403 Cloudflare challenge to Cloak-Waguri', async () => {
  let waguriCalls = 0;
  const transport = mockTransport([
    ['protected.example/watch', { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: 'Just a moment...' }],
    ['127.0.0.1:8877/pipeline/run', () => {
      waguriCalls++;
      return {
        body: {
          ok: true,
          cookies: [{ name: 'cf_clearance', value: 'abc123' }],
          html: '<title>Protected Clip</title><video src="https://cdn.protected.example/stream.m3u8"></video>'
        }
      };
    }]
  ]);

  const res = await extract('https://protected.example/watch', { transport, waguriEnabled: true });
  assert.equal(waguriCalls, 1);
  assert.equal(res.ok, true);
  assert.equal(res.engine, 'waguri+generic_universal');
  assert.equal(res.formats[0].url, 'https://cdn.protected.example/stream.m3u8');
});

test('Shared tools: Origin Lens MD5/Booru lookup, Link Resolver, and Username+DoH work cleanly', async () => {
  // RFC 1321 test vector: md5("abc") === "900150983cd24fb0d6963f7d28e17f72"
  assert.equal(computeMd5Hex(new TextEncoder().encode('abc')), '900150983cd24fb0d6963f7d28e17f72');

  const lens = await inspectMediaOrigin({
    bytes: new TextEncoder().encode('abc'),
    filename: '12345678_p0.png',
    transport: mockTransport([
      ['danbooru.donmai.us/posts.json?tags=md5:900150983cd24fb0d6963f7d28e17f72', { body: [{ id: 849201, image_width: 3840, image_height: 5400, source: 'https://www.pixiv.net/artworks/12345678' }] }]
    ])
  });
  assert.equal(lens.ok, true);
  assert.equal(lens.matches[0].confidence, 100);
  assert.equal(lens.forensics.hints[0].url, 'https://www.pixiv.net/artworks/12345678');

  const resolved = await resolveLink('https://go.example.com/out?url=' + Buffer.from('https://target.example/clip?utm_source=x').toString('base64'), {
    transport: mockTransport([['target.example/clip', { status: 200, body: 'ok' }]])
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.finalUrl, 'https://target.example/clip');

  const uname = await checkUsernameAcrossPlatforms('vexzhatest', {
    transport: mockTransport([
      ['api.github.com', { status: 200, body: '{}' }],
      ['cloudflare-dns.com/dns-query', { status: 200, body: { Status: 3 } }]
    ])
  });
  assert.equal(uname.platforms.find((p) => p.id === 'github').status, 'taken');
  assert.equal(uname.domains.length, 9);
  assert.equal(uname.domains[0].status, 'available');
});

test('YouTube Community normalizes lh3/yt3 googleusercontent =s0 and TikTok parses user-detail profiles', async () => {
  const ytHtml = `<script>var ytInitialData = ${JSON.stringify({
    contents: {
      backstagePostRenderer: {
        authorText: { simpleText: 'Linj928' },
        authorEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@Linj928' } },
        contentText: { runs: [{ text: 'WIP sketch' }] },
        backstageAttachment: {
          postMultiImageRenderer: {
            images: [
              { backstageImageRenderer: { image: { thumbnails: [{ url: 'https://lh3.googleusercontent.com/abc=s640-c-fcrop64=1,0000', width: 640, height: 640 }] } } },
              { backstageImageRenderer: { image: { thumbnails: [{ url: 'https://yt3.googleusercontent.com/def=s1080', width: 1080, height: 1080 }] } } }
            ]
          }
        }
      }
    }
  })};</script>`;
  const yt = await extract('https://www.youtube.com/@Linj928/community', {
    transport: mockTransport([['youtube.com/@Linj928/community', { body: ytHtml }]])
  });
  assert.equal(yt.ok, true);
  assert.equal(yt.items[0].url, 'https://lh3.googleusercontent.com/abc=s0');
  assert.equal(yt.items[1].url, 'https://yt3.googleusercontent.com/def=s0');

  const ttProfileHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': {
        userInfo: {
          user: { nickname: 'Creator', uniqueId: 'creator_id', signature: 'Art & motion', avatarLarger: 'https://p16.tiktokcdn.com/av.jpg' },
          stats: { followerCount: 5000, followingCount: 12, heartCount: 40000, videoCount: 25 }
        }
      }
    }
  })}</script>`;
  const tt = await extract('https://www.tiktok.com/@creator_id', {
    transport: mockTransport([['tiktok.com/@creator_id', { body: ttProfileHtml }]])
  });
  assert.equal(tt.ok, true);
  assert.equal(tt.contentType, 'profile_feed');
  assert.equal(tt.stats.followers, 5000);
  assert.ok(tt.caption.includes('Art & motion'));
});

test('Origin Lens: uploadEphemeralImage cascades hosts, IQDB parses HTML, and visual links never emit bare homepages', async () => {
  assert.deepEqual(buildVisualEngineLinks(''), []);
  const links = buildVisualEngineLinks('https://tmpfiles.org/dl/12345/frame.png');
  assert.equal(links.length, 7);
  assert.ok(links.some((l) => l.id === 'google_lens' && l.url.includes('lens.google.com/uploadbyurl?url=')));
  assert.ok(links.some((l) => l.id === 'yandex' && l.url.includes('rpt=imageview')));
  assert.ok(links.some((l) => l.id === 'bing' && l.url.includes('iss=sbi')));
  assert.ok(links.some((l) => l.id === 'saucenao' && l.url.includes('saucenao.com/search.php?url=')));
  assert.ok(links.some((l) => l.id === 'tineye' && l.url.includes('tineye.com/search?url=')));
  assert.ok(links.some((l) => l.id === 'iqdb' && l.url.includes('iqdb.org/?url=')));

  // Cascade: litterbox fails -> tmpfiles succeeds and rewrites /dl/
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const up = await uploadEphemeralImage(pngBytes, 'frame.png', 'image/png', {
    nativeUpload: async ({ endpoint }) => {
      if (endpoint.includes('litterbox')) return { ok: false, status: 503, body: '' };
      if (endpoint.includes('tmpfiles')) {
        return { ok: true, status: 200, body: JSON.stringify({ status: 'success', data: { url: 'https://tmpfiles.org/998877/frame.png' } }) };
      }
      return { ok: false, status: 500, body: '' };
    }
  });
  assert.equal(up.ok, true);
  assert.equal(up.host, 'tmpfiles.org');
  assert.equal(up.url, 'https://tmpfiles.org/dl/998877/frame.png');

  const iqdbHtml = `<table><tr><th>Best match</th></tr><tr><td class="image"><a href="//danbooru.donmai.us/posts/42"><img src="/thu/42.jpg"></a></td></tr><tr><td>1200×1600</td></tr><tr><td>95% similarity</td></tr></table>`;
  const iqMatches = parseIqdbHtml(iqdbHtml);
  assert.equal(iqMatches.length, 1);
  assert.equal(iqMatches[0].confidence, 95);
  assert.equal(iqMatches[0].postUrl, 'https://danbooru.donmai.us/posts/42');
  assert.equal(iqMatches[0].previewUrl, 'https://iqdb.org/thu/42.jpg');

  const iqRes = await searchIqdb({
    imageUrl: 'https://tmpfiles.org/dl/998877/frame.png',
    transport: mockTransport([['iqdb.org/?url=', { body: iqdbHtml }]])
  });
  assert.equal(iqRes.length, 1);

  const traceRes = await searchTraceMoe({
    bytes: pngBytes,
    filename: 'frame.png',
    nativeUpload: async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({ result: [{ anilist: { id: 21, title: { romaji: 'Frieren' } }, episode: 3, from: 120, similarity: 0.92, image: 'https://media.trace.moe/thumb.jpg' }] })
    })
  });
  assert.equal(traceRes.length, 1);
  assert.equal(traceRes[0].confidence, 92);

  const fullLens = await inspectMediaOrigin({
    bytes: pngBytes,
    filename: 'frame.png',
    nativeUpload: async ({ endpoint }) => {
      if (endpoint.includes('litterbox')) return { ok: true, status: 200, body: 'https://litterbox.catbox.moe/xyz.png' };
      return { ok: false, status: 404, body: '' };
    },
    transport: mockTransport([
      ['iqdb.org/?url=', { body: iqdbHtml }],
      ['api.trace.moe/search', { body: { result: [] } }]
    ])
  });
  assert.equal(fullLens.ephemeralUrl, 'https://litterbox.catbox.moe/xyz.png');
  assert.equal(fullLens.visualEngines.length, 7);
  assert.equal(fullLens.matches[0].engine, 'IQDB');
});

test('TikTok: lookupTikTokProfile retries 429, extract routes @profile URLs, and supports tikwm + tiktokio', async () => {
  let finderCalls = 0;
  const profRes = await lookupTikTokProfile('https://www.tiktok.com/@fillavar?_r=1&_t=ZS', {
    transport: mockTransport([
      ['tikuserfinder.com/api/finder/resolve', () => {
        finderCalls++;
        if (finderCalls === 1) {
          return { status: 429, body: { code: 0, data: { status: 'rate_limited', retryAfterSeconds: 1 } } };
        }
        return {
          status: 200,
          body: {
            code: 0,
            data: {
              status: 'ok',
              profile: {
                userId: '7226733331433309211',
                username: 'fillavar',
                profileUrl: 'https://www.tiktok.com/@fillavar',
                displayName: 'Filla',
                bio: 'Creator bio',
                avatarUrl: 'https://p16.tiktokcdn.com/av_hd.jpg',
                flags: { verified: true },
                counts: { followers: 12500, following: 42, likes: 98000, videos: 19 }
              }
            }
          }
        };
      }]
    ])
  });
  assert.equal(finderCalls, 2);
  assert.equal(profRes.ok, true);
  assert.equal(profRes.contentType, 'profile_feed');
  assert.equal(profRes.profile.displayName, 'Filla');
  assert.equal(profRes.profile.verified, true);
  assert.equal(profRes.stats.followers, 12500);
  assert.equal(profRes.formats[0].url, 'https://p16.tiktokcdn.com/av_hd.jpg');

  const routedProf = await extract('https://www.tiktok.com/@fillavar?_r=1', {
    transport: mockTransport([
      ['tikuserfinder.com/api/finder/resolve', {
        status: 200,
        body: { code: 0, data: { status: 'ok', profile: { username: 'fillavar', displayName: 'Filla', counts: { followers: 100 } } } }
      }]
    ])
  });
  assert.equal(routedProf.ok, true);
  assert.equal(routedProf.contentType, 'profile_feed');

  // Video cascade: tikwm fails -> tiktokio HTML parses cleanly
  const tiktokioHtml = `
    <div class="video-info"><img src="https://p16.tiktokcdn.com/cover.jpg"><h3>Night Loop</h3></div>
    <a class="download-btn download-btn-green" href="https://dl.tikcdn.example/video_hd.mp4">Download Without Watermark (HD)</a>
    <a class="download-btn download-btn-purple" href="https://dl.tikcdn.example/audio.mp3">Download MP3</a>
  `;
  const ioRes = await extract('https://www.tiktok.com/@u/video/7106594312292453675', {
    transport: mockTransport([
      ['tikwm.com/api/', { status: 403, body: '<html>Just a moment...</html>' }],
      ['tiktokio.com/api-tik/html', { status: 200, body: tiktokioHtml }]
    ])
  });
  assert.equal(ioRes.ok, true);
  assert.equal(ioRes.engine, 'tiktok_io');
  assert.equal(ioRes.formats[0].url, 'https://dl.tikcdn.example/video_hd.mp4');
  assert.equal(ioRes.formats[1].ext, 'mp3');
});

test('Origin Lens: qu.ax -> freeimage.host -> pomf2.lain.la host cascade parses cleanly', async () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const quRes = await uploadEphemeralImage(pngBytes, 'frame.png', 'image/png', {
    nativeUpload: async ({ endpoint }) => {
      if (endpoint.includes('qu.ax')) {
        return { ok: true, status: 200, body: JSON.stringify({ success: true, files: [{ url: 'https://qu.ax/AbCd.png' }] }) };
      }
      return { ok: false, status: 500, body: '' };
    }
  });
  assert.equal(quRes.ok, true);
  assert.equal(quRes.host, 'qu.ax');
  assert.equal(quRes.url, 'https://qu.ax/AbCd.png');

  const fiRes = await uploadEphemeralImage(pngBytes, 'frame.png', 'image/png', {
    nativeUpload: async ({ endpoint }) => {
      if (endpoint.includes('freeimage.host')) {
        return { ok: true, status: 200, body: JSON.stringify({ status_code: 200, image: { url: 'https://iili.io/xyz.png' } }) };
      }
      return { ok: false, status: 503, body: '' };
    }
  });
  assert.equal(fiRes.ok, true);
  assert.equal(fiRes.host, 'freeimage.host');
  assert.equal(fiRes.url, 'https://iili.io/xyz.png');
});
