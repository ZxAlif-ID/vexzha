const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'gclid', 'igshid', 'igsh', 'si', 'feature', 'pp', 'ref_src', 'ref_url',
  'spm', 'spm_id_from', 'from_spmid', 'vd_source', 'share_source', 'is_copy_url'
]);

const PRESERVED_PARAMS = new Set([
  'xsec_token', 'xsec_source', 'p', 'surl', 'pwd', 'v', 'list', 'viewkey', 't'
]);

export function cleanUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return '';
  let normalized = input;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(normalized)) {
    normalized = 'https://' + normalized;
  }
  try {
    const u = new URL(normalized);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    for (const key of [...u.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (PRESERVED_PARAMS.has(lower)) continue;
      if (TRACKING_PARAMS.has(lower) || lower.startsWith('utm_')) {
        u.searchParams.delete(key);
      }
    }
    return u.toString();
  } catch {
    return '';
  }
}

export function parseUrlHost(rawUrl) {
  try {
    const u = new URL(cleanUrl(rawUrl) || rawUrl);
    return u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  } catch {
    return '';
  }
}

export function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

export function extractBalancedJson(source, markerRegex) {
  const text = String(source || '');
  const m = markerRegex.exec(text);
  if (!m) return null;
  let idx = text.indexOf('{', m.index + m[0].length - 1);
  if (idx === -1) idx = text.indexOf('[', m.index + m[0].length - 1);
  if (idx === -1) return null;

  const openCh = text[idx];
  const closeCh = openCh === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = idx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        const raw = text.slice(idx, i + 1);
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function buildMediaResult(fields = {}) {
  const items = Array.isArray(fields.items) ? fields.items : [];
  const formats = Array.isArray(fields.formats) ? fields.formats : [];
  return {
    ok: fields.ok !== false,
    engine: fields.engine || 'vexzha-direct',
    tier: fields.tier || 'direct',
    platform: fields.platform || 'Web',
    platformKey: fields.platformKey || 'generic',
    contentType: fields.contentType || (items.length > 1 ? 'carousel' : 'video'),
    isAdult: Boolean(fields.isAdult),
    title: String(fields.title || 'Untitled Media').trim(),
    author: String(fields.author || '').trim(),
    authorHandle: String(fields.authorHandle || '').trim(),
    caption: String(fields.caption || '').trim(),
    publishedAt: String(fields.publishedAt || '').trim(),
    thumbnail: String(fields.thumbnail || items[0]?.thumbnail || items[0]?.url || '').trim(),
    duration: Number(fields.duration) || 0,
    stats: fields.stats || {},
    poll: fields.poll || null,
    headers: fields.headers || {},
    items,
    formats,
    sourceUrl: String(fields.sourceUrl || '').trim(),
    warnings: Array.isArray(fields.warnings) ? fields.warnings : [],
    ...(fields.profile ? { profile: fields.profile } : {})
  };
}

export function buildErrorResult(sourceUrl, error, extra = {}) {
  return {
    ok: false,
    engine: extra.engine || 'vexzha-direct',
    tier: extra.tier || 'direct',
    platform: extra.platform || 'Unknown',
    platformKey: extra.platformKey || 'generic',
    contentType: 'error',
    isAdult: Boolean(extra.isAdult),
    code: extra.code || 'EXTRACT_FAILED',
    error: String(error || 'Extraction failed'),
    sourceUrl: String(sourceUrl || ''),
    items: [],
    formats: [],
    warnings: extra.warnings || []
  };
}
