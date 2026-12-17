import { DEFAULT_USER_AGENT, MOBILE_USER_AGENT } from './httpClient.js';

const ACCEPT_NO_AVIF = 'image/webp,image/jpeg,image/png,*/*;q=0.8';

function extractHost(rawUrl) {
  try {
    return new URL(String(rawUrl || '').trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function matchesHost(host, suffixes) {
  return suffixes.some((s) => host === s || host.endsWith('.' + s));
}

export function getImageProxyHeaders(imageUrl, pageUrl = '') {
  const host = extractHost(imageUrl);
  const headers = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: ACCEPT_NO_AVIF
  };

  if (!host) return headers;

  // Google/YouTube image CDNs reject or 403 when Referer/Origin are attached
  if (matchesHost(host, ['ytimg.com', 'ggpht.com', 'googleusercontent.com', 'gstatic.com'])) {
    return headers;
  }

  // Pixiv requires pixiv.net Referer, never Origin
  if (matchesHost(host, ['pximg.net', 'pixiv.net'])) {
    return {
      ...headers,
      Referer: 'https://www.pixiv.net/'
    };
  }

  // Mobile-UA social CDNs, strictly NO Origin
  if (matchesHost(host, ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokv.com', 'ibytedtos.com', 'byteoversea.com'])) {
    return {
      'User-Agent': MOBILE_USER_AGENT,
      Accept: ACCEPT_NO_AVIF,
      Referer: 'https://www.tiktok.com/'
    };
  }

  if (matchesHost(host, ['fbcdn.net', 'cdninstagram.com', 'pbs.twimg.com', 'redd.it', 'redditmedia.com'])) {
    return {
      'User-Agent': MOBILE_USER_AGENT,
      Accept: ACCEPT_NO_AVIF
    };
  }

  if (matchesHost(host, ['hdslb.com', 'bilivideo.com'])) {
    return {
      ...headers,
      Referer: 'https://www.bilibili.com/'
    };
  }

  if (matchesHost(host, ['sinaimg.cn', 'weibocdn.com'])) {
    return {
      'User-Agent': MOBILE_USER_AGENT,
      Accept: ACCEPT_NO_AVIF,
      Referer: 'https://weibo.com/'
    };
  }

  if (matchesHost(host, ['xhscdn.com', 'xiaohongshu.com'])) {
    return {
      'User-Agent': MOBILE_USER_AGENT,
      Accept: ACCEPT_NO_AVIF,
      Referer: 'https://www.xiaohongshu.com/'
    };
  }

  if (pageUrl) {
    try {
      const pu = new URL(pageUrl);
      const pageHost = pu.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
      const imgHost = host.replace(/^(www|m|mobile|cdn|img|i|p\d+)\./, '');
      if (pageHost && imgHost && (pageHost === imgHost || imgHost.endsWith('.' + pageHost))) {
        return {
          ...headers,
          Referer: `${pu.origin}/`
        };
      }
    } catch {}
  }

  return headers;
}

function toByteArray(firstBytes) {
  if (!firstBytes) return null;
  if (firstBytes instanceof Uint8Array) return firstBytes;
  if (firstBytes instanceof ArrayBuffer) return new Uint8Array(firstBytes);
  if (Array.isArray(firstBytes)) return new Uint8Array(firstBytes);
  if (typeof firstBytes === 'string') {
    const out = new Uint8Array(Math.min(firstBytes.length, 64));
    for (let i = 0; i < out.length; i++) out[i] = firstBytes.charCodeAt(i) & 0xff;
    return out;
  }
  return null;
}

function isTextOrHtmlBytes(bytes) {
  if (!bytes || !bytes.length) return false;
  let sample = '';
  const limit = Math.min(bytes.length, 128);
  for (let i = 0; i < limit; i++) {
    sample += String.fromCharCode(bytes[i]);
  }
  const trimmed = sample.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    trimmed.startsWith('<script') ||
    trimmed.startsWith('<title') ||
    trimmed.startsWith('<?xml') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('access denied') ||
    trimmed.startsWith('403 forbidden') ||
    trimmed.startsWith('404 not found')
  );
}

function hasBinaryImageMagic(bytes) {
  if (!bytes || bytes.length < 4) return false;
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
  // BMP
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return true;
  // ICO
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) return true;
  // WEBP (RIFF....WEBP)
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return true;
  }
  // HEIF/AVIF ftyp box
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (brand === 'avif' || brand === 'avis' || brand === 'heic' || brand === 'heif' || brand === 'mif1') {
      return true;
    }
  }
  return false;
}

const REJECTED_MIME_PREFIXES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'application/json',
  'text/xml',
  'application/xml',
  'application/javascript',
  'text/javascript',
  'text/css'
];

export function isValidImageContentType(contentType = '', firstBytes = null) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (ct && REJECTED_MIME_PREFIXES.some((p) => ct === p || ct.startsWith(p))) {
    return false;
  }

  const bytes = toByteArray(firstBytes);
  if (bytes && bytes.length > 0) {
    if (ct === 'image/svg+xml') {
      let s = '';
      for (let i = 0; i < Math.min(bytes.length, 256); i++) s += String.fromCharCode(bytes[i]);
      const low = s.trimStart().toLowerCase();
      if (low.startsWith('<!doctype html') || low.startsWith('<html')) return false;
      return low.includes('<svg');
    }
    if (isTextOrHtmlBytes(bytes)) {
      return false;
    }
    if (hasBinaryImageMagic(bytes)) {
      return true;
    }
  }

  if (ct.startsWith('image/')) {
    return true;
  }

  return false;
}
