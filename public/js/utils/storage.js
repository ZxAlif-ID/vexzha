const KEYS = {
  SETTINGS: 'vexzha_settings_v1',
  HISTORY: 'vexzha_history_v1',
  GALLERY: 'vexzha_gallery_v1',
  COUNTERS: 'vexzha_counters_v1',
  COOKIES: 'vexzha_cookies_v1',
  AGE_OK: 'vexzha_age_ok'
};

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

export const DEFAULT_SETTINGS = {
  theme: 'system', // system | light | dark
  oled: false,
  palette: 'monolith',
  lang: 'en',
  filenameTemplate: '{title}_{platform}_{quality}_{num}',
  storageFolder: 'Download/Vexzha',
  maxWorkers: 3,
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

export function getSettings() {
  return { ...DEFAULT_SETTINGS, ...readJson(KEYS.SETTINGS, {}) };
}

export function saveSettings(partial) {
  const next = { ...getSettings(), ...partial };
  writeJson(KEYS.SETTINGS, next);
  return next;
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
  const next = [{ id: item.id || `gal_${Date.now()}`, favorite: false, createdAt: new Date().toISOString(), ...item }, ...list].slice(0, 400);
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
