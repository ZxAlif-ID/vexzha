import { fetchJson } from '../core/httpClient.js';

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
          resolution: `${p.image_width || ''}x${p.image_height || ''}`,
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
          resolution: `${p.width || ''}x${p.height || ''}`,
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
          resolution: `${p.file?.width || ''}x${p.file?.height || ''}`,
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

export async function searchTraceMoe({ imageUrl, imageBlob, transport } = {}) {
  const endpoint = imageUrl
    ? `https://api.trace.moe/search?anilistInfo&url=${encodeURIComponent(imageUrl)}`
    : 'https://api.trace.moe/search?anilistInfo';

  const res = imageUrl
    ? await fetchJson(endpoint, { transport, timeoutMs: 12000 })
    : await (async () => {
        const form = new FormData();
        form.append('image', imageBlob);
        return fetchJson(endpoint, { method: 'POST', body: form, transport, timeoutMs: 15000 });
      })();

  if (!res.ok || !Array.isArray(res.data?.result)) return [];
  return res.data.result.slice(0, 6).map((r) => ({
    engine: 'trace.moe',
    title: r.anilist?.title?.romaji || r.anilist?.title?.english || r.filename || 'Anime Scene',
    episode: r.episode || '',
    atSec: Math.round(r.from || 0),
    confidence: Math.round((r.similarity || 0) * 100),
    postUrl: r.anilist?.id ? `https://anilist.co/anime/${r.anilist.id}` : '',
    previewUrl: r.image || '',
    videoPreviewUrl: r.video || ''
  }));
}

export function buildVisualEngineLinks(imageUrl = '') {
  const enc = encodeURIComponent(imageUrl || '');
  return [
    { id: 'google_lens', name: 'Google Lens', url: imageUrl ? `https://lens.google.com/uploadbyurl?url=${enc}` : 'https://lens.google.com/' },
    { id: 'yandex', name: 'Yandex Images', url: imageUrl ? `https://yandex.com/images/search?rpt=imageview&url=${enc}` : 'https://yandex.com/images/' },
    { id: 'saucenao', name: 'SauceNAO', url: imageUrl ? `https://saucenao.com/search.php?url=${enc}` : 'https://saucenao.com/' },
    { id: 'ascii2d', name: 'Ascii2D', url: imageUrl ? `https://ascii2d.net/search/url/${enc}` : 'https://ascii2d.net/' },
    { id: 'iqdb', name: 'IQDB', url: imageUrl ? `https://iqdb.org/?url=${enc}` : 'https://iqdb.org/' },
    { id: 'tineye', name: 'TinEye', url: imageUrl ? `https://tineye.com/search?url=${enc}` : 'https://tineye.com/' }
  ];
}

export async function inspectMediaOrigin({ bytes, filename = '', imageUrl = '', imageBlob = null, transport } = {}) {
  const md5 = bytes?.length ? computeMd5Hex(bytes) : '';
  const forensics = inspectExifC2pa(bytes || new Uint8Array(0), filename);
  const [md5Matches, animeMatches] = await Promise.all([
    md5 ? lookupBooruMd5(md5, { transport }) : Promise.resolve([]),
    (imageUrl || imageBlob) ? searchTraceMoe({ imageUrl, imageBlob, transport }) : Promise.resolve([])
  ]);

  const matches = [...md5Matches, ...animeMatches].sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
  return {
    ok: true,
    md5,
    forensics,
    matches,
    visualEngines: buildVisualEngineLinks(imageUrl)
  };
}
