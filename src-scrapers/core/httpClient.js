import { resolveCookieHeader } from './normalize.js';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export const MOBILE_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36';

export function isWafChallenge(status, headers = {}, body = '') {
  const lower = String(body || '').slice(0, 20000).toLowerCase();
  const h = Object.fromEntries(
    Object.entries(headers || {}).map(([k, v]) => [String(k).toLowerCase(), String(v).toLowerCase()])
  );

  if (h['cf-mitigated'] === 'challenge') return 'cloudflare';
  if (status === 403 || status === 503 || status === 429) {
    if (lower.includes('just a moment') || lower.includes('_cf_chl_opt') || lower.includes('cf-browser-verification')) {
      return 'cloudflare';
    }
    if (lower.includes('challenges.cloudflare.com/turnstile')) return 'turnstile';
    if (lower.includes('datadome') || h['x-datadome']) return 'datadome';
    if (lower.includes('perimeterx') || lower.includes('_pxhd')) return 'perimeterx';
    if (lower.includes('slardarwaf') || lower.includes('verifycenter')) return 'slardar';
    if (lower.includes('access denied') && lower.includes('akamai')) return 'akamai';
    if (status === 403 || status === 503) return 'waf_block';
  }
  if (lower.includes('just a moment...') && lower.includes('cloudflare')) return 'cloudflare';
  if (lower.includes('slardarwaf')) return 'slardar';
  return '';
}

export function sniffMediaType(bytes, contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (bytes && bytes.length >= 12) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      return { ext: 'png', mime: 'image/png', kind: 'image' };
    }
    // JPEG: FF D8 FF
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
      return { ext: 'jpg', mime: 'image/jpeg', kind: 'image' };
    }
    // WEBP: RIFF....WEBP
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
        b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
      return { ext: 'webp', mime: 'image/webp', kind: 'image' };
    }
    // GIF: GIF87a / GIF89a
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
      return { ext: 'gif', mime: 'image/gif', kind: 'image' };
    }
    // PDF: %PDF-
    if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) {
      return { ext: 'pdf', mime: 'application/pdf', kind: 'pdf' };
    }
    // ISO Base Media (MP4 / M4A / MOV): ....ftyp
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
      if (ct.startsWith('audio/')) return { ext: 'm4a', mime: 'audio/mp4', kind: 'audio' };
      return { ext: 'mp4', mime: 'video/mp4', kind: 'video' };
    }
    // EBML (WebM / MKV): 1A 45 DF A3
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
      return { ext: 'webm', mime: ct.startsWith('audio/') ? 'audio/webm' : 'video/webm', kind: ct.startsWith('audio/') ? 'audio' : 'video' };
    }
    // ID3 / MP3
    if ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) {
      return { ext: 'mp3', mime: 'audio/mpeg', kind: 'audio' };
    }
    // OGG / Opus
    if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) {
      return { ext: 'ogg', mime: 'audio/ogg', kind: 'audio' };
    }
  }
  if (ct.includes('image/png')) return { ext: 'png', mime: 'image/png', kind: 'image' };
  if (ct.includes('image/webp')) return { ext: 'webp', mime: 'image/webp', kind: 'image' };
  if (ct.includes('image/gif')) return { ext: 'gif', mime: 'image/gif', kind: 'image' };
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return { ext: 'jpg', mime: 'image/jpeg', kind: 'image' };
  if (ct.includes('application/pdf')) return { ext: 'pdf', mime: 'application/pdf', kind: 'pdf' };
  if (ct.includes('audio/mpeg')) return { ext: 'mp3', mime: 'audio/mpeg', kind: 'audio' };
  if (ct.includes('audio/mp4') || ct.includes('audio/aac')) return { ext: 'm4a', mime: 'audio/mp4', kind: 'audio' };
  if (ct.includes('video/webm')) return { ext: 'webm', mime: 'video/webm', kind: 'video' };
  if (ct.includes('video/mp4')) return { ext: 'mp4', mime: 'video/mp4', kind: 'video' };
  if (ct.includes('mpegurl')) return { ext: 'm3u8', mime: 'application/vnd.apple.mpegurl', kind: 'video' };
  return null;
}

export async function httpRequest(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const timeoutMs = options.timeoutMs || 15000;
  const resolvedCookie = resolveCookieHeader(url, options);
  const rawHeaders = {
    'User-Agent': options.mobile ? MOBILE_USER_AGENT : DEFAULT_USER_AGENT,
    'Accept-Language': 'en-US,en;q=0.9',
    ...(resolvedCookie ? { Cookie: resolvedCookie } : {}),
    ...(options.headers || {})
  };
  const headers = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (v !== undefined && v !== null && String(v) !== '') {
      headers[k] = String(v);
    }
  }

  if (typeof options.transport === 'function') {
    try {
      return await options.transport(url, { method, headers, body: options.body, timeoutMs, redirect: options.redirect });
    } catch (err) {
      return {
        ok: false,
        status: 0,
        url,
        headers: {},
        body: '',
        error: err?.message || 'Transport error'
      };
    }
  }

  // Capacitor Android native OkHttp bridge (bypasses WebView CORS & shares host CookieJar)
  const androidNative = typeof globalThis !== 'undefined' && globalThis.VexzhaNative?.httpRequest
    ? globalThis.VexzhaNative
    : globalThis.Capacitor?.Plugins?.VexzhaNative;
  if (androidNative && typeof androidNative.httpRequest === 'function') {
    try {
      const res = await androidNative.httpRequest({
        url,
        method,
        headers,
        body: options.body || null,
        timeoutMs,
        followRedirects: options.redirect !== 'manual'
      });
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status || 0,
        url: res.finalUrl || url,
        headers: res.headers || {},
        body: res.body || '',
        error: res.error || ''
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        url,
        headers: {},
        body: '',
        error: err?.message || 'Native HTTP failed'
      };
    }
  }

  // Capacitor iOS native URLSession bridge via CapacitorHttp
  const capHttp = typeof globalThis !== 'undefined' && globalThis.Capacitor?.Plugins?.CapacitorHttp;
  if (capHttp && typeof capHttp.request === 'function' && globalThis.Capacitor?.isNativePlatform?.()) {
    try {
      const res = await capHttp.request({
        url,
        method,
        headers,
        data: options.body || undefined,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        disableRedirects: options.redirect === 'manual'
      });
      const bodyStr = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '');
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status || 0,
        url: res.url || url,
        headers: res.headers || {},
        body: bodyStr
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        url,
        headers: {},
        body: '',
        error: err?.message || 'iOS CapacitorHttp failed'
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method,
      headers,
      body: options.body,
      redirect: options.redirect || 'follow',
      signal: controller.signal
    });
    const outHeaders = {};
    resp.headers.forEach((v, k) => {
      outHeaders[k.toLowerCase()] = v;
    });
    const body = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      url: resp.url || url,
      headers: outHeaders,
      body
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url,
      headers: {},
      body: '',
      error: err?.name === 'AbortError' ? `Request timed out after ${timeoutMs}ms` : (err?.message || 'Network request failed')
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(url, options = {}) {
  return httpRequest(url, options);
}

export async function fetchJson(url, options = {}) {
  const res = await httpRequest(url, {
    ...options,
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...(options.headers || {})
    }
  });
  let data = null;
  if (res.body) {
    try {
      data = JSON.parse(res.body);
    } catch {
      data = null;
    }
  }
  return { ...res, data };
}

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const chunkSize = 0x8000;
  let bin = '';
  for (let i = 0; i < arr.length; i += chunkSize) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunkSize));
  }
  if (typeof btoa === 'function') return btoa(bin);
  if (typeof Buffer !== 'undefined') return Buffer.from(arr).toString('base64');
  throw new Error('Base64 encoder unavailable');
}

export async function httpMultipartUpload(endpoint, options = {}) {
  const fieldName = options.fieldName || 'file';
  const filename = options.filename || 'upload.bin';
  const mimeType = options.mimeType || 'application/octet-stream';
  const extraFields = options.extraFields || {};
  const timeoutMs = options.timeoutMs || 30000;
  const bytes = options.bytes instanceof Uint8Array ? options.bytes : new Uint8Array(options.bytes || []);
  const base64Data = options.base64Data || (bytes.length ? bytesToBase64(bytes) : '');
  const headers = {
    'User-Agent': options.mobile ? MOBILE_USER_AGENT : DEFAULT_USER_AGENT,
    ...(options.headers || {})
  };

  if (typeof options.nativeUpload === 'function') {
    return options.nativeUpload({
      endpoint,
      fieldName,
      base64Data,
      bytes,
      filename,
      mimeType,
      extraFields,
      headers,
      timeoutMs
    });
  }

  if (typeof options.transport === 'function') {
    try {
      return await options.transport(endpoint, {
        method: 'POST',
        headers,
        multipart: { fieldName, filename, mimeType, extraFields, bytes },
        timeoutMs
      });
    } catch (err) {
      return { ok: false, status: 0, url: endpoint, headers: {}, body: '', error: err?.message || 'Multipart transport error' };
    }
  }

  const androidNative = typeof globalThis !== 'undefined' && globalThis.VexzhaNative?.httpMultipartUpload
    ? globalThis.VexzhaNative
    : globalThis.Capacitor?.Plugins?.VexzhaNative;
  if (androidNative && typeof androidNative.httpMultipartUpload === 'function') {
    try {
      const res = await androidNative.httpMultipartUpload({
        endpoint,
        fieldName,
        base64Data,
        filename,
        mimeType,
        extraFields,
        headers,
        timeoutMs
      });
      return {
        ok: Boolean(res.ok ?? (res.status >= 200 && res.status < 300)),
        status: res.status || 0,
        url: res.finalUrl || endpoint,
        headers: res.headers || {},
        body: res.body || '',
        error: res.error || ''
      };
    } catch (err) {
      return { ok: false, status: 0, url: endpoint, headers: {}, body: '', error: err?.message || 'Native multipart upload failed' };
    }
  }

  const iosBridge = typeof globalThis !== 'undefined' ? globalThis.VexzhaIOSBridge : null;
  if (iosBridge && typeof iosBridge.httpMultipartUpload === 'function') {
    try {
      const res = await iosBridge.httpMultipartUpload({
        endpoint,
        fieldName,
        base64Data,
        filename,
        mimeType,
        extraFields,
        headers,
        timeoutMs
      });
      return {
        ok: Boolean(res.ok ?? (res.status >= 200 && res.status < 300)),
        status: res.status || 0,
        url: res.finalUrl || endpoint,
        headers: res.headers || {},
        body: res.body || '',
        error: res.error || ''
      };
    } catch (err) {
      return { ok: false, status: 0, url: endpoint, headers: {}, body: '', error: err?.message || 'iOS multipart upload failed' };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const form = new FormData();
    for (const [k, v] of Object.entries(extraFields)) {
      if (v !== undefined && v !== null) form.append(k, String(v));
    }
    form.append(fieldName, new Blob([bytes], { type: mimeType }), filename);

    const fetchHeaders = { ...headers };
    delete fetchHeaders['Content-Type'];
    delete fetchHeaders['content-type'];
    if (typeof window !== 'undefined') {
      // Browsers forbid setting User-Agent on fetch()
      delete fetchHeaders['User-Agent'];
    }

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: fetchHeaders,
      body: form,
      signal: controller.signal
    });
    const outHeaders = {};
    resp.headers.forEach((v, k) => {
      outHeaders[k.toLowerCase()] = v;
    });
    const body = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      url: resp.url || endpoint,
      headers: outHeaders,
      body
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url: endpoint,
      headers: {},
      body: '',
      error: err?.name === 'AbortError' ? `Upload timed out after ${timeoutMs}ms` : (err?.message || 'Multipart upload failed')
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveRedirects(url, options = {}) {
  const res = await httpRequest(url, {
    method: 'GET',
    timeoutMs: options.timeoutMs || 10000,
    transport: options.transport,
    headers: options.headers
  });
  return res.url || url;
}
