import { httpRequest } from '../core/httpClient.js';
import { cleanUrl, decodeHtmlEntities } from '../core/normalize.js';

function tryDecodeBase64Url(str) {
  try {
    const norm = str.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    const decoded = typeof atob === 'function'
      ? atob(pad)
      : Buffer.from(pad, 'base64').toString('utf8');
    if (/^https?:\/\//i.test(decoded.trim())) return decoded.trim();
  } catch { /* ignore */ }
  return '';
}

function tryJsonGetCookie(headers, name) {
  const raw = headers['set-cookie'] || headers['Set-Cookie'] || '';
  const m = new RegExp(`${name}=([^;\\s]+)`).exec(raw);
  return m ? m[1] : '';
}

export async function resolveLink(rawUrl, options = {}) {
  const input = cleanUrl(rawUrl) || String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(input)) {
    return { ok: false, input: rawUrl, finalUrl: '', hops: [], error: 'Invalid URL' };
  }

  const hops = [];
  let current = input;
  const transport = options.transport;

  // Step 1: Decode base64 target query params or Boost.ink tokens immediately
  try {
    const u = new URL(current);
    for (const k of ['url', 'u', 'target', 'dest', 'destination', 'r', 'q', 'to']) {
      const val = u.searchParams.get(k);
      if (!val) continue;
      if (/^https?:\/\//i.test(val)) {
        hops.push({ step: 'query-param', url: val });
        current = val;
        break;
      }
      const b64 = tryDecodeBase64Url(val);
      if (b64) {
        hops.push({ step: 'base64-param', url: b64 });
        current = b64;
        break;
      }
    }
  } catch { /* ignore */ }

  // Step 2: Safelinku (sfl.gl / sfl.ink) clean-room XSRF session resolution
  if (/\/\/(?:sfl\.gl|sfl\.ink|safelinku\.com)\//i.test(current)) {
    const r1 = await httpRequest(current, { transport, redirect: 'manual' });
    const loc1 = r1.headers?.location || current;
    const xsrf = tryJsonGetCookie(r1.headers, 'XSRF-TOKEN');
    const sess = tryJsonGetCookie(r1.headers, 'laravel_session');
    const cookieHeader = [xsrf && `XSRF-TOKEN=${xsrf}`, sess && `laravel_session=${sess}`].filter(Boolean).join('; ');
    const slug = new URL(current).pathname.replace(/^\/+/, '');
    if (slug && cookieHeader) {
      const origin = new URL(loc1.startsWith('http') ? loc1 : current).origin;
      const goRes = await httpRequest(`${origin}/api/go`, {
        method: 'POST',
        transport,
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-XSRF-TOKEN': decodeURIComponent(xsrf || '')
        },
        body: JSON.stringify({ slug })
      });
      try {
        const parsed = JSON.parse(goRes.body || '{}');
        if (parsed.url && /^https?:\/\//i.test(parsed.url)) {
          hops.push({ step: 'safelinku-xsrf', url: parsed.url });
          current = parsed.url;
        }
      } catch { /* ignore */ }
    }
  }

  // Step 3: Follow up to 8 HTTP redirects + meta refresh / JS location
  for (let i = 0; i < 8; i++) {
    const res = await httpRequest(current, { method: 'GET', transport, redirect: 'manual', timeoutMs: 10000 });
    if (res.status >= 300 && res.status < 400 && res.headers?.location) {
      const next = new URL(res.headers.location, current).toString();
      if (next === current) break;
      hops.push({ step: `http-${res.status}`, url: next });
      current = next;
      continue;
    }
    if (res.url && res.url !== current) {
      hops.push({ step: 'resolved-url', url: res.url });
      current = res.url;
    }
    // Boost.ink / Move2Link / JS meta redirect extraction
    const b64Html = /atob\(\s*['"]([A-Za-z0-9+/=_-]{12,})['"]\s*\)/.exec(res.body || '');
    if (b64Html) {
      const decoded = tryDecodeBase64Url(b64Html[1]);
      if (decoded && decoded !== current) {
        hops.push({ step: 'js-atob', url: decoded });
        current = decoded;
        continue;
      }
    }
    const metaRef = /<meta[^>]+http-equiv=["']refresh["'][^>]+url=([^"'>;\s]+)/i.exec(res.body || '');
    if (metaRef) {
      const next = new URL(decodeHtmlEntities(metaRef[1]), current).toString();
      if (next !== current) {
        hops.push({ step: 'meta-refresh', url: next });
        current = next;
        continue;
      }
    }
    break;
  }

  const scrubbed = cleanUrl(current) || current;
  return {
    ok: true,
    input,
    finalUrl: scrubbed,
    strippedTrackers: scrubbed !== current,
    hops
  };
}
