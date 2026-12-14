import { buildErrorResult, buildMediaResult, decodeHtmlEntities } from '../core/normalize.js';

export async function extractImageboards(url, ctx, key) {
  if (key === 'wallhaven') {
    const m = /wallhaven\.cc\/w\/([a-z0-9]+)/i.exec(url);
    if (m) {
      const res = await ctx.fetchJson(`https://wallhaven.cc/api/v1/w/${m[1]}`);
      const d = res.data?.data;
      if (d?.path) {
        const isAdult = d.purity === 'nsfw';
        return buildMediaResult({
          engine: 'wallhaven_api',
          platform: 'Wallhaven',
          platformKey: 'wallhaven',
          contentType: 'image',
          isAdult,
          title: `Wallhaven #${d.id} (${d.resolution})`,
          thumbnail: d.thumbs?.large || d.path,
          items: [{ index: 0, type: 'image', url: d.path, thumbnail: d.thumbs?.small || d.path, ext: d.path.split('.').pop() }],
          formats: [{ id: 'wh_orig', label: `Wallpaper ${d.resolution}`, ext: d.path.split('.').pop(), filesize: d.file_size || 0, quality: d.resolution, url: d.path, hasVideo: false, hasAudio: false }],
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'danbooru' || key === 'e621') {
    const idM = /posts\/(\d+)/.exec(url);
    if (idM) {
      const apiBase = key === 'danbooru' ? 'https://danbooru.donmai.us' : 'https://e621.net';
      const res = await ctx.fetchJson(`${apiBase}/posts/${idM[1]}.json`);
      const p = key === 'e621' ? res.data?.post : res.data;
      const fileUrl = p?.file_url || p?.file?.url || p?.large_file_url;
      if (fileUrl) {
        const ext = (p.file_ext || p.file?.ext || fileUrl.split('.').pop()).toLowerCase();
        const isVid = ext === 'mp4' || ext === 'webm';
        const isAdult = (p.rating && p.rating !== 'g' && p.rating !== 's');
        return buildMediaResult({
          engine: `${key}_json`,
          platform: key === 'danbooru' ? 'Danbooru' : 'e621',
          platformKey: key,
          contentType: isVid ? 'video' : 'image',
          isAdult: Boolean(isAdult),
          title: `${key} #${idM[1]}`,
          caption: p.tag_string_artist || '',
          thumbnail: p.preview_file_url || p.preview?.url || fileUrl,
          items: [{ index: 0, type: isVid ? 'video' : 'image', url: fileUrl, thumbnail: p.preview_file_url || fileUrl, ext }],
          formats: [{ id: `${key}_orig`, label: `Original (${ext.toUpperCase()})`, ext, quality: 'Original', url: fileUrl, hasVideo: isVid, hasAudio: isVid }],
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'mangadex') {
    const chM = /mangadex\.org\/chapter\/([a-f0-9-]+)/i.exec(url);
    if (chM) {
      const res = await ctx.fetchJson(`https://api.mangadex.org/at-home/server/${chM[1]}`);
      const base = res.data?.baseUrl;
      const hash = res.data?.chapter?.hash;
      const files = res.data?.chapter?.data || [];
      if (base && hash && files.length) {
        const items = files.map((fn, idx) => {
          const pageUrl = `${base}/data/${hash}/${fn}`;
          return { index: idx, type: 'image', url: pageUrl, thumbnail: pageUrl, ext: fn.split('.').pop(), title: `Page ${idx + 1}` };
        });
        const formats = items.map((it, idx) => ({ id: `md_${idx}`, label: `Page ${idx + 1}`, ext: it.ext, quality: 'Original', url: it.url, hasVideo: false, hasAudio: false }));
        return buildMediaResult({
          engine: 'mangadex_athome',
          platform: 'MangaDex',
          platformKey: 'mangadex',
          contentType: 'carousel',
          title: `MangaDex Chapter ${chM[1].slice(0, 8)} (${items.length} pages)`,
          thumbnail: items[0]?.url || '',
          items,
          formats,
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'artstation') {
    const am = /artstation\.com\/artwork\/([a-zA-Z0-9]+)/.exec(url);
    if (am) {
      const res = await ctx.fetchJson(`https://www.artstation.com/projects/${am[1]}.json`);
      const assets = res.data?.assets || [];
      if (assets.length) {
        const items = assets.filter((a) => a.image_url).map((a, idx) => ({
          index: idx,
          type: 'image',
          url: a.image_url,
          thumbnail: a.image_url,
          ext: a.image_url.split('?')[0].split('.').pop() || 'jpg',
          title: a.title || `Asset ${idx + 1}`
        }));
        const formats = items.map((it, idx) => ({ id: `as_${idx}`, label: `Asset ${idx + 1}`, ext: it.ext, quality: 'Original', url: it.url, hasVideo: false, hasAudio: false }));
        return buildMediaResult({
          engine: 'artstation_json',
          platform: 'ArtStation',
          platformKey: 'artstation',
          contentType: items.length > 1 ? 'carousel' : 'image',
          title: res.data.title || 'ArtStation Project',
          author: res.data.user?.full_name || res.data.user?.username || '',
          thumbnail: items[0]?.url || '',
          items,
          formats,
          sourceUrl: url
        });
      }
    }
  }

  if (key === 'kemono' || key === 'coomer') {
    const km = /\/([^/]+)\/user\/([^/]+)\/post\/([^/?#]+)/.exec(url);
    if (km) {
      const host = key === 'coomer' ? 'https://coomer.su' : 'https://kemono.su';
      const res = await ctx.fetchJson(`${host}/api/v1/${km[1]}/user/${km[2]}/post/${km[3]}`);
      const post = res.data?.post || res.data;
      const attachments = [post?.file, ...(post?.attachments || [])].filter((f) => f?.path);
      if (attachments.length) {
        const items = attachments.map((f, idx) => {
          const full = `${host}/data${f.path}`;
          const ext = (f.name || f.path).split('.').pop().toLowerCase();
          const isVid = ['mp4', 'webm', 'mov', 'm4v'].includes(ext);
          return { index: idx, type: isVid ? 'video' : 'image', url: full, thumbnail: full, ext, title: f.name || `File ${idx + 1}` };
        });
        const formats = items.map((it, idx) => ({ id: `km_${idx}`, label: it.title, ext: it.ext, quality: 'Original', url: it.url, hasVideo: it.type === 'video', hasAudio: it.type === 'video' }));
        return buildMediaResult({
          engine: `${key}_api`,
          platform: key === 'coomer' ? 'Coomer' : 'Kemono',
          platformKey: key,
          contentType: items.length > 1 ? 'carousel' : items[0].type,
          isAdult: key === 'coomer',
          title: post?.title || `${key} Post`,
          thumbnail: items.find((i) => i.type === 'image')?.url || '',
          items,
          formats,
          sourceUrl: url
        });
      }
    }
  }

  // Generic imageboard / gallery fallback (Gelbooru, Konachan, Yande.re, Rule34, Imgur, DeviantArt, Unsplash)
  const page = await ctx.fetchText(url);
  const ogImg = /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(page.body);
  const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
  if (ogImg) {
    const imgUrl = decodeHtmlEntities(ogImg[1]);
    return buildMediaResult({
      engine: `${key}_og`,
      platform: key.charAt(0).toUpperCase() + key.slice(1),
      platformKey: key,
      contentType: 'image',
      isAdult: key === 'rule34',
      title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : `${key} Artwork`,
      thumbnail: imgUrl,
      items: [{ index: 0, type: 'image', url: imgUrl, thumbnail: imgUrl, ext: 'jpg' }],
      formats: [{ id: `${key}_og`, label: 'Image (Original)', ext: 'jpg', quality: 'Original', url: imgUrl, hasVideo: false, hasAudio: false }],
      sourceUrl: url
    });
  }

  return buildErrorResult(url, `No image media found for ${key}`, { platform: key, platformKey: key });
}
