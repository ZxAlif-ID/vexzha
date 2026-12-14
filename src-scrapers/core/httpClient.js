export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const MOBILE_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export function isWafChallenge(status, headers = {}, body = '') {
  const lower = String(body || '').slice(0, 16000).toLowerCase();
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

export async function httpRequest(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const timeoutMs = options.timeoutMs || 15000;
  const headers = {
    'User-Agent': options.mobile ? MOBILE_USER_AGENT : DEFAULT_USER_AGENT,
    'Accept-Language': 'en-US,en;q=0.9',
    ...(options.headers || {})
  };

  if (typeof options.transport === 'function') {
    return options.transport(url, { method, headers, body: options.body, timeoutMs, redirect: options.redirect });
  }

  // Capacitor Android native OkHttp bridge (bypasses WebView CORS)
  if (typeof globalThis !== 'undefined' && globalThis.VexzhaNative && typeof globalThis.VexzhaNative.httpRequest === 'function') {
    const res = await globalThis.VexzhaNative.httpRequest({
      url,
      method,
      headers,
      body: options.body || null,
      timeoutMs,
      followRedirects: options.redirect !== 'manual'
    });
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      url: res.finalUrl || url,
      headers: res.headers || {},
      body: res.body || ''
    };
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
  try {
    data = JSON.parse(res.body);
  } catch {
    data = null;
  }
  return { ...res, data };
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
