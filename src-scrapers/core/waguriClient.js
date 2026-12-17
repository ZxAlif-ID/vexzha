import { fetchJson } from './httpClient.js';
import { parseUrlHost } from './normalize.js';

export const DEFAULT_WAGURI_URL = 'http://127.0.0.1:8877';
export const CLOUDFLARE_TIMEOUT_FLOOR_MS = 120000;

export class CloakWaguriClient {
  constructor(options = {}) {
    this.baseUrl = String(options.baseUrl || DEFAULT_WAGURI_URL).replace(/\/+$/, '');
    this.transport = options.transport;
    this.clearanceCache = new Map();
    this.healthTtlMs = Number(options.healthTtlMs) >= 0 ? Number(options.healthTtlMs) : 30000;
    this._healthCache = null;
  }

  setBaseUrl(url) {
    if (url) {
      this.baseUrl = String(url).replace(/\/+$/, '');
      this._healthCache = null;
    }
  }

  getCachedCookies(targetUrl) {
    const host = parseUrlHost(targetUrl);
    if (!host) return '';
    return this.clearanceCache.get(host) || '';
  }

  async health(opts = {}) {
    const now = Date.now();
    if (!opts.force && this._healthCache && (now - this._healthCache.at) < this.healthTtlMs) {
      return this._healthCache.result;
    }
    let result;
    try {
      const res = await fetchJson(`${this.baseUrl}/health`, {
        timeoutMs: opts.timeoutMs || 2500,
        transport: this.transport
      });
      result = { ok: res.ok, status: res.status, data: res.data };
    } catch (err) {
      result = { ok: false, status: 0, error: err.message || 'Cloak-Waguri unreachable' };
    }
    this._healthCache = { at: Date.now(), result };
    return result;
  }

  async poolStatus() {
    try {
      const res = await fetchJson(`${this.baseUrl}/api/pool/status`, {
        timeoutMs: 3500,
        transport: this.transport
      });
      return { ok: res.ok, data: res.data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async cacheStatus() {
    try {
      const res = await fetchJson(`${this.baseUrl}/api/cache/status`, {
        timeoutMs: 3500,
        transport: this.transport
      });
      return { ok: res.ok, data: res.data };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async solveAndFetch(targetUrl, opts = {}) {
    const timeoutMs = Math.max(opts.timeoutMs || CLOUDFLARE_TIMEOUT_FLOOR_MS, CLOUDFLARE_TIMEOUT_FLOOR_MS);
    const payload = {
      url: targetUrl,
      mode: opts.mode || 'auto',
      capture_content: opts.captureContent !== false,
      force_refresh: Boolean(opts.forceRefresh)
    };
    if (opts.fallbackType) payload.fallback_type = opts.fallbackType;
    if (opts.cascade) payload.cascade = true;

    const res = await fetchJson(`${this.baseUrl}/pipeline/run`, {
      method: 'POST',
      timeoutMs,
      transport: this.transport,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!res.ok || !res.data) {
      return {
        ok: false,
        status: res.status,
        error: res.data?.detail || res.data?.error || `Cloak-Waguri HTTP ${res.status}`
      };
    }

    const d = res.data;
    const host = parseUrlHost(targetUrl);
    if (host && d.cookies) {
      const cookieStr = Array.isArray(d.cookies)
        ? d.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
        : typeof d.cookies === 'object'
          ? Object.entries(d.cookies).map(([k, v]) => `${k}=${v}`).join('; ')
          : String(d.cookies);
      if (cookieStr) this.clearanceCache.set(host, cookieStr);
    }

    return {
      ok: d.ok !== false && d.status !== 'error',
      finalUrl: d.final_url || targetUrl,
      title: d.title || '',
      html: d.html || d.content || '',
      text: d.text || '',
      cookies: this.getCachedCookies(targetUrl),
      userAgent: d.user_agent || '',
      solver: d.solver || d.stage || 'waguri'
    };
  }
}
