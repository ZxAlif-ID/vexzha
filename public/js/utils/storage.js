const KEYS = {
  SETTINGS: 'vexzha_settings_v1',
  HISTORY: 'vexzha_history_v1',
  GALLERY: 'vexzha_gallery_v1',
  QUEUE: 'vexzha_queue_v1',
  COUNTERS: 'vexzha_counters_v1',
  COOKIES: 'vexzha_cookies_v1',
  AGE_OK: 'vexzha_age_ok'
};

export const APP_VERSION = '0.3.0';

export const MINERAL_PALETTES = [
  { id: 'monolith', name: 'Monolith' },
  { id: 'pure-ink', name: 'Pure Ink' },
  { id: 'matcha', name: 'Matcha' },
  { id: 'lily-dusk', name: 'Lily Dusk' },
  { id: 'clay', name: 'Clay' },
  { id: 'cobalt', name: 'Cobalt' },
  { id: 'sakura', name: 'Sakura' },
  { id: 'amber', name: 'Amber' }
];

export const CORNER_STYLES = [
  { id: 'rounded', label: 'Rounded', radiusPx: 26 },
  { id: 'balanced', label: 'Balanced', radiusPx: 18 },
  { id: 'crisp', label: 'Crisp', radiusPx: 12 }
];

export const ACCENT_INTENSITIES = [
  { value: 0.72, label: 'Soft 0.72x' },
  { value: 1.0, label: 'Standard 1.0x' },
  { value: 1.28, label: 'Vibrant 1.28x' },
  { value: 1.55, label: 'Bold 1.55x' }
];

export const NAV_LABEL_MODES = [
  { id: 'always', label: 'Always' },
  { id: 'selected', label: 'Selected Only' },
  { id: 'never', label: 'Hidden' }
];

export const DEFAULT_SETTINGS = {
  theme: 'system', // system | light | dark
  oled: false,
  palette: 'monolith',
  cornerStyle: 'rounded', // rounded (26) | balanced (18) | crisp (12)
  accentIntensity: 1.0, // 0.72 | 1.0 | 1.28 | 1.55
  navScale: 1.0, // 0.78..1.05
  navLabelMode: 'always', // always | selected | never
  reducedTransparency: false,
  lang: 'en',
  filenameTemplate: '{title}_{platform}_{quality}_{num}',
  storageSubdir: 'Download/Vexzha',
  storageTreeUri: '',
  storageFolder: 'Download/Vexzha',
  maxWorkers: 3,
  wifiOnly: false,
  confirmCellular: true,
  rememberConfigure: false,
  defaultEmbedSubs: false,
  defaultEmbedThumb: true,
  defaultUseAria2: true,
  autoClipboard: true,
  saveToPhotos: true,
  recentsPrivacy: true,
  stripTrackers: true,
  ipv4Only: false,
  autoUpdateCheck: false,
  waguriEnabled: false,
  waguriUrl: 'http://127.0.0.1:8877',
  companionUrl: '',
  companionPin: '',
  showAdult: false,
  lockScope: 'none', // none | all | gallery | history | adult
  density: '2x' // 2x | 3x | 4x | list
};

function readJson(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {}
}

function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...raw };
  s.maxWorkers = Math.max(1, Math.min(8, Number(s.maxWorkers) || 3));
  s.navScale = Math.max(0.78, Math.min(1.05, Number(s.navScale) || 1.0));
  const allowedIntensity = [0.72, 1.0, 1.28, 1.55];
  const ai = Number(s.accentIntensity);
  s.accentIntensity = allowedIntensity.includes(ai) ? ai : 1.0;
  if (!['rounded', 'balanced', 'crisp'].includes(s.cornerStyle)) s.cornerStyle = 'rounded';
  if (!['always', 'selected', 'never'].includes(s.navLabelMode)) s.navLabelMode = 'always';

  // Separate SAF tree URI from relative storageSubdir
  if (typeof s.storageFolder === 'string' && s.storageFolder.startsWith('content://')) {
    if (!s.storageTreeUri) s.storageTreeUri = s.storageFolder;
    s.storageFolder = s.storageSubdir && !s.storageSubdir.startsWith('content://')
      ? s.storageSubdir
      : 'Download/Vexzha';
  }
  if (!s.storageSubdir || s.storageSubdir.startsWith('content://')) {
    s.storageSubdir = s.storageFolder && !s.storageFolder.startsWith('content://')
      ? s.storageFolder
      : 'Download/Vexzha';
  }
  s.storageFolder = s.storageSubdir;
  return s;
}

export function getSettings() {
  return normalizeSettings(readJson(KEYS.SETTINGS, {}));
}

export function saveSettings(partial) {
  const merged = { ...getSettings(), ...partial };
  if (partial && 'storageSubdir' in partial && !('storageFolder' in partial)) {
    merged.storageFolder = partial.storageSubdir;
  } else if (partial && 'storageFolder' in partial && !('storageSubdir' in partial)) {
    if (String(partial.storageFolder).startsWith('content://')) {
      if (!('storageTreeUri' in partial)) merged.storageTreeUri = partial.storageFolder;
      merged.storageFolder = merged.storageSubdir || 'Download/Vexzha';
    } else {
      merged.storageSubdir = partial.storageFolder;
    }
  }
  const next = normalizeSettings(merged);
  writeJson(KEYS.SETTINGS, next);
  return next;
}

export function getPersistedQueue() {
  const raw = readJson(KEYS.QUEUE, []);
  return Array.isArray(raw) ? raw : [];
}

export function savePersistedQueue(tasks) {
  const list = Array.isArray(tasks) ? tasks.slice(0, 200) : [];
  writeJson(KEYS.QUEUE, list);
  return list;
}

export function isAgeConfirmed() {
  try {
    return globalThis.localStorage?.getItem(KEYS.AGE_OK) === '1';
  } catch {
    return false;
  }
}

export function setAgeConfirmed(flag) {
  try {
    if (flag) globalThis.localStorage?.setItem(KEYS.AGE_OK, '1');
    else globalThis.localStorage?.removeItem(KEYS.AGE_OK);
  } catch {}
}

export function getHistory() {
  return readJson(KEYS.HISTORY, []);
}

export function addHistoryEntry(entry) {
  const list = getHistory();
  const next = [{ id: entry.id || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, favorite: false, unread: true, createdAt: new Date().toISOString(), ...entry }, ...list].slice(0, 500);
  writeJson(KEYS.HISTORY, next);
  return next;
}

export function updateHistoryList(list) {
  writeJson(KEYS.HISTORY, list.slice(0, 500));
}

export function getGalleryItems() {
  return readJson(KEYS.GALLERY, []);
}

export function addGalleryItem(item) {
  const list = getGalleryItems();
  const next = [{ id: item.id || `gal_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, favorite: false, createdAt: new Date().toISOString(), ...item }, ...list].slice(0, 400);
  writeJson(KEYS.GALLERY, next);
  return next;
}

export function updateGalleryList(list) {
  writeJson(KEYS.GALLERY, list.slice(0, 400));
}

export function removeGalleryItem(id) {
  const next = getGalleryItems().filter((x) => x.id !== id);
  writeJson(KEYS.GALLERY, next);
  return next;
}

export function nextPlatformCounter(platformKey) {
  const map = readJson(KEYS.COUNTERS, {});
  const next = (Number(map[platformKey]) || 0) + 1;
  map[platformKey] = next;
  writeJson(KEYS.COUNTERS, map);
  return next;
}

export function getCookiesMap() {
  return readJson(KEYS.COOKIES, {});
}

export function setDomainCookie(domain, cookieStr) {
  const clean = String(domain || '').toLowerCase().replace(/^www\./, '').trim();
  if (!clean) return;
  const map = getCookiesMap();
  if (cookieStr) map[clean] = String(cookieStr).trim();
  else delete map[clean];
  writeJson(KEYS.COOKIES, map);
}

export function removeDomainCookie(domain) {
  const clean = String(domain || '').toLowerCase().replace(/^www\./, '').trim();
  const map = getCookiesMap();
  delete map[clean];
  writeJson(KEYS.COOKIES, map);
}

export function saveNetscapeCookies(text) {
  const map = getCookiesMap();
  const lines = String(text || '').split(/\r?\n/);
  let count = 0;
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length >= 7) {
      const domain = parts[0].replace(/^\./, '').toLowerCase();
      const pair = `${parts[5]}=${parts[6]}`;
      map[domain] = map[domain] ? `${map[domain]}; ${pair}` : pair;
      count++;
    }
  }
  writeJson(KEYS.COOKIES, map);
  return count;
}

export function getCookiesForUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    const map = getCookiesMap();
    for (const [domain, val] of Object.entries(map)) {
      if (host === domain || host.endsWith('.' + domain)) return val;
    }
  } catch {}
  return '';
}
