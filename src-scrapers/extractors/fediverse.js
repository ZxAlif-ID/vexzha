import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';

export function isMastodonProfileUrl(url) {
  try {
    const u = new URL(url);
    if (/\/(?:statuses|notice|notes)\//i.test(u.pathname)) return false;
    return /^\/(?:@[^/]+|users\/[^/]+)\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

export async function extractMastodonProfile(url, opts = {}, ctx = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return buildErrorResult(url, 'Invalid Fediverse profile URL', { platform: 'Mastodon / Fediverse', platformKey: 'mastodon' });
  }

  const m = /^\/(?:@([^/]+)|users\/([^/]+))\/?$/.exec(u.pathname);
  if (!m) {
    return buildErrorResult(url, 'Invalid Mastodon account path', { platform: 'Mastodon / Fediverse', platformKey: 'mastodon' });
  }
  const acct = m[1] || m[2];
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const cursor = opts.cursor ? String(opts.cursor) : '';

  const lookup = await ctx.fetchJson(`${u.origin}/api/v1/accounts/lookup?acct=${encodeURIComponent(acct)}`);
  const account = lookup.ok ? lookup.data : null;
  if (!account?.id) {
    return buildErrorResult(url, 'Fediverse account lookup failed', { platform: 'Mastodon / Fediverse', platformKey: 'mastodon' });
  }

  const statusesUrl = `${u.origin}/api/v1/accounts/${account.id}/statuses?limit=${pageSize}&only_media=true${cursor ? `&max_id=${encodeURIComponent(cursor)}` : ''}`;
  const stRes = await ctx.fetchJson(statusesUrl);
  const statuses = Array.isArray(stRes.data) ? stRes.data : [];

  const items = statuses.slice(0, pageSize).map((st, idx) => {
    const media = st.media_attachments || [];
    const first = media[0] || {};
    const mType = media.length > 1
      ? 'carousel'
      : (first.type === 'video' || first.type === 'gifv' ? 'video' : (first.type === 'audio' ? 'audio' : 'image'));
    return {
      id: String(st.id || idx),
      url: st.url || `${u.origin}/@${acct}/${st.id}`,
      title: decodeHtmlEntities((st.content || '').replace(/<[^>]+>/g, ' ')).trim().slice(0, 80) || `Status #${st.id}`,
      thumbnail: first.preview_url || first.url || '',
      duration: Number(first.meta?.original?.duration) || 0,
      mediaType: mType,
      downloadUrl: first.url || '',
      stats: {
        likes: Number(st.favourites_count) || 0,
        reposts: Number(st.reblogs_count) || 0,
        replies: Number(st.replies_count) || 0
      }
    };
  });

  const nextCursor = statuses.length >= pageSize ? String(statuses[statuses.length - 1].id) : null;
  return buildProfileFeedResult({
    engine: 'mastodon_profile_api',
    platform: 'Mastodon / Fediverse',
    platformKey: 'mastodon',
    url: account.url || url,
    title: account.display_name || `@${account.acct || acct}`,
    author: account.display_name || account.username || acct,
    handle: `@${account.acct || acct}`,
    avatar: account.avatar || '',
    bio: decodeHtmlEntities((account.note || '').replace(/<[^>]+>/g, ' ')).trim(),
    stats: {
      followers: Number(account.followers_count) || 0,
      following: Number(account.following_count) || 0,
      posts: Number(account.statuses_count) || items.length
    },
    page,
    pageSize,
    hasMore: Boolean(nextCursor),
    nextCursor,
    items
  });
}

export async function extractFediverseAndTumblr(url, ctx, key) {
  if (key === 'tumblr') {
    const page = await ctx.fetchText(url);
    const npf = extractBalancedJson(page.body, /window\['___INITIAL_STATE___'\]\s*=\s*/);
    const items = [];
    const formats = [];

    for (const m of page.body.matchAll(/https:\/\/64\.media\.tumblr\.com\/[^"'\s\\]+\.(?:jpg|jpeg|png|gif|webp)/gi)) {
      const u = m[0];
      if (!u.includes('avatar') && !items.some((x) => x.url === u)) {
        const ext = u.split('.').pop().toLowerCase();
        items.push({ index: items.length, type: 'image', url: u, thumbnail: u, ext, title: `Tumblr Photo ${items.length + 1}` });
        formats.push({ id: `tb_img_${items.length}`, label: `Photo ${items.length} (${ext.toUpperCase()})`, ext, quality: 'Original', url: u, hasVideo: false, hasAudio: false });
      }
      if (items.length >= 10) break;
    }
    for (const m of page.body.matchAll(/https:\/\/va\.media\.tumblr\.com\/[^"'\s\\]+\.mp4/gi)) {
      const u = m[0];
      if (!formats.some((f) => f.url === u)) {
        items.unshift({ index: 0, type: 'video', url: u, thumbnail: items[0]?.url || '', ext: 'mp4', title: 'Tumblr Video' });
        formats.unshift({ id: 'tb_vid', label: 'Tumblr Video MP4', ext: 'mp4', quality: 'HD', url: u, hasVideo: true, hasAudio: true });
      }
    }
    const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
    if (formats.length) {
      return buildMediaResult({
        engine: npf ? 'tumblr_npf' : 'tumblr_media',
        platform: 'Tumblr',
        platformKey: 'tumblr',
        contentType: items.length > 1 ? 'carousel' : items[0].type,
        title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : 'Tumblr Post',
        thumbnail: items.find((i) => i.type === 'image')?.url || '',
        items,
        formats,
        sourceUrl: url
      });
    }
  }

  // Mastodon & Misskey Fediverse API
  try {
    if (isMastodonProfileUrl(url)) {
      return await extractMastodonProfile(url, { page: 1, pageSize: 8 }, ctx);
    }

    const u = new URL(url);
    const mastoId = /\/(?:@[^/]+|users\/[^/]+\/statuses|notice)\/(\d+)/.exec(u.pathname);
    if (mastoId) {
      const api = await ctx.fetchJson(`${u.origin}/api/v1/statuses/${mastoId[1]}`);
      const st = api.data;
      if (st?.media_attachments?.length) {
        const items = st.media_attachments.map((m, idx) => ({
          index: idx,
          type: m.type === 'video' || m.type === 'gifv' ? 'video' : (m.type === 'audio' ? 'audio' : 'image'),
          url: m.url,
          thumbnail: m.preview_url || m.url,
          ext: (m.url.split('?')[0].split('.').pop() || 'mp4').toLowerCase(),
          title: m.description || `Attachment ${idx + 1}`
        }));
        const formats = items.map((it, idx) => ({
          id: `fed_${idx}`,
          label: `${it.type.toUpperCase()} ${idx + 1}`,
          ext: it.ext,
          quality: 'Original',
          url: it.url,
          hasVideo: it.type === 'video',
          hasAudio: it.type === 'video' || it.type === 'audio'
        }));
        return buildMediaResult({
          engine: 'mastodon_api',
          platform: 'Mastodon / Fediverse',
          platformKey: 'mastodon',
          contentType: items.length > 1 ? 'carousel' : items[0].type,
          title: decodeHtmlEntities((st.content || '').replace(/<[^>]+>/g, ' ')).trim().slice(0, 80) || 'Fediverse Post',
          author: st.account?.display_name || st.account?.username || '',
          authorHandle: st.account?.acct ? `@${st.account.acct}` : '',
          thumbnail: items[0]?.thumbnail || '',
          items,
          formats,
          sourceUrl: url
        });
      }
    }

    const mkId = /\/notes\/([a-zA-Z0-9]+)/.exec(u.pathname);
    if (mkId) {
      const api = await ctx.fetchJson(`${u.origin}/api/notes/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: mkId[1] })
      });
      const files = api.data?.files || [];
      if (files.length) {
        const items = files.map((f, idx) => ({
          index: idx,
          type: String(f.type || '').startsWith('video/') ? 'video' : (String(f.type || '').startsWith('audio/') ? 'audio' : 'image'),
          url: f.url,
          thumbnail: f.thumbnailUrl || f.url,
          ext: (f.name || f.url).split('?')[0].split('.').pop().toLowerCase(),
          title: f.name || `File ${idx + 1}`
        }));
        const formats = items.map((it, idx) => ({
          id: `mk_${idx}`,
          label: it.title,
          ext: it.ext,
          quality: 'Original',
          url: it.url,
          hasVideo: it.type === 'video',
          hasAudio: it.type === 'video' || it.type === 'audio'
        }));
        return buildMediaResult({
          engine: 'misskey_api',
          platform: 'Misskey',
          platformKey: 'misskey',
          contentType: items.length > 1 ? 'carousel' : items[0].type,
          title: (api.data.text || 'Misskey Note').slice(0, 80),
          author: api.data.user?.name || api.data.user?.username || '',
          thumbnail: items[0]?.thumbnail || '',
          items,
          formats,
          sourceUrl: url
        });
      }
    }
  } catch { /* fall through */ }

  return buildErrorResult(url, `Could not parse Fediverse/Tumblr media`, { platform: key, platformKey: key });
}
