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
    warnings: extra.warnings || [],
    ...(extra.needsCookies !== undefined ? { needsCookies: Boolean(extra.needsCookies) } : {}),
    ...(extra.engineFallback ? { engineFallback: extra.engineFallback } : {})
  };
}

export function parseHumanCount(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val || '').trim().replace(/,/g, '');
  if (!s) return 0;
  const m = /([\d.]+)\s*([kmbKMB])?/.exec(s);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return 0;
  const suffix = (m[2] || '').toLowerCase();
  if (suffix === 'k') return Math.round(n * 1e3);
  if (suffix === 'm') return Math.round(n * 1e6);
  if (suffix === 'b') return Math.round(n * 1e9);
  return Math.round(n);
}

export function parseDurationSeconds(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? Math.max(0, Math.round(val)) : 0;
  const s = String(val || '').trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s);
  const parts = s.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function resolveCookieHeader(url, source = {}) {
  if (!source) return '';
  if (typeof source === 'string') return source;
  if (source.cookieHeader) return String(source.cookieHeader);
  if (typeof source.cookies === 'string' && source.cookies) return source.cookies;
  const map = source.cookiesByDomain;
  if (map && typeof map === 'object') {
    const host = parseUrlHost(url);
    if (host) {
      if (map[host]) return String(map[host]);
      for (const [domain, val] of Object.entries(map)) {
        const cleanDom = String(domain || '').toLowerCase().replace(/^\./, '').replace(/^(www|m|mobile)\./, '');
        if (cleanDom && (host === cleanDom || host.endsWith('.' + cleanDom))) {
          return String(val || '');
        }
      }
    }
  }
  return '';
}

export function buildProfileFeedResult(fields = {}) {
  const pageSize = Math.max(1, Number(fields.pageSize) || 8);
  const page = Math.max(1, Number(fields.page) || 1);
  const rawItems = Array.isArray(fields.items) ? fields.items : [];
  const items = rawItems.map((it, idx) => ({
    id: String(it.id ?? idx),
    index: it.index ?? idx,
    url: String(it.url || '').trim(),
    title: String(it.title || `Item ${idx + 1}`).trim(),
    thumbnail: String(it.thumbnail || '').trim(),
    duration: Number(it.duration) || 0,
    mediaType: it.mediaType || it.type || 'video',
    type: it.mediaType || it.type || 'video',
    downloadUrl: String(it.downloadUrl || '').trim(),
    stats: it.stats || {},
    ...(it.ext ? { ext: it.ext } : {}),
    ...(it.headers ? { headers: it.headers } : {})
  }));
  const handle = String(fields.handle || fields.authorHandle || '').trim();
  const avatar = String(fields.avatar || fields.thumbnail || '').trim();
  const bio = String(fields.bio || fields.caption || '').trim();
  const url = String(fields.url || fields.sourceUrl || '').trim();
  const st = fields.stats || {};
  const stats = {
    followers: Number(st.followers ?? st.followerCount ?? 0) || 0,
    following: Number(st.following ?? st.followingCount ?? 0) || 0,
    likes: Number(st.likes ?? st.heartCount ?? 0) || 0,
    posts: Number(st.posts ?? st.videos ?? st.videoCount ?? st.statuses ?? items.length) || 0
  };
  return {
    ok: fields.ok !== false,
    engine: fields.engine || 'vexzha-direct',
    tier: fields.tier || 'direct',
    contentType: 'profile_feed',
    platform: fields.platform || 'Web',
    platformKey: fields.platformKey || 'generic',
    isAdult: Boolean(fields.isAdult),
    url,
    sourceUrl: url,
    title: String(fields.title || fields.author || handle || 'Creator Profile').trim(),
    author: String(fields.author || '').trim(),
    authorHandle: handle,
    handle,
    avatar,
    thumbnail: avatar,
    bio,
    caption: bio,
    stats,
    page,
    pageSize,
    hasMore: Boolean(fields.hasMore),
    nextCursor: fields.nextCursor ?? null,
    items,
    formats: Array.isArray(fields.formats) && fields.formats.length
      ? fields.formats
      : (avatar ? [{ id: 'profile_avatar', label: 'Profile Avatar (HD)', ext: 'jpg', quality: 'Original', url: avatar, hasVideo: false, hasAudio: false }] : []),
    needsCookies: Boolean(fields.needsCookies),
    engineFallback: fields.engineFallback || null,
    headers: fields.headers || {},
    warnings: Array.isArray(fields.warnings) ? fields.warnings : [],
    ...(fields.profile ? { profile: fields.profile } : {})
  };
}
