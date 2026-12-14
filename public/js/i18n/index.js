import { LOCALES } from './locales.js';

let currentLang = 'en';

export function getLocaleList() {
  return Object.entries(LOCALES).map(([code, data]) => ({ code, name: data.name, dir: data.dir }));
}

export function setLanguage(lang) {
  currentLang = LOCALES[lang] ? lang : 'en';
  const entry = LOCALES[currentLang];
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLang;
    document.documentElement.dir = entry.dir || 'ltr';
  }
  return entry;
}

export function getLanguage() {
  return currentLang;
}

export function t(key) {
  return LOCALES[currentLang]?.[key] || LOCALES.en[key] || key;
}
