import { buildErrorResult, buildMediaResult, buildProfileFeedResult, decodeHtmlEntities } from '../core/normalize.js';

export function isImageboardProfileUrl(url, key) {
  const clean = String(url || '').split('?')[0];
  if (key === 'kemono' || key === 'coomer') {
    return /\/[^/]+\/user\/[^/?#]+\/?$/i.test(clean) && !/\/post\//i.test(clean);
  }
  if (key === 'danbooru' || key === 'e621') {
    return /\/posts\/?$/i.test(clean) || (/[?&]tags=/i.test(url) && !/posts\/\d+/i.test(clean));
  }
  if (key === 'konachan' || key === 'yandere') {
    return /\/post\/?$/i.test(clean) && !/post\/show\/\d+/i.test(clean);
  }
  if (key === 'gelbooru' || key === 'safebooru' || key === 'rule34') {
    return /[?&]s=list/i.test(url) || (/[?&]tags=/i.test(url) && !/[?&]id=\d+/i.test(url));
  }
  return false;
}

export async function extractImageboardProfile(url, opts = {}, ctx = {}, key = 'danbooru') {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Number(opts.pageSize) || 8);
  const offset = opts.cursor ? Math.max(0, Number(opts.cursor) || 0) : (page - 1) * pageSize;

  if (key === 'kemono' || key === 'coomer') {
    const km = /\/([^/]+)\/user\/([^/?#]+)/.exec(url);
    if (!km) return buildErrorResult(url, `Invalid ${key} creator URL`, { platform: key, platformKey: key });
    const host = key === 'coomer' ? 'https://coomer.su' : 'https://kemono.su';
    const [, service, userId] = km;
    const [postsRes, profRes] = await Promise.all([
      ctx.fetchJson(`${host}/api/v1/${service}/user/${userId}/posts?o=${offset}`),
      ctx.fetchJson(`${host}/api/v1/${service}/user/${userId}/profile`)
    ]);
    const list = Array.isArray(postsRes.data) ? postsRes.data : [];
    const sliced = (list.length > pageSize ? list.slice(0, pageSize) : list).map((p, idx) => {
      const f = p.file?.path ? p.file : (p.attachments?.[0] || {});
      const thumb = f.path ? `${host}/data${f.path}` : '';
      const ext = (f.name || f.path || '').split('.').pop().toLowerCase();
      const isVid = ['mp4', 'webm', 'mov', 'm4v'].includes(ext);
      return {
        id: String(p.id || idx),
        url: `${host}/${service}/user/${userId}/post/${p.id}`,
        title: p.title || `${userId} #${p.id}`,
        thumbnail: isVid ? '' : thumb,
        duration: 0,
        mediaType: (p.attachments?.length || 0) > 1 ? 'carousel' : (isVid ? 'video' : 'image'),
        downloadUrl: thumb,
        stats: {}
      };
    });
    const prof = profRes.ok ? profRes.data : {};
    const hasMore = list.length >= pageSize;
    return buildProfileFeedResult({
      engine: `${key}_creator_feed`,
      platform: key === 'coomer' ? 'Coomer' : 'Kemono',
      platformKey: key,
      isAdult: key === 'coomer',
      url,
      title: prof?.name || `${userId} (${service})`,
      author: prof?.name || userId,
      handle: `@${userId}`,
      avatar: `${host}/icons/${service}/${userId}`,
      bio: '',
      stats: { posts: Number(prof?.post_count) || sliced.length },
      page,
      pageSize,
      hasMore,
      nextCursor: hasMore ? String(offset + pageSize) : null,
      items: sliced
    });
  }

  let tags = '';
  try {
    tags = new URL(url).searchParams.get('tags') || '';
  } catch {}

  if (key === 'danbooru' || key === 'e621') {
    const apiBase = key === 'danbooru' ? 'https://danbooru.donmai.us' : 'https://e621.net';
    const res = await ctx.fetchJson(`${apiBase}/posts.json?limit=${pageSize}&page=${page}${tags ? `&tags=${encodeURIComponent(tags)}` : ''}`);
    const raw = key === 'e621' ? (res.data?.posts || []) : (Array.isArray(res.data) ? res.data : []);
    const items = raw.slice(0, pageSize).map((p, idx) => {
      const fileUrl = p?.file_url || p?.file?.url || p?.large_file_url || '';
      const ext = (p.file_ext || p.file?.ext || fileUrl.split('.').pop() || 'jpg').toLowerCase();
      const isVid = ext === 'mp4' || ext === 'webm';
      return {
        id: String(p.id || idx),
        url: `${apiBase}/posts/${p.id}`,
        title: `${key} #${p.id}`,
        thumbnail: p.preview_file_url || p.preview?.url || fileUrl,
        duration: 0,
        mediaType: isVid ? 'video' : 'image',
        downloadUrl: fileUrl,
        stats: { likes: Number(p.score?.total ?? p.score ?? 0) || 0 }
      };
    });
    const hasMore = raw.length >= pageSize;
    return buildProfileFeedResult({
      engine: `${key}_tag_feed`,
      platform: key === 'danbooru' ? 'Danbooru' : 'e621',
      platformKey: key,
      url,
      title: tags ? `${key}: ${tags}` : key,
      author: tags || key,
      handle: tags ? `tags:${tags}` : '',
      stats: { posts: items.length },
      page,
      pageSize,
      hasMore,
      nextCursor: hasMore ? String(page + 1) : null,
      items
    });
  }

  if (key === 'konachan' || key === 'yandere') {
    const base = key === 'konachan' ? 'https://konachan.com' : 'https://yande.re';
    const res = await ctx.fetchJson(`${base}/post.json?limit=${pageSize}&page=${page}${tags ? `&tags=${encodeURIComponent(tags)}` : ''}`);
    const raw = Array.isArray(res.data) ? res.data : [];
    const items = raw.slice(0, pageSize).map((p, idx) => ({
      id: String(p.id || idx),
      url: `${base}/post/show/${p.id}`,
      title: `${key} #${p.id}`,
      thumbnail: p.preview_url || p.sample_url || p.file_url || '',
      duration: 0,
      mediaType: 'image',
      downloadUrl: p.file_url || p.jpeg_url || p.sample_url || '',
      stats: { likes: Number(p.score) || 0 }
    }));
    const hasMore = raw.length >= pageSize;
    return buildProfileFeedResult({
      engine: `${key}_tag_feed`,
      platform: key === 'konachan' ? 'Konachan' : 'Yande.re',
      platformKey: key,
      url,
      title: tags ? `${key}: ${tags}` : key,
      author: tags || key,
      handle: tags ? `tags:${tags}` : '',
      stats: { posts: items.length },
      page,
      pageSize,
      hasMore,
      nextCursor: hasMore ? String(page + 1) : null,
      items
    });
  }

  if (key === 'gelbooru' || key === 'safebooru' || key === 'rule34') {
    const host = key === 'gelbooru' ? 'https://gelbooru.com' : (key === 'safebooru' ? 'https://safebooru.org' : 'https://api.rule34.xxx');
    const pid = Math.max(0, page - 1);
    const res = await ctx.fetchJson(`${host}/index.php?page=dapi&s=post&q=index&json=1&limit=${pageSize}&pid=${pid}${tags ? `&tags=${encodeURIComponent(tags)}` : ''}`);
    const raw = Array.isArray(res.data) ? res.data : (Array.isArray(res.data?.post) ? res.data.post : []);
    const items = raw.slice(0, pageSize).map((p, idx) => {
      const fileUrl = p?.file_url || (p?.directory && p?.image ? `${host}/images/${p.directory}/${p.image}` : '');
      const ext = fileUrl.split('?')[0].split('.').pop().toLowerCase();
      const isVid = ext === 'mp4' || ext === 'webm';
      return {
        id: String(p.id || idx),
        url: `${host}/index.php?page=post&s=view&id=${p.id}`,
        title: `${key} #${p.id}`,
        thumbnail: p.preview_url || fileUrl,
        duration: 0,
        mediaType: isVid ? 'video' : 'image',
        downloadUrl: fileUrl,
        stats: { likes: Number(p.score) || 0 }
      };
    });
    const hasMore = raw.length >= pageSize;
    return buildProfileFeedResult({
      engine: `${key}_tag_feed`,
      platform: key.charAt(0).toUpperCase() + key.slice(1),
      platformKey: key,
      isAdult: key === 'rule34',
      url,
      title: tags ? `${key}: ${tags}` : key,
      author: tags || key,
      handle: tags ? `tags:${tags}` : '',
      stats: { posts: items.length },
      page,
      pageSize,
      hasMore,
      nextCursor: hasMore ? String(page + 1) : null,
      items
    });
  }

  return buildErrorResult(url, `Profile feed not supported for ${key}`, { platform: key, platformKey: key });
}

export async function extractImageboards(url, ctx, key) {
  if (isImageboardProfileUrl(url, key)) {
    return extractImageboardProfile(url, { page: 1, pageSize: 8 }, ctx, key);
  }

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

  // Moebooru JSON API (Konachan / Yande.re)
  if (key === 'konachan' || key === 'yandere') {
    const idM = /post\/show\/(\d+)/.exec(url) || /[?&]id=(\d+)/.exec(url);
    if (idM) {
      const base = key === 'konachan' ? 'https://konachan.com' : 'https://yande.re';
      const res = await ctx.fetchJson(`${base}/post.json?tags=id:${idM[1]}`);
      const p = Array.isArray(res.data) ? res.data[0] : null;
      const fileUrl = p?.file_url || p?.jpeg_url || p?.sample_url;
      if (fileUrl) {
        const ext = fileUrl.split('?')[0].split('.').pop().toLowerCase();
        return buildMediaResult({
          engine: `${key}_moebooru_json`,
          platform: key === 'konachan' ? 'Konachan' : 'Yande.re',
          platformKey: key,
          contentType: 'image',
          isAdult: p.rating === 'e',
          title: `${key === 'konachan' ? 'Konachan' : 'Yande.re'} #${idM[1]}`,
          caption: p.tags || '',
          thumbnail: p.preview_url || fileUrl,
          items: [{ index: 0, type: 'image', url: fileUrl, thumbnail: p.preview_url || fileUrl, ext }],
          formats: [{ id: `${key}_orig`, label: `Original (${p.width || ''}x${p.height || ''})`, ext, filesize: p.file_size || 0, quality: 'Original', url: fileUrl, hasVideo: false, hasAudio: false }],
          sourceUrl: url
        });
      }
    }
  }

  // Gelbooru / Safebooru / Rule34 dapi JSON
  if (key === 'gelbooru' || key === 'safebooru' || key === 'rule34') {
    const idM = /[?&]id=(\d+)/.exec(url) || /\/(\d+)\/?$/.exec(url);
    if (idM) {
      const host = key === 'gelbooru' ? 'https://gelbooru.com' : (key === 'safebooru' ? 'https://safebooru.org' : 'https://api.rule34.xxx');
      const res = await ctx.fetchJson(`${host}/index.php?page=dapi&s=post&q=index&json=1&id=${idM[1]}`);
      const arr = Array.isArray(res.data) ? res.data : (Array.isArray(res.data?.post) ? res.data.post : []);
      const p = arr[0];
      const fileUrl = p?.file_url || (p?.directory && p?.image ? `${host}/images/${p.directory}/${p.image}` : '');
      if (fileUrl) {
        const ext = fileUrl.split('?')[0].split('.').pop().toLowerCase();
        const isVid = ext === 'mp4' || ext === 'webm';
        return buildMediaResult({
          engine: `${key}_dapi_json`,
          platform: key.charAt(0).toUpperCase() + key.slice(1),
          platformKey: key,
          contentType: isVid ? 'video' : 'image',
          isAdult: key === 'rule34' || p.rating === 'explicit',
          title: `${key} #${idM[1]}`,
          caption: p.tags || '',
          thumbnail: p.preview_url || fileUrl,
          items: [{ index: 0, type: isVid ? 'video' : 'image', url: fileUrl, thumbnail: p.preview_url || fileUrl, ext }],
          formats: [{ id: `${key}_orig`, label: `Original (${ext.toUpperCase()})`, ext, quality: 'Original', url: fileUrl, hasVideo: isVid, hasAudio: isVid }],
          sourceUrl: url
        });
      }
    }
  }

  // Imgur Albums / Single Media JSON
  if (key === 'imgur') {
    const albumM = /imgur\.com\/(?:a|gallery)\/([a-zA-Z0-9]+)/.exec(url);
    const id = albumM ? albumM[1] : (/imgur\.com\/([a-zA-Z0-9]+)/.exec(url)?.[1] || '');
    if (id) {
      const endpoint = albumM
        ? `https://api.imgur.com/post/v1/albums/${id}?client_id=546c25a59c58ad7&include=media`
        : `https://api.imgur.com/post/v1/media/${id}?client_id=546c25a59c58ad7&include=media`;
      const res = await ctx.fetchJson(endpoint);
      const list = res.data?.media || (res.data?.url ? [res.data] : []);
      if (list.length) {
        const items = list.map((m, idx) => {
          const ext = (m.ext || m.url?.split('.').pop() || 'jpg').replace('jpeg', 'jpg');
          const isVid = m.type === 'video' || ext === 'mp4';
          return { index: idx, type: isVid ? 'video' : 'image', url: m.url, thumbnail: m.url, ext, title: m.title || `Imgur ${idx + 1}` };
        }).filter((it) => it.url);
        if (items.length) {
          const formats = items.map((it, idx) => ({ id: `img_${idx}`, label: `Media ${idx + 1} (${it.ext.toUpperCase()})`, ext: it.ext, quality: 'Original', url: it.url, hasVideo: it.type === 'video', hasAudio: it.type === 'video' }));
          return buildMediaResult({
            engine: 'imgur_api',
            platform: 'Imgur',
            platformKey: 'imgur',
            contentType: items.length > 1 ? 'carousel' : items[0].type,
            title: res.data?.title || `Imgur ${id}`,
            thumbnail: items[0].url,
            items,
            formats,
            sourceUrl: url
          });
        }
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

  if (key === 'deviantart') {
    const oe = await ctx.fetchJson(`https://backend.deviantart.com/oembed?url=${encodeURIComponent(url)}`);
    if (oe.ok && oe.data?.url) {
      const imgUrl = oe.data.url;
      return buildMediaResult({
        engine: 'deviantart_oembed',
        platform: 'DeviantArt',
        platformKey: 'deviantart',
        contentType: 'image',
        title: oe.data.title || 'DeviantArt Artwork',
        author: oe.data.author_name || '',
        thumbnail: oe.data.thumbnail_url || imgUrl,
        items: [{ index: 0, type: 'image', url: imgUrl, thumbnail: oe.data.thumbnail_url || imgUrl, ext: imgUrl.split('?')[0].split('.').pop() || 'jpg' }],
        formats: [{ id: 'da_orig', label: `Full View (${oe.data.width || ''}x${oe.data.height || ''})`, ext: 'jpg', quality: 'Original', url: imgUrl, hasVideo: false, hasAudio: false }],
        sourceUrl: url
      });
    }
  }

  if (key === 'unsplash') {
    const pm = /unsplash\.com\/photos\/(?:[^/]*-)?([a-zA-Z0-9_-]{8,14})/.exec(url);
    const page = await ctx.fetchText(url);
    const fullImg = /"(https:\/\/images\.unsplash\.com\/photo-[^"\\?]+[^"\\]*)"/.exec(page.body);
    const ogTitle = /<meta\s+property="og:title"\s+content="([^"]+)"/i.exec(page.body);
    const raw = fullImg ? decodeHtmlEntities(fullImg[1].replace(/\\\//g, '/')).split('?')[0] : '';
    if (raw) {
      return buildMediaResult({
        engine: 'unsplash_direct',
        platform: 'Unsplash',
        platformKey: 'unsplash',
        contentType: 'image',
        title: ogTitle ? decodeHtmlEntities(ogTitle[1]) : `Unsplash ${pm?.[1] || ''}`,
        thumbnail: `${raw}?w=800`,
        items: [{ index: 0, type: 'image', url: raw, thumbnail: `${raw}?w=800`, ext: 'jpg' }],
        formats: [{ id: 'un_raw', label: 'Original RAW JPEG', ext: 'jpg', quality: 'Original', url: raw, hasVideo: false, hasAudio: false }],
        sourceUrl: url
      });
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

  return buildErrorResult(url, `No imageboard asset parsed for ${key}; try Live Sniffer if JS-rendered.`, { platform: key, platformKey: key });
}
