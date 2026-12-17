import { fetchJson, fetchText, httpMultipartUpload, httpRequest, sniffMediaType } from '../core/httpClient.js';

// Pure-JS RFC 1321 MD5 implementation for offline 0ms Booru origin lookup
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

export function computeMd5Hex(inputBytes) {
  const src = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes || []);
  const len = src.length;
  const padLen = ((len + 8) >> 6) + 1;
  const words = new Uint32Array(padLen * 16);
  for (let i = 0; i < len; i++) words[i >> 2] |= src[i] << ((i % 4) * 8);
  words[len >> 2] |= 0x80 << ((len % 4) * 8);
  const bitLenLo = (len * 8) >>> 0;
  const bitLenHi = Math.floor((len * 8) / 0x100000000) >>> 0;
  words[padLen * 16 - 2] = bitLenLo;
  words[padLen * 16 - 1] = bitLenHi;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let chunk = 0; chunk < words.length; chunk += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | ((~b) & d); g = i; }
      else if (i < 32) { f = (d & b) | ((~d) & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | (~d)); g = (7 * i) % 16; }
      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + MD5_K[i] + words[chunk + g]) >>> 0;
      const rot = (sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]));
      b = (b + rot) >>> 0;
      a = temp;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  return [a0, b0, c0, d0].map((w) => {
    let h = '';
    for (let j = 0; j < 4; j++) h += ((w >> (j * 8)) & 0xff).toString(16).padStart(2, '0');
    return h;
  }).join('');
}

export function inspectExifC2pa(bytes, filename = '') {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const textSample = new TextDecoder('latin1').decode(b.subarray(0, Math.min(b.length, 65536)));
  const hasExif = b.length > 4 && ((b[0] === 0xff && b[1] === 0xd8 && textSample.includes('Exif')) || textSample.includes('eXIf'));
  const hasXmp = textSample.includes('http://ns.adobe.com/xap/') || textSample.includes('<x:xmpmeta');
  const hasC2pa = textSample.includes('c2pa') || textSample.includes('jumb');
  const hasGps = textSample.includes('GPS') && hasExif;

  const hints = [];
  const pxM = /(\d{6,10})_p\d+/i.exec(filename);
  if (pxM) hints.push({ source: 'Filename (Pixiv ID)', url: `https://www.pixiv.net/artworks/${pxM[1]}` });
  const twM = /twimg|pbs_([A-Za-z0-9_-]+)/i.exec(filename);
  if (twM) hints.push({ source: 'Filename Hint', note: 'Likely X/Twitter CDN asset' });

  return {
    bytes: b.length,
    hasExif,
    hasXmp,
    hasC2pa,
    hasGps,
    cleanState: (!hasExif && !hasGps) ? 'EXIF Clean' : 'Metadata Present',
    hints
  };
}

export async function uploadEphemeralImage(bytes, filename = 'vexzha_lens.png', mimeType = '', options = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (!buf.length) {
    return { ok: false, error: 'Empty image payload', attempts: [] };
  }
  const sniff = sniffMediaType(buf, mimeType);
  const resolvedMime = mimeType || sniff?.mime || 'image/png';
  const resolvedExt = sniff?.ext || 'png';
  const safeName = (filename && /\.[a-z0-9]+$/i.test(filename)) ? filename : `${filename || 'vexzha_lens'}.${resolvedExt}`;

  const hosts = [
    {
      host: 'litterbox.catbox.moe',
      endpoint: 'https://litterbox.catbox.moe/resources/internals/api.php',
      fieldName: 'fileToUpload',
      extraFields: { reqtype: 'fileupload', time: '1h' },
      expires: '1h',
      timeoutMs: 8000,
      parseUrl: (body) => {
        const trimmed = String(body || '').trim();
        return /^https?:\/\/litterbox\.catbox\.moe\/\S+/i.test(trimmed) ? trimmed : '';
      }
    },
    {
      host: 'qu.ax',
      endpoint: 'https://qu.ax/upload.php',
      fieldName: 'files[]',
      extraFields: {},
      expires: '30d',
      timeoutMs: 8000,
      parseUrl: (body) => {
        try {
          const j = JSON.parse(body || '{}');
          const u = String(j?.files?.[0]?.url || '').trim();
          return /^https?:\/\//i.test(u) ? u : '';
        } catch {
          return '';
        }
      }
    },
    {
      host: 'uguu.se',
      endpoint: 'https://uguu.se/upload',
      fieldName: 'files[]',
      extraFields: {},
      expires: '3h',
      timeoutMs: 8000,
      parseUrl: (body) => {
        try {
          const j = JSON.parse(body || '{}');
          const u = String(j?.files?.[0]?.url || '').trim();
          return /^https?:\/\//i.test(u) ? u : '';
        } catch {
          return '';
        }
      }
    },
    {
      host: 'tmpfiles.org',
      endpoint: 'https://tmpfiles.org/api/v1/upload',
      fieldName: 'file',
      extraFields: {},
      expires: '1h',
      timeoutMs: 9000,
      parseUrl: (body) => {
        try {
          const j = JSON.parse(body || '{}');
          const rawUrl = String(j?.data?.url || '').trim();
          if (!rawUrl) return '';
          return rawUrl.replace(/^https?:\/\/tmpfiles\.org\/(?!dl\/)/i, 'https://tmpfiles.org/dl/');
        } catch {
          return '';
        }
      }
    },
    {
      host: 'catbox.moe',
      endpoint: 'https://catbox.moe/user/api.php',
      fieldName: 'fileToUpload',
      extraFields: { reqtype: 'fileupload' },
      expires: 'permanent',
      timeoutMs: 9000,
      parseUrl: (body) => {
        const trimmed = String(body || '').trim();
        return /^https?:\/\/files\.catbox\.moe\/\S+/i.test(trimmed) ? trimmed : '';
      }
    },
    {
      host: '0x0.st',
      endpoint: 'https://0x0.st',
      fieldName: 'file',
      extraFields: {},
      expires: '30d',
      timeoutMs: 8000,
      parseUrl: (body) => {
        const trimmed = String(body || '').trim();
        return /^https?:\/\/0x0\.st\/\S+/i.test(trimmed) ? trimmed : '';
      }
    },
    {
      host: 'freeimage.host',
      endpoint: 'https://freeimage.host/api/1/upload',
      fieldName: 'source',
      extraFields: { key: '6d207e02198a847aa98d0a2a901485a5', format: 'json' },
      expires: 'host',
      timeoutMs: 9000,
      parseUrl: (body) => {
        try {
          const j = JSON.parse(body || '{}');
          const u = String(j?.image?.url || j?.image?.display_url || '').trim();
          return /^https?:\/\//i.test(u) ? u : '';
        } catch {
          return '';
        }
      }
    },
    {
      host: 'pomf2.lain.la',
      endpoint: 'https://pomf2.lain.la/upload.php',
      fieldName: 'files[]',
      extraFields: {},
      expires: 'host',
      timeoutMs: 9000,
      parseUrl: (body) => {
        try {
          const j = JSON.parse(body || '{}');
          const u = String(j?.files?.[0]?.url || '').replace(/\\\//g, '/').trim();
          return /^https?:\/\//i.test(u) ? u : '';
        } catch {
          return '';
        }
      }
    }
  ];

  const skip = new Set(options.skipHosts || []);
  const attempts = [];

  async function tryHost(h) {
    try {
      const res = await httpMultipartUpload(h.endpoint, {
        fieldName: h.fieldName,
        bytes: buf,
        filename: safeName,
        mimeType: resolvedMime,
        extraFields: h.extraFields,
        timeoutMs: options.timeoutMs || h.timeoutMs || 9000,
        transport: options.transport,
        nativeUpload: options.nativeUpload
      });
      const uploadedUrl = res.ok ? h.parseUrl(res.body) : '';
      if (uploadedUrl) {
        return { ok: true, url: uploadedUrl, host: h.host, expires: h.expires };
      }
      attempts.push({ host: h.host, status: res.status || 0, error: res.error || `HTTP ${res.status}` });
      throw new Error(res.error || `HTTP ${res.status}`);
    } catch (err) {
      if (!attempts.some((a) => a.host === h.host)) {
        attempts.push({ host: h.host, status: 0, error: err?.message || 'Upload failed' });
      }
      throw err;
    }
  }

  const activeHosts = hosts.filter((h) => !skip.has(h.host));
  const useParallelRace = options.parallelFast !== false && !options.transport && !options.nativeUpload && activeHosts.length >= 2;
  let remaining = activeHosts;

  if (useParallelRace) {
    const fastPair = activeHosts.slice(0, 2);
    remaining = activeHosts.slice(2);
    try {
      const win = await Promise.any(fastPair.map((h) => tryHost(h)));
      return { ...win, attempts };
    } catch {
      // fall through to remaining sequential cascade
    }
  }

  for (const h of remaining) {
    try {
      const win = await tryHost(h);
      return { ...win, attempts };
    } catch {
      // try next host
    }
  }

  return { ok: false, error: 'All ephemeral image hosts failed', attempts };
}

export async function lookupBooruMd5(md5, options = {}) {
  const matches = [];
  const checks = [
    ctxLookup(
      'Danbooru',
      `https://danbooru.donmai.us/posts.json?tags=md5:${md5}`,
      (d) => {
        const p = Array.isArray(d) ? d[0] : null;
        if (!p?.id) return null;
        return {
          engine: 'Danbooru MD5',
          title: `Danbooru #${p.id}`,
          sourceUrl: p.source || `https://danbooru.donmai.us/posts/${p.id}`,
          postUrl: `https://danbooru.donmai.us/posts/${p.id}`,
          previewUrl: p.preview_file_url || p.large_file_url || '',
          resolution: p.image_width ? `${p.image_width}x${p.image_height}` : '',
          confidence: 100
        };
      },
      options
    ),
    ctxLookup(
      'Gelbooru',
      `https://gelbooru.com/index.php?page=dapi&s=post&q=index&json=1&tags=md5:${md5}`,
      (d) => {
        const arr = Array.isArray(d) ? d : (Array.isArray(d?.post) ? d.post : []);
        const p = arr[0];
        if (!p?.id) return null;
        return {
          engine: 'Gelbooru MD5',
          title: `Gelbooru #${p.id}`,
          sourceUrl: p.source || `https://gelbooru.com/index.php?page=post&s=view&id=${p.id}`,
          postUrl: `https://gelbooru.com/index.php?page=post&s=view&id=${p.id}`,
          previewUrl: p.preview_url || p.file_url || '',
          resolution: p.width ? `${p.width}x${p.height}` : '',
          confidence: 100
        };
      },
      options
    ),
    ctxLookup(
      'Yande.re',
      `https://yande.re/post.json?tags=md5:${md5}`,
      (d) => {
        const p = Array.isArray(d) ? d[0] : null;
        if (!p?.id) return null;
        return {
          engine: 'Yande.re MD5',
          title: `Yande.re #${p.id}`,
          sourceUrl: p.source || `https://yande.re/post/show/${p.id}`,
          postUrl: `https://yande.re/post/show/${p.id}`,
          previewUrl: p.preview_url || p.sample_url || '',
          resolution: p.width ? `${p.width}x${p.height}` : '',
          confidence: 100
        };
      },
      options
    ),
    ctxLookup(
      'Konachan',
      `https://konachan.com/post.json?tags=md5:${md5}`,
      (d) => {
        const p = Array.isArray(d) ? d[0] : null;
        if (!p?.id) return null;
        return {
          engine: 'Konachan MD5',
          title: `Konachan #${p.id}`,
          sourceUrl: p.source || `https://konachan.com/post/show/${p.id}`,
          postUrl: `https://konachan.com/post/show/${p.id}`,
          previewUrl: p.preview_url || p.sample_url || '',
          resolution: p.width ? `${p.width}x${p.height}` : '',
          confidence: 100
        };
      },
      options
    ),
    ctxLookup(
      'e621',
      `https://e621.net/posts.json?tags=md5:${md5}`,
      (d) => {
        const p = Array.isArray(d?.posts) ? d.posts[0] : null;
        if (!p?.id) return null;
        return {
          engine: 'e621 MD5',
          title: `e621 #${p.id}`,
          sourceUrl: p.sources?.[0] || `https://e621.net/posts/${p.id}`,
          postUrl: `https://e621.net/posts/${p.id}`,
          previewUrl: p.preview?.url || p.sample?.url || '',
          resolution: p.file?.width ? `${p.file.width}x${p.file.height}` : '',
          confidence: 100
        };
      },
      options
    )
  ];

  const settled = await Promise.all(checks);
  for (const r of settled) if (r) matches.push(r);
  return matches;
}

async function ctxLookup(label, url, mapper, options) {
  try {
    const res = await fetchJson(url, { transport: options.transport, timeoutMs: 8000 });
    if (!res.ok || !res.data) return null;
    const mapped = mapper(res.data);
    return mapped ? { ...mapped, label } : null;
  } catch {
    return null;
  }
}

export async function searchTraceMoe({ imageUrl, imageBlob, bytes, filename, mimeType, transport, nativeUpload } = {}) {
  try {
    let data = null;
    let buf = bytes instanceof Uint8Array ? bytes : (bytes ? new Uint8Array(bytes) : new Uint8Array(0));
    if (!buf.length && imageBlob?.arrayBuffer) {
      buf = new Uint8Array(await imageBlob.arrayBuffer());
    }

    if (buf.length) {
      const resolvedMime = mimeType || imageBlob?.type || sniffMediaType(buf)?.mime || 'image/jpeg';
      const res = await httpMultipartUpload('https://api.trace.moe/search?anilistInfo', {
        fieldName: 'image',
        bytes: buf,
        filename: filename || 'frame.jpg',
        mimeType: resolvedMime,
        timeoutMs: 9000,
        transport,
        nativeUpload
      });
      if (res.ok && res.body) {
        try { data = JSON.parse(res.body); } catch { data = null; }
      }
      // Direct raw binary POST fallback if multipart failed
      if (!data?.result && typeof transport === 'function') {
        const rawRes = await httpRequest('https://api.trace.moe/search?anilistInfo', {
          method: 'POST',
          headers: { 'Content-Type': resolvedMime },
          body: buf,
          timeoutMs: 9000,
          transport
        });
        if (rawRes.ok && rawRes.body) {
          try { data = JSON.parse(rawRes.body); } catch { data = null; }
        }
      }
    }

    if (!data?.result && imageUrl) {
      const endpoint = `https://api.trace.moe/search?anilistInfo&url=${encodeURIComponent(imageUrl)}`;
      const res = await fetchJson(endpoint, { transport, timeoutMs: 8000 });
      data = res.ok ? res.data : null;
    }

    if (!Array.isArray(data?.result)) return [];
    return data.result.slice(0, 6).map((r) => ({
      engine: 'trace.moe',
      title: r.anilist?.title?.romaji || r.anilist?.title?.english || r.filename || 'Anime Scene',
      episode: r.episode || '',
      atSec: Math.round(r.from || 0),
      confidence: Math.round((r.similarity || 0) * 100),
      postUrl: r.anilist?.id ? `https://anilist.co/anime/${r.anilist.id}` : '',
      previewUrl: r.image || '',
      videoPreviewUrl: r.video || ''
    }));
  } catch {
    return [];
  }
}

function normalizeIqdbUrl(raw, base = 'https://iqdb.org') {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return 'https:' + s;
  if (s.startsWith('/')) return base + s;
  return s;
}

export function parseIqdbHtml(html) {
  const text = String(html || '');
  if (!text) return [];
  const matches = [];
  const tableRe = /<table[^>]*>([\s\S]*?)<\/table>/gi;
  let m;
  while ((m = tableRe.exec(text)) !== null) {
    const block = m[1];
    if (/Your image|No relevant matches/i.test(block)) continue;
    const kindM = /<th[^>]*>([^<]*(?:Best match|Additional match|Possible match)[^<]*)<\/th>/i.exec(block);
    const linkM = /<td[^>]+class=['"]?image['"]?[^>]*>\s*<a[^>]+href=['"]([^'"]+)['"]/i.exec(block);
    const simM = /(\d{1,3})%\s*similarity/i.exec(block);
    if (!kindM && !simM) continue;
    if (!linkM) continue;

    const postUrl = normalizeIqdbUrl(linkM[1]);
    if (!postUrl || postUrl.includes('iqdb.org/')) continue;

    const imgM = /<img[^>]+src=['"]([^'"]+)['"]/i.exec(block);
    const previewUrl = imgM ? normalizeIqdbUrl(imgM[1]) : '';
    const resM = /(\d+)\s*(?:&times;|×|x)\s*(\d+)/i.exec(block);
    const resolution = resM ? `${resM[1]}x${resM[2]}` : '';
    const confidence = simM ? Math.min(100, Number(simM[1]) || 0) : 75;
    const matchKind = kindM ? kindM[1].trim() : 'Match';

    let site = 'IQDB';
    try {
      site = new URL(postUrl).hostname.replace(/^www\./, '').split('.')[0];
      site = site.charAt(0).toUpperCase() + site.slice(1);
    } catch {}

    matches.push({
      engine: 'IQDB',
      title: `${site} (${matchKind})`,
      sourceUrl: postUrl,
      postUrl,
      previewUrl,
      resolution,
      confidence
    });
  }
  return matches.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
}

export async function searchIqdb({ imageUrl, bytes, filename, mimeType, transport, nativeUpload } = {}) {
  try {
    let res;
    if (imageUrl) {
      res = await fetchText(`https://iqdb.org/?url=${encodeURIComponent(imageUrl)}`, { transport, timeoutMs: 8000 });
    } else if (bytes?.length) {
      res = await httpMultipartUpload('https://iqdb.org/', {
        fieldName: 'file',
        bytes,
        filename: filename || 'query.png',
        mimeType: mimeType || 'image/png',
        extraFields: { MAX_FILE_SIZE: '8388608' },
        timeoutMs: 8000,
        transport,
        nativeUpload
      });
    } else {
      return [];
    }
    if (!res.ok || !res.body) return [];
    return parseIqdbHtml(res.body).slice(0, 6);
  } catch {
    return [];
  }
}

export function buildVisualEngineLinks(imageUrl = '', options = {}) {
  const clean = String(imageUrl || '').trim();
  if (!/^https?:\/\//i.test(clean)) {
    if (!options.includeFallback) return [];
    return [
      { id: 'google_lens', name: 'Google Lens', url: 'https://lens.google.com/', requiresUpload: true },
      { id: 'yandex', name: 'Yandex Images', url: 'https://yandex.com/images/', requiresUpload: true },
      { id: 'bing', name: 'Bing Visual', url: 'https://www.bing.com/visualsearch', requiresUpload: true },
      { id: 'saucenao', name: 'SauceNAO', url: 'https://saucenao.com/', requiresUpload: true },
      { id: 'ascii2d', name: 'Ascii2D', url: 'https://ascii2d.net/', requiresUpload: true },
      { id: 'iqdb', name: 'IQDB', url: 'https://iqdb.org/', requiresUpload: true },
      { id: 'tineye', name: 'TinEye', url: 'https://tineye.com/', requiresUpload: true }
    ];
  }
  const enc = encodeURIComponent(clean);
  return [
    { id: 'google_lens', name: 'Google Lens', url: `https://lens.google.com/uploadbyurl?url=${enc}` },
    { id: 'yandex', name: 'Yandex Images', url: `https://yandex.com/images/search?rpt=imageview&url=${enc}` },
    { id: 'bing', name: 'Bing Visual', url: `https://www.bing.com/images/search?view=detailv2&iss=sbi&form=SBIVSP&q=imgurl:${enc}` },
    { id: 'saucenao', name: 'SauceNAO', url: `https://saucenao.com/search.php?url=${enc}` },
    { id: 'ascii2d', name: 'Ascii2D', url: `https://ascii2d.net/search/url/${enc}` },
    { id: 'iqdb', name: 'IQDB', url: `https://iqdb.org/?url=${enc}` },
    { id: 'tineye', name: 'TinEye', url: `https://tineye.com/search?url=${enc}` }
  ];
}

export async function inspectMediaOrigin({
  bytes,
  filename = '',
  imageUrl = '',
  imageBlob = null,
  mimeType = '',
  autoUpload = true,
  onStatus = null,
  transport,
  nativeUpload
} = {}) {
  let buf = bytes instanceof Uint8Array ? bytes : (bytes ? new Uint8Array(bytes) : new Uint8Array(0));
  if (!buf.length && imageBlob?.arrayBuffer) {
    buf = new Uint8Array(await imageBlob.arrayBuffer());
  }

  const md5 = buf.length ? computeMd5Hex(buf) : '';
  const forensics = inspectExifC2pa(buf, filename);

  let effectiveUrl = String(imageUrl || '').trim();
  let ephemeralUrl = '';
  let ephemeralHost = '';
  let uploadError = '';
  let uploadAttempts = [];

  if (!effectiveUrl && buf.length && autoUpload !== false) {
    onStatus?.('Uploading ephemeral frame...');
    const up = await uploadEphemeralImage(buf, filename || 'vexzha_lens.png', mimeType || imageBlob?.type || '', {
      transport,
      nativeUpload
    });
    uploadAttempts = up.attempts || [];
    if (up.ok && up.url) {
      effectiveUrl = up.url;
      ephemeralUrl = up.url;
      ephemeralHost = up.host;
    } else {
      uploadError = up.error || 'Ephemeral upload failed';
    }
  }

  onStatus?.('Querying Booru MD5 / IQDB / trace.moe...');
  const [md5Res, animeRes, iqdbRes] = await Promise.allSettled([
    md5 ? lookupBooruMd5(md5, { transport }) : Promise.resolve([]),
    (effectiveUrl || buf.length)
      ? searchTraceMoe({ imageUrl: effectiveUrl, imageBlob, bytes: buf, filename, mimeType, transport, nativeUpload })
      : Promise.resolve([]),
    (effectiveUrl || buf.length)
      ? searchIqdb({ imageUrl: effectiveUrl, bytes: buf, filename, mimeType, transport, nativeUpload })
      : Promise.resolve([])
  ]);

  const md5Matches = md5Res.status === 'fulfilled' ? md5Res.value : [];
  const animeMatches = animeRes.status === 'fulfilled' ? animeRes.value : [];
  const iqdbMatches = iqdbRes.status === 'fulfilled' ? iqdbRes.value : [];
  const matches = [...md5Matches, ...iqdbMatches, ...animeMatches].sort((a, b) => (b.confidence || 0) - (a.confidence || 0));

  return {
    ok: true,
    md5,
    forensics,
    ephemeralUrl,
    uploadUrl: ephemeralUrl || (effectiveUrl || ''),
    ephemeralHost,
    uploadError,
    uploadAttempts,
    matches,
    directMatches: matches,
    visualEngines: buildVisualEngineLinks(effectiveUrl, { includeFallback: true })
  };
}
