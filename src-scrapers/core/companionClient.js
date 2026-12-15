import { fetchJson } from './httpClient.js';

export const DEFAULT_COMPANION_URL = 'http://127.0.0.1:9090';

function readSessionPin() {
  try {
    return globalThis.sessionStorage?.getItem('vexzha_access_pin') || '';
  } catch {
    return '';
  }
}

export class CompanionClient {
  constructor(options = {}) {
    this.baseUrl = String(options.baseUrl || DEFAULT_COMPANION_URL).replace(/\/+$/, '');
    this.transport = options.transport;
    this.pin = String(options.pin ?? readSessionPin()).trim();
  }

  setBaseUrl(url) {
    if (url) this.baseUrl = String(url).replace(/\/+$/, '');
  }

  setPin(pin) {
    this.pin = String(pin || '').trim();
  }

  _authHeaders(extra = {}) {
    const h = { ...extra };
    if (this.pin) h['X-Vexzha-Pin'] = this.pin;
    return h;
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
      headers: this._authHeaders({ 'Content-Type': 'application/json' }),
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
      headers: this._authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload)
    });
  }

  sseUrl(taskId) {
    const q = this.pin ? `?pin=${encodeURIComponent(this.pin)}` : '';
    return `${this.baseUrl}/api/stream/${encodeURIComponent(taskId)}${q}`;
  }

  fileUrl(taskId) {
    const q = this.pin ? `?pin=${encodeURIComponent(this.pin)}` : '';
    return `${this.baseUrl}/api/file/${encodeURIComponent(taskId)}${q}`;
  }
}
