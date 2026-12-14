import { fetchJson } from './httpClient.js';

export const DEFAULT_COMPANION_URL = 'http://127.0.0.1:9090';

export class CompanionClient {
  constructor(options = {}) {
    this.baseUrl = String(options.baseUrl || DEFAULT_COMPANION_URL).replace(/\/+$/, '');
    this.transport = options.transport;
  }

  setBaseUrl(url) {
    if (url) this.baseUrl = String(url).replace(/\/+$/, '');
  }

  async health() {
    try {
      const res = await fetchJson(`${this.baseUrl}/health`, {
        timeoutMs: 3000,
        transport: this.transport
      });
      return { ok: res.ok, data: res.data };
    } catch (err) {
      return { ok: false, error: err.message || 'Companion unreachable' };
    }
  }

  async extract(url, opts = {}) {
    const res = await fetchJson(`${this.baseUrl}/api/extract`, {
      method: 'POST',
      timeoutMs: opts.timeoutMs || 30000,
      transport: this.transport,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, allow_adult: Boolean(opts.allowAdult) })
    });
    if (!res.ok || !res.data || !res.data.ok) {
      return {
        ok: false,
        error: res.data?.error || `Companion HTTP ${res.status}`
      };
    }
    return res.data;
  }

  async startDownload(payload) {
    return fetchJson(`${this.baseUrl}/api/download`, {
      method: 'POST',
      timeoutMs: 15000,
      transport: this.transport,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  sseUrl(taskId) {
    return `${this.baseUrl}/api/stream/${encodeURIComponent(taskId)}`;
  }

  fileUrl(taskId) {
    return `${this.baseUrl}/api/file/${encodeURIComponent(taskId)}`;
  }
}
