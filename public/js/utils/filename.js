const RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

export function sanitizeSegment(raw, fallback = 'media') {
  let s = String(raw || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\.\.+/g, '_')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/_+/g, '_')
    .trim()
    .replace(/^[. _]+|[. _]+$/g, '');

  if (!s || RESERVED_NAMES.has(s.toUpperCase())) {
    s = fallback;
  }
  return s.slice(0, 96);
}

export function sanitizeExtension(ext, fallback = 'mp4') {
  const clean = String(ext || fallback).toLowerCase().replace(/[^a-z0-9]/g, '');
  return clean || fallback;
}

export function formatFilename(template, meta = {}, counter = 1) {
  const tpl = String(template || '{platform}_{title}_{quality}_{num}');
  const now = meta.now instanceof Date ? meta.now : new Date();
  const date = now.toISOString().slice(0, 10);
  const time = now.toTimeString().slice(0, 8).replace(/:/g, '');

  const tokens = {
    platform: sanitizeSegment(meta.platformKey || meta.platform || 'web', 'web'),
    creator: sanitizeSegment(meta.authorHandle || meta.author || 'creator', 'creator'),
    title: sanitizeSegment(meta.title || 'media', 'media'),
    quality: sanitizeSegment(meta.quality || 'best', 'best'),
    date,
    time,
    num: String(counter).padStart(3, '0')
  };

  let base = tpl.replace(/\{(platform|creator|title|quality|date|time|num)\}/gi, (_, k) => tokens[k.toLowerCase()] || '');
  base = sanitizeSegment(base, `vexzha_${tokens.num}`);
  const ext = sanitizeExtension(meta.ext, 'mp4');
  return `${base}.${ext}`;
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = n;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
