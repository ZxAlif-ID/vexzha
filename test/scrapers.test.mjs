import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, detectPlatform, cleanUrl, PLATFORM_CATALOG } from '../src-scrapers/index.js';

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

test('PLATFORM_CATALOG covers >= 50 named platforms and detects URLs cleanly', () => {
  assert.ok(PLATFORM_CATALOG.length >= 50, `Expected >=50 platforms, got ${PLATFORM_CATALOG.length}`);
  assert.equal(detectPlatform('https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4').key, 'youtube');
  assert.equal(detectPlatform('https://www.tiktok.com/@u/photo/123').key, 'tiktok');
  assert.equal(detectPlatform('https://pin.it/abc123').key, 'pinterest');
  assert.equal(detectPlatform('https://t.me/s/durov/10').key, 'telegram');
  assert.equal(detectPlatform('https://bsky.app/profile/a.bsky.social/post/xyz').key, 'bluesky');
  assert.equal(detectPlatform('https://www.pornhub.com/view_video.php?viewkey=123').adult, true);
  assert.equal(detectPlatform('https://random-cdn.example.org/clip.mp4').key, 'generic');
});

test('cleanUrl strips tracking parameters safely', () => {
  const cleaned = cleanUrl('https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4?si=track123&utm_source=share');
  assert.equal(cleaned, 'https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4');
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
