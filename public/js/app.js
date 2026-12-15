import { setLanguage, t } from './i18n/index.js';
import { getSettings } from './utils/storage.js';
import { initHomeView } from './modules/home.js';
import { initToolsView } from './modules/tools/index.js';
import { initLibraryView } from './modules/library.js';
import { initSettingsView } from './modules/settings.js';
import { createPlayerController } from './modules/player.js';
import { downloadManager } from './modules/downloadManager.js';
import { openLiveSniffer, setRecentsPrivacyHidden } from './bridge/nativeBridge.js';

const toastsEl = document.getElementById('vx-toasts');
function toast(message, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' toast--err' : ''}`;
  el.textContent = message;
  toastsEl.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

// Native <dialog closedby="any"> + JS light-dismiss + exit transition fallback
const sheet = document.getElementById('vx-sheet');
const sheetTitle = document.getElementById('vx-sheet-title');
const sheetBody = document.getElementById('vx-sheet-body');
const sheetCloseBtn = document.getElementById('vx-sheet-close');

let supportsDisplayTransitionCache;
function canTransitionDisplay() {
  if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) return false;
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransitionCache;
}

async function closeSheet() {
  if (!sheet.open) return;
  const supportsTopLayer = window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay();
  if (!supportsTopLayer) {
    sheet.setAttribute('data-closing', '');
    const anims = sheet.getAnimations({ subtree: true });
    if (anims.length) {
      await Promise.race([Promise.allSettled(anims.map((a) => a.finished)), new Promise((r) => setTimeout(r, 320))]);
    }
    sheet.removeAttribute('data-closing');
  }
  sheet.close();
}

function openSheet(title, renderFn) {
  sheetTitle.textContent = title;
  sheetBody.innerHTML = '';
  renderFn(sheetBody);
  sheet.removeAttribute('data-closing');
  if (!sheet.open) sheet.showModal();
}

sheetCloseBtn.addEventListener('click', closeSheet);
sheet.addEventListener('cancel', (e) => {
  e.preventDefault();
  closeSheet();
});
if (!('closedBy' in HTMLDialogElement.prototype)) {
  sheet.addEventListener('click', (e) => {
    if (e.target !== sheet) return;
    const rect = sheet.getBoundingClientRect();
    const inside = rect.top <= e.clientY && e.clientY <= rect.top + rect.height && rect.left <= e.clientX && e.clientX <= rect.left + rect.width;
    if (!inside) closeSheet();
  });
}

// Language & scroll-hiding topbar fallback
const settings = getSettings();
setLanguage(settings.lang);
setRecentsPrivacyHidden(Boolean(settings.recentsPrivacy));

if (!CSS.supports('container-type', 'scroll-state')) {
  const topbar = document.getElementById('vx-topbar');
  let lastY = scrollY;
  addEventListener('scroll', () => {
    const y = Math.max(0, Math.min(scrollY, document.documentElement.scrollHeight - innerHeight));
    if (y === lastY) return;
    topbar?.classList.toggle('is-hidden', y > lastY && y > topbar.offsetHeight);
    lastY = y;
  }, { passive: true });
}

function refreshI18nLabels() {
  const map = { navHome: 'home', navTools: 'tools', navLibrary: 'gallery', navSettings: 'settings' };
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = map[el.dataset.i18n];
    if (key) {
      const label = key === 'gallery' ? 'Library' : t(key);
      el.textContent = label.charAt(0).toUpperCase() + label.slice(1);
    }
  });
}

// View Routing via View Transitions API
const dockTabs = [...document.querySelectorAll('.dock-tab')];
const panels = [...document.querySelectorAll('.view-panel')];
const thumbIntake = document.getElementById('vx-thumb-intake');
let activeTab = 'home';

function applyTabDom(tabName) {
  activeTab = tabName;
  dockTabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tabName)));
  panels.forEach((p) => { p.hidden = p.dataset.view !== tabName; });
  if (thumbIntake) thumbIntake.hidden = tabName !== 'home';
  const activePanel = panels.find((p) => p.dataset.view === tabName);
  activePanel?.focus({ preventScroll: true });
}

function switchTab(tabName) {
  if (tabName === activeTab) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!document.startViewTransition || reduced) {
    applyTabDom(tabName);
    return;
  }
  document.startViewTransition(() => applyTabDom(tabName));
}

let homeApi;
let toolsApi;
let libraryApi;

const player = createPlayerController({
  toast,
  onFindOrigin: (info) => {
    switchTab('tools');
    toolsApi?.openTool('origin-lens', info);
  }
});

homeApi = initHomeView(document.getElementById('view-home'), openSheet, toast, {
  onOpenTool: (toolId, prefill = '') => {
    switchTab('tools');
    toolsApi?.openTool(toolId, prefill);
  }
});

toolsApi = initToolsView(document.getElementById('view-tools'), openSheet, toast, {
  onExtractUrl: (url) => {
    closeSheet();
    switchTab('home');
    const inp = document.getElementById('vx-thumb-url');
    if (inp) inp.value = url;
    homeApi?.extractUrl(url);
  }
});

libraryApi = initLibraryView(document.getElementById('view-library'), openSheet, toast, {
  onPlayItem: (item) => player.open(item),
  onExtractUrl: (url) => {
    switchTab('home');
    const inp = document.getElementById('vx-thumb-url');
    if (inp) inp.value = url;
    homeApi?.extractUrl(url);
  }
});

initSettingsView(document.getElementById('view-settings'), openSheet, toast, {
  closeSheet,
  onLocaleChanged: refreshI18nLabels
});

dockTabs.forEach((btn) => btn.addEventListener('click', () => {
  switchTab(btn.dataset.tab);
  if (btn.dataset.tab === 'library') libraryApi?.refresh();
}));

document.getElementById('btn-top-lens').addEventListener('click', () => {
  switchTab('tools');
  toolsApi?.openTool('origin-lens');
});

document.getElementById('btn-top-sniffer').addEventListener('click', async () => {
  const res = await openLiveSniffer('https://');
  if (res?.webFallback) {
    switchTab('tools');
    toolsApi?.openTool('media-sniffer');
  }
});

// Live Transfer Progress Strip above Dock
const queueStrip = document.getElementById('vx-queue-strip');
const queueLabel = document.getElementById('vx-queue-label');
const queuePct = document.getElementById('vx-queue-pct');
const queueFill = document.getElementById('vx-queue-fill');

downloadManager.subscribe((snap) => {
  queueStrip.hidden = snap.activeCount === 0;
  const pct = Math.max(0, Math.min(100, Math.round(snap.avgPct || 0)));
  queueLabel.textContent = `${snap.activeCount} active transfer${snap.activeCount > 1 ? 's' : ''}`;
  queuePct.textContent = `${pct}%`;
  queueFill.style.transform = `scaleX(${Math.max(0.04, pct / 100)})`;
});

queueStrip.addEventListener('click', () => {
  switchTab('library');
  libraryApi?.openQueue();
});

// Deep-link / iOS Shortcuts URL (?url= or vexzha://extract?url=)
function handleDeepLink() {
  const qUrl = new URLSearchParams(window.location.search).get('url');
  if (qUrl && /^https?:\/\//i.test(qUrl)) {
    const inp = document.getElementById('vx-thumb-url');
    if (inp) inp.value = qUrl;
    switchTab('home');
    homeApi?.extractUrl(qUrl);
  }
}

window.addEventListener('vexzhaSharedUrl', (ev) => {
  const shared = ev.detail?.url;
  if (shared) {
    const inp = document.getElementById('vx-thumb-url');
    if (inp) inp.value = shared;
    switchTab('home');
    homeApi?.extractUrl(shared);
  }
});

window.addEventListener('storage', (ev) => {
  if (ev.key === 'vexzha_settings_v1') {
    const next = getSettings();
    document.documentElement.setAttribute('data-theme', next.theme || 'system');
    document.documentElement.setAttribute('data-palette', next.palette || 'monolith');
    document.documentElement.setAttribute('data-oled', String(Boolean(next.oled)));
  }
});

refreshI18nLabels();
handleDeepLink();
