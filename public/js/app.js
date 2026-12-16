import { setLanguage, t } from './i18n/index.js';
import { escapeHtml, formatBytes } from './utils/filename.js';
import { getSettings } from './utils/storage.js';
import { initHomeView } from './modules/home.js';
import { initToolsView } from './modules/tools/index.js';
import { initLibraryView } from './modules/library.js';
import { initSettingsView } from './modules/settings.js';
import { createPlayerController } from './modules/player.js';
import { downloadManager } from './modules/downloadManager.js';
import { openLiveSniffer, openSavedFile, setRecentsPrivacyHidden, shareSavedFile, syncSafeAreaInsets, triggerHaptic } from './bridge/nativeBridge.js';

const toastsEl = document.getElementById('vx-toasts');
function toast(message, kind = 'info', opts = {}) {
  const el = document.createElement('div');
  const hasRich = Boolean(opts.subtitle || (opts.actions && opts.actions.length));
  el.className = `toast${kind === 'error' ? ' toast--err' : ''}${hasRich ? ' toast--card' : ''}`;

  if (!hasRich) {
    el.textContent = message;
  } else {
    el.innerHTML = `
      <div class="toast-head">
        <strong>${escapeHtml(message)}</strong>
        <button type="button" class="toast-x" aria-label="Dismiss">&times;</button>
      </div>
      ${opts.subtitle ? `<div class="toast-sub mono">${escapeHtml(opts.subtitle)}</div>` : ''}
      ${opts.actions?.length ? `
        <div class="toast-actions">
          ${opts.actions.map((a, idx) => `<button type="button" class="btn btn--sm ${a.primary ? 'btn--primary' : ''}" data-tact="${idx}">${escapeHtml(a.label)}</button>`).join('')}
        </div>
      ` : ''}
    `;
    el.querySelector('.toast-x')?.addEventListener('click', () => el.remove());
    el.querySelectorAll('[data-tact]').forEach((b) => {
      b.addEventListener('click', () => {
        const act = opts.actions[Number(b.dataset.tact)];
        el.remove();
        act?.onClick?.();
      });
    });
  }

  toastsEl.appendChild(el);
  const ttl = opts.durationMs || (hasRich ? 6400 : 3400);
  setTimeout(() => el.remove(), ttl);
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

// Language, safe-area insets & scroll-hiding topbar fallback
const settings = getSettings();
setLanguage(settings.lang);
setRecentsPrivacyHidden(Boolean(settings.recentsPrivacy));
syncSafeAreaInsets();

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
  const map = { navHome: 'navHome', navTools: 'navTools', navLibrary: 'navLibrary', navSettings: 'navSettings' };
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = map[el.dataset.i18n];
    if (key) {
      const label = key === 'navLibrary' ? (t('navLibrary') !== 'navLibrary' ? t('navLibrary') : 'Library') : t(key);
      el.textContent = label;
    }
  });
}

const bottomZoneEl = document.querySelector('.bottom-zone');
function updateDockClearance() {
  if (!bottomZoneEl) return;
  const h = Math.ceil(bottomZoneEl.getBoundingClientRect().height);
  if (h > 0) document.documentElement.style.setProperty('--vx-dock-h', `${h}px`);
}
if (typeof ResizeObserver !== 'undefined' && bottomZoneEl) {
  new ResizeObserver(updateDockClearance).observe(bottomZoneEl);
}

// View Routing via View Transitions API
const dockTabs = [...document.querySelectorAll('.dock-tab')];
const panels = [...document.querySelectorAll('.view-panel')];
const thumbIntake = document.getElementById('vx-thumb-intake');
const libBadge = document.getElementById('vx-lib-badge');
let activeTab = 'home';

function setLibraryBadge(visible) {
  if (libBadge) libBadge.hidden = !visible;
}

function applyTabDom(tabName) {
  activeTab = tabName;
  dockTabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tabName)));
  panels.forEach((p) => { p.hidden = p.dataset.view !== tabName; });
  if (thumbIntake) thumbIntake.hidden = tabName !== 'home';
  if (tabName === 'library') setLibraryBadge(false);
  const activePanel = panels.find((p) => p.dataset.view === tabName);
  activePanel?.focus({ preventScroll: true });
  requestAnimationFrame(updateDockClearance);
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
let settingsApi;

const player = createPlayerController({
  toast,
  onFindOrigin: (info) => {
    switchTab('tools');
    toolsApi?.openTool('origin-lens', info);
  }
});

homeApi = initHomeView(document.getElementById('view-home'), openSheet, toast, {
  closeSheet,
  onOpenTool: (toolId, prefill = '') => {
    switchTab('tools');
    toolsApi?.openTool(toolId, prefill);
  },
  onOpenLibrary: () => {
    switchTab('library');
    libraryApi?.refresh();
  },
  onOpenDomains: () => {
    settingsApi?.openDomainsCatalog?.();
  }
});

toolsApi = initToolsView(document.getElementById('view-tools'), openSheet, toast, {
  closeSheet,
  onExtractUrl: (url) => {
    closeSheet();
    switchTab('home');
    const inp = document.getElementById('vx-thumb-url');
    if (inp) inp.value = url;
    homeApi?.extractUrl(url);
  }
});

libraryApi = initLibraryView(document.getElementById('view-library'), openSheet, toast, {
  closeSheet,
  onPlayItem: (item) => player.open(item),
  onExtractUrl: (url) => {
    switchTab('home');
    const inp = document.getElementById('vx-thumb-url');
    if (inp) inp.value = url;
    homeApi?.extractUrl(url);
  }
});

settingsApi = initSettingsView(document.getElementById('view-settings'), openSheet, toast, {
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
  if (res?.ok && res?.streamUrl) {
    const inp = document.getElementById('vx-thumb-url');
    if (inp) inp.value = res.streamUrl;
    switchTab('home');
    homeApi?.extractUrl(res.streamUrl);
    return;
  }
  if (res?.webFallback) {
    switchTab('tools');
    toolsApi?.openTool('media-sniffer');
  }
});

// Live Transfer Progress Strip + Completion Notifications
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

downloadManager.onEvent(({ type, task }) => {
  if (type === 'done') {
    triggerHaptic('heavy');
    if (activeTab !== 'library') setLibraryBadge(true);
    const sizeText = task.total ? ` (${formatBytes(task.total)})` : '';
    const locText = task.displayPath || task.filename;
    const actions = [];
    if (task.uri) {
      actions.push({ label: 'Open', primary: true, onClick: () => openSavedFile(task.uri, task.mime || '*/*') });
      actions.push({ label: 'Share', onClick: () => shareSavedFile(task.uri, task.mime || '*/*', task.filename) });
    }
    actions.push({ label: 'Library', primary: !task.uri, onClick: () => { switchTab('library'); libraryApi?.refresh(); } });
    toast(`Saved ${task.filename}${sizeText}`, 'info', {
      subtitle: `Location: ${locText}`,
      actions,
      durationMs: 6500
    });
    homeApi?.notifyDownloadComplete?.(task);
    libraryApi?.refresh?.();
  } else if (type === 'error') {
    toast(`Download failed: ${task.error || task.filename}`, 'error', {
      subtitle: task.filename,
      actions: [{ label: 'Retry', primary: true, onClick: () => downloadManager.retryTask(task.id) }],
      durationMs: 5500
    });
  }
});

queueStrip.addEventListener('click', () => {
  switchTab('library');
  libraryApi?.openQueue();
});

// Live Clipboard & Safe-Area Refresh on App Resume / Window Focus
const refreshOnResume = () => {
  syncSafeAreaInsets();
  homeApi?.peekClipboard?.();
};
window.addEventListener('resize', () => syncSafeAreaInsets(), { passive: true });
window.addEventListener('vexzhaWindowFocus', refreshOnResume);
window.addEventListener('focus', refreshOnResume);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshOnResume();
});
globalThis.Capacitor?.Plugins?.App?.addListener?.('appStateChange', ({ isActive }) => {
  if (isActive) {
    setTimeout(refreshOnResume, 140);
  }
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
