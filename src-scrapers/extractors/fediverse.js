import { buildErrorResult, buildMediaResult, decodeHtmlEntities, extractBalancedJson } from '../core/normalize.js';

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
