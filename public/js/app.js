import { setLanguage, t } from './i18n/index.js';
import { escapeHtml, formatBytes } from './utils/filename.js';
import { getSettings, saveSettings } from './utils/storage.js';
import { iconSvg } from './utils/icons.js';
import { initHomeView } from './modules/home.js';
import { initToolsView } from './modules/tools/index.js';
import { initLibraryView } from './modules/library.js';
import { applyResolvedAppearance, initSettingsView } from './modules/settings.js';
import { createPlayerController } from './modules/player.js';
import { ACTIVE_STATES, downloadManager, formatErrorReport, isRetryableReason } from './modules/downloadManager.js';
import {
  getNetworkStatus,
  isWebPreviewSimulator,
  onNetworkStatusChange,
  openSavedFile,
  setRecentsPrivacyHidden,
  shareSavedFile,
  syncSafeAreaInsets,
  triggerHaptic,
  writeClipboardText
} from './bridge/nativeBridge.js';
import {
  SIM_PRESETS,
  getSimulatorState,
  onSimChange,
  setSimulatedDuplicateOnDisk,
  setSimulatedNetwork,
  simMediaToolAction,
  simSimulateAppKill,
  simTriggerNotifCancelAll
} from './bridge/nativeSimulator.js';

const toastsEl = document.getElementById('vx-toasts');
function toast(message, kind = 'info', opts = {}) {
  while (toastsEl.children.length >= 2) {
    toastsEl.firstElementChild?.remove();
  }

  const el = document.createElement('div');
  const hasRich = Boolean(opts.subtitle || (opts.actions && opts.actions.length));
  el.className = `toast${kind === 'error' ? ' toast--err' : ''}${hasRich ? ' toast--card' : ''}`;

  if (!hasRich) {
    el.innerHTML = `
      <span class="toast-msg">${escapeHtml(message)}</span>
      <button type="button" class="toast-x" aria-label="Dismiss">&times;</button>
    `;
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
    el.querySelectorAll('[data-tact]').forEach((b) => {
      b.addEventListener('click', () => {
        const act = opts.actions[Number(b.dataset.tact)];
        el.remove();
        act?.onClick?.();
      });
    });
  }
  el.querySelector('.toast-x')?.addEventListener('click', () => el.remove());

  toastsEl.appendChild(el);
  const ttl = opts.durationMs || (hasRich ? 6400 : 3400);
  setTimeout(() => el.remove(), ttl);
}

// Native <dialog closedby="any"> + Touch-Drag Dismiss on .sheet-handle
const sheet = document.getElementById('vx-sheet');
const sheetTitle = document.getElementById('vx-sheet-title');
const sheetBody = document.getElementById('vx-sheet-body');
const sheetCloseBtn = document.getElementById('vx-sheet-close');
const sheetHandle = document.getElementById('vx-sheet-handle');
let activeSheetOnClose = null;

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
  const cb = activeSheetOnClose;
  activeSheetOnClose = null;
  sheet.style.transform = '';
  const supportsTopLayer = window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay();
  if (!supportsTopLayer) {
    sheet.setAttribute('data-closing', '');
    const anims = sheet.getAnimations({ subtree: true });
    if (anims.length) {
      await Promise.race([Promise.allSettled(anims.map((a) => a.finished)), new Promise((r) => setTimeout(r, 260))]);
    }
    sheet.removeAttribute('data-closing');
  }
  sheet.close();
  cb?.();
}

function openSheet(title, renderFn, opts = {}) {
  activeSheetOnClose = typeof opts.onClose === 'function' ? opts.onClose : null;
  sheetTitle.textContent = title;
  sheetBody.innerHTML = '';
  sheet.style.transform = '';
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

if (sheetHandle) {
  let dragStartY = 0;
  let dragging = false;
  sheetHandle.addEventListener('pointerdown', (e) => {
    dragging = true;
    dragStartY = e.clientY;
    sheet.style.transition = 'none';
    sheetHandle.setPointerCapture?.(e.pointerId);
  });
  sheetHandle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dy = Math.max(0, e.clientY - dragStartY);
    sheet.style.transform = `translateY(${dy}px)`;
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    const dy = Math.max(0, e.clientY - dragStartY);
    sheet.style.transition = '';
    if (dy > 72) {
      closeSheet();
    } else {
      sheet.style.transform = '';
    }
  };
  sheetHandle.addEventListener('pointerup', endDrag);
  sheetHandle.addEventListener('pointercancel', endDrag);
}

// TopAppBar, Status Pill & Theme Toggle
const topTitleEl = document.getElementById('vx-topbar-title');
const topThemeBtn = document.getElementById('vx-btn-theme-toggle');
const statusPill = document.getElementById('vx-status-pill');
const statusLabel = document.getElementById('vx-status-label');

function syncThemeToggleIcon() {
  if (!topThemeBtn) return;
  const resolved = document.documentElement.getAttribute('data-resolved-theme') || 'light';
  topThemeBtn.innerHTML = iconSvg(resolved === 'dark' ? 'sun' : 'moon', 17);
}
syncThemeToggleIcon();

async function refreshNetworkStatusPill(st) {
  const cur = st || await getNetworkStatus();
  if (!statusPill || !statusLabel) return;
  if (!cur.connected) {
    statusPill.dataset.net = 'offline';
    statusLabel.textContent = 'Offline';
  } else if (cur.connectionType === 'cellular') {
    statusPill.dataset.net = 'cellular';
    statusLabel.textContent = 'Cellular';
  } else {
    statusPill.dataset.net = 'wifi';
    statusLabel.textContent = isWebPreviewSimulator() ? 'Sim Ready' : 'Wi-Fi';
  }
}
refreshNetworkStatusPill();
onNetworkStatusChange(refreshNetworkStatusPill);

topThemeBtn?.addEventListener('click', () => {
  const curResolved = document.documentElement.getAttribute('data-resolved-theme') || 'light';
  const nextTheme = curResolved === 'dark' ? 'light' : 'dark';
  saveSettings({ theme: nextTheme });
  applyResolvedAppearance(getSettings());
  syncThemeToggleIcon();
  triggerHaptic('light');
});

const settings = getSettings();
setLanguage(settings.lang);
setRecentsPrivacyHidden(Boolean(settings.recentsPrivacy));
syncSafeAreaInsets();

function syncKeyboardViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const kbPx = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
  const isOpen = kbPx > 80;
  document.documentElement.style.setProperty('--kb-h', isOpen ? `${kbPx}px` : '0px');
  document.documentElement.classList.toggle('kb-open', isOpen);
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncKeyboardViewport, { passive: true });
  window.visualViewport.addEventListener('scroll', syncKeyboardViewport, { passive: true });
  syncKeyboardViewport();
}

const darkMedia = window.matchMedia?.('(prefers-color-scheme: dark)');
darkMedia?.addEventListener?.('change', () => {
  applyResolvedAppearance(getSettings());
  syncThemeToggleIcon();
});

function refreshI18nLabels() {
  const map = { navHome: 'navHome', navTools: 'navTools', navLibrary: 'navLibrary', navSettings: 'navSettings' };
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = map[el.dataset.i18n];
    if (key) {
      const label = key === 'navLibrary' ? (t('navLibrary') !== 'navLibrary' ? t('navLibrary') : 'Library') : t(key);
      el.textContent = label;
    }
  });
  updateTopbarTitle(activeTab);
  positionCapsuleAt(Math.max(0, TAB_ORDER.indexOf(activeTab)), false);
}

const bottomZoneEl = document.querySelector('.bottom-zone');
function updateDockClearance() {
  if (!bottomZoneEl) return;
  const rect = bottomZoneEl.getBoundingClientRect();
  const h = Math.ceil(rect.height);
  const clearance = Math.ceil(Math.max(h + 8, window.innerHeight - rect.top));
  if (h > 0) document.documentElement.style.setProperty('--vx-dock-h', `${h}px`);
  if (clearance > 0) document.documentElement.style.setProperty('--vx-dock-clear', `${clearance}px`);
}
if (typeof ResizeObserver !== 'undefined' && bottomZoneEl) {
  new ResizeObserver(updateDockClearance).observe(bottomZoneEl);
}
window.addEventListener('resize', updateDockClearance, { passive: true });
requestAnimationFrame(updateDockClearance);

// === Lily Station Liquid Glass FloatingPillNavBar (Single Capsule + Tap & Pointer Drag) ===
const navEl = document.getElementById('vx-bottom-nav');
const capsuleEl = document.getElementById('vx-nav-capsule');
const dockTabs = [...document.querySelectorAll('.dock-tab')];
const panels = [...document.querySelectorAll('.view-panel')];
const libBadge = document.getElementById('vx-lib-badge');
const TAB_ORDER = ['home', 'tools', 'library', 'settings'];
const tabHistory = [];
let activeTab = 'home';

function updateTopbarTitle(tabName) {
  if (!topTitleEl) return;
  const titles = {
    home: 'Vexzha',
    tools: t('navTools') || 'Tools',
    library: t('navLibrary') || 'Library',
    settings: t('navSettings') || 'Settings'
  };
  topTitleEl.textContent = titles[tabName] || 'Vexzha';
}

function setLibraryBadge(visible) {
  if (libBadge) libBadge.hidden = !visible;
}

function positionCapsuleAt(pos, isDragging = false) {
  if (!capsuleEl || !navEl) return;
  const maxIdx = Math.max(1, dockTabs.length - 1);
  const clamped = Math.max(0, Math.min(maxIdx, pos));
  const distFromWhole = Math.min(
    Math.abs(clamped - Math.floor(clamped)),
    Math.abs(Math.ceil(clamped) - clamped)
  ) * 2;
  const stretch = Math.min(0.34, distFromWhole * 0.24 + (isDragging ? 0.14 : 0));
  const scaleX = 1 + stretch;
  const scaleY = 1 - stretch * 0.18;

  // Percentage offset relative to capsule's own 1-slot width: 100% per slot (mirrored in RTL)
  const dirSign = document.documentElement?.dir === 'rtl' ? -1 : 1;
  capsuleEl.style.transform = `translate3d(${(dirSign * clamped * 100).toFixed(2)}%, 0, 0) scaleX(${scaleX.toFixed(3)}) scaleY(${scaleY.toFixed(3)})`;

  dockTabs.forEach((btn, idx) => {
    const prox = Math.max(0, Math.min(1, 1 - Math.abs(clamped - idx)));
    const svg = btn.querySelector('svg');
    if (svg) svg.style.transform = `scale(${(1 + 0.08 * prox).toFixed(3)})`;
  });
}

function applyTabDom(tabName) {
  activeTab = tabName;
  const idx = Math.max(0, TAB_ORDER.indexOf(tabName));
  dockTabs.forEach((b) => {
    const active = b.dataset.tab === tabName;
    b.setAttribute('aria-selected', String(active));
    b.classList.toggle('is-active', active);
  });
  positionCapsuleAt(idx, false);
  panels.forEach((p) => { p.hidden = p.dataset.view !== tabName; });
  updateTopbarTitle(tabName);
  if (tabName === 'library') setLibraryBadge(false);
  if (tabName === 'settings') settingsApi?.refreshEngineStatus?.();
  updateDownloadBubble();
  const activePanel = panels.find((p) => p.dataset.view === tabName);
  activePanel?.focus({ preventScroll: true });
  requestAnimationFrame(updateDockClearance);
}

function switchTab(tabName, { pushHistory = true } = {}) {
  if (!TAB_ORDER.includes(tabName)) return;
  if (tabName === activeTab) return;
  if (settingsApi?.hasDraftChanges?.() && tabName !== 'settings') {
    settingsApi.discardDraft();
  }
  if (pushHistory && activeTab) {
    tabHistory.push(activeTab);
    if (tabHistory.length > 12) tabHistory.shift();
  }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!document.startViewTransition || reduced) {
    applyTabDom(tabName);
    return;
  }
  try {
    const vt = document.startViewTransition(() => applyTabDom(tabName));
    vt?.ready?.catch(() => {});
    vt?.finished?.catch(() => {});
    vt?.updateCallbackDone?.catch(() => {});
  } catch {
    applyTabDom(tabName);
  }
}

// Pointer drag & velocity snap on FloatingPillNavBar (8px slop so normal clicks & TalkBack work)
if (navEl) {
  let ptrId = null;
  let startX = 0;
  let startPos = 0;
  let curPos = 0;
  let dragging = false;
  let lastSlot = 0;
  let lastMoveX = 0;
  let lastMoveTime = 0;
  let velocityX = 0;

  navEl.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    ptrId = e.pointerId;
    startX = e.clientX;
    lastMoveX = e.clientX;
    lastMoveTime = performance.now();
    velocityX = 0;
    startPos = Math.max(0, TAB_ORDER.indexOf(activeTab));
    curPos = startPos;
    lastSlot = startPos;
    dragging = false;
  });

  navEl.addEventListener('pointermove', (e) => {
    if (ptrId === null || e.pointerId !== ptrId) return;
    const dx = e.clientX - startX;
    if (!dragging) {
      if (Math.abs(dx) < 8) return;
      dragging = true;
      navEl.classList.add('is-dragging');
      navEl.setPointerCapture?.(e.pointerId);
    }
    const innerRect = navEl.querySelector('.bottom-nav-inner')?.getBoundingClientRect() || navEl.getBoundingClientRect();
    const slotW = Math.max(24, innerRect.width / TAB_ORDER.length);
    const now = performance.now();
    const dt = Math.max(1, now - lastMoveTime);
    const dirSign = document.documentElement?.dir === 'rtl' ? -1 : 1;
    velocityX = ((dirSign * (e.clientX - lastMoveX)) / slotW) / (dt / 1000);
    lastMoveX = e.clientX;
    lastMoveTime = now;

    curPos = Math.max(0, Math.min(TAB_ORDER.length - 1, startPos + (dirSign * dx) / slotW));
    positionCapsuleAt(curPos, true);

    const nearestSlot = Math.round(curPos);
    if (nearestSlot !== lastSlot) {
      lastSlot = nearestSlot;
      triggerHaptic('selection');
    }
  });

  const finishDrag = (e) => {
    if (ptrId === null || (e.pointerId !== undefined && e.pointerId !== ptrId)) return;
    const wasDragging = dragging;
    ptrId = null;
    dragging = false;
    navEl.classList.remove('is-dragging');
    if (wasDragging) {
      const projected = curPos + velocityX * 0.15;
      const targetIdx = Math.max(0, Math.min(TAB_ORDER.length - 1, Math.round(projected)));
      const targetTab = TAB_ORDER[targetIdx];
      positionCapsuleAt(targetIdx, false);
      if (targetTab !== activeTab) {
        switchTab(targetTab);
        if (targetTab === 'library') libraryApi?.refresh();
      }
      // Suppress trailing click event after drag
      const suppressClick = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      navEl.addEventListener('click', suppressClick, { capture: true, once: true });
      setTimeout(() => navEl.removeEventListener('click', suppressClick, { capture: true }), 40);
    }
  };

  navEl.addEventListener('pointerup', finishDrag);
  navEl.addEventListener('pointercancel', finishDrag);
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
  },
  onOpenCookies: () => {
    settingsApi?.openCookiesManager?.();
  }
});

toolsApi = initToolsView(document.getElementById('view-tools'), openSheet, toast, {
  closeSheet,
  onExtractUrl: (url) => {
    closeSheet();
    switchTab('home');
    homeApi?.setUrl?.(url);
    homeApi?.extractUrl(url);
  }
});

libraryApi = initLibraryView(document.getElementById('view-library'), openSheet, toast, {
  closeSheet,
  onPlayItem: (item) => player.open(item),
  onExtractUrl: (url) => {
    switchTab('home');
    homeApi?.setUrl?.(url);
    homeApi?.extractUrl(url);
  }
});

settingsApi = initSettingsView(document.getElementById('view-settings'), openSheet, toast, {
  closeSheet,
  isSheetOpen: () => sheet.open,
  onLocaleChanged: refreshI18nLabels,
  onDraftChange: () => requestAnimationFrame(updateDockClearance)
});

dockTabs.forEach((btn) => btn.addEventListener('click', () => {
  switchTab(btn.dataset.tab);
  if (btn.dataset.tab === 'library') libraryApi?.refresh();
}));

// === Mori-style Floating DownloadBubble (44x44 SVG Progress Ring + Count Badge + Dropup) ===
const bubbleWrap = document.getElementById('vx-dl-bubble-wrap');
const bubbleBtn = document.getElementById('vx-dl-bubble-btn');
const bubbleDropup = document.getElementById('vx-dl-bubble-dropup');
const bubbleRing = document.getElementById('vx-dl-bubble-ring');
const bubbleCount = document.getElementById('vx-dl-bubble-count');
let bubbleOpen = false;
let bubbleGraceUntil = 0;
let bubbleGraceTimer = null;
const BUBBLE_CIRC = 106.81;

function updateDownloadBubble(snap = downloadManager.getSnapshot()) {
  if (!bubbleWrap) return;
  const relevant = snap.tasks.filter((t) => !t.isPlaylistParent).slice(0, 6);
  const activeCount = snap.activeCount;
  const inGrace = Date.now() < bubbleGraceUntil && relevant.length > 0;
  const shouldHide = activeTab === 'library' || (!activeCount && !bubbleOpen && !inGrace);
  bubbleWrap.hidden = shouldHide;
  if (shouldHide) {
    bubbleOpen = false;
    if (bubbleDropup) bubbleDropup.hidden = true;
    return;
  }
  const pct = Math.max(0, Math.min(100, Math.round(snap.avgPct || 0)));
  if (bubbleRing) {
    const offset = activeCount ? BUBBLE_CIRC * (1 - pct / 100) : 0;
    bubbleRing.style.strokeDashoffset = offset.toFixed(2);
  }
  if (bubbleCount) {
    bubbleCount.textContent = String(activeCount || relevant.length);
  }
  if (bubbleDropup && bubbleOpen) {
    bubbleDropup.innerHTML = `
      <div class="row-between">
        <strong style="font-size:0.8rem;">Transfers (${activeCount} active)</strong>
        <button type="button" class="btn btn--sm" id="bub-open-q">Queue</button>
      </div>
      ${relevant.map((tk) => `
        <div class="hairline-row" style="padding:6px 4px;">
          <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
            <span style="font-size:0.78rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(tk.title || tk.filename)}</span>
            <span class="tiny mono">${escapeHtml(tk.state)}${ACTIVE_STATES.has(tk.state) ? ` · ${tk.percent || 0}%` : ''}</span>
          </div>
          ${ACTIVE_STATES.has(tk.state)
            ? `<button type="button" class="btn btn--sm" data-bub-cancel="${escapeHtml(tk.id)}">Stop</button>`
            : (tk.state === 'completed' && tk.uri
              ? `<button type="button" class="btn btn--sm" data-bub-open="${escapeHtml(tk.id)}">Open</button>`
              : `<button type="button" class="btn btn--sm" data-bub-retry="${escapeHtml(tk.id)}">Retry</button>`)
          }
        </div>
      `).join('')}
    `;
    bubbleDropup.querySelector('#bub-open-q')?.addEventListener('click', () => {
      bubbleOpen = false;
      bubbleDropup.hidden = true;
      switchTab('library');
      libraryApi?.openQueue();
    });
    bubbleDropup.querySelectorAll('[data-bub-cancel]').forEach((b) => {
      b.addEventListener('click', () => downloadManager.cancelTask(b.dataset.bubCancel, 'user_cancel'));
    });
    bubbleDropup.querySelectorAll('[data-bub-retry]').forEach((b) => {
      b.addEventListener('click', () => downloadManager.retryTask(b.dataset.bubRetry, { manual: true }));
    });
    bubbleDropup.querySelectorAll('[data-bub-open]').forEach((b) => {
      b.addEventListener('click', () => {
        const tk = downloadManager.tasks.find((x) => x.id === b.dataset.bubOpen);
        if (tk?.uri) openSavedFile(tk.uri, tk.mime || '*/*');
      });
    });
  }
}

bubbleBtn?.addEventListener('click', () => {
  bubbleOpen = !bubbleOpen;
  if (bubbleDropup) bubbleDropup.hidden = !bubbleOpen;
  bubbleBtn.setAttribute('aria-expanded', String(bubbleOpen));
  updateDownloadBubble();
});

downloadManager.subscribe((snap) => {
  updateDownloadBubble(snap);
});

downloadManager.onEvent(({ type, task }) => {
  if (type === 'done') {
    bubbleGraceUntil = Date.now() + 2800;
    clearTimeout(bubbleGraceTimer);
    bubbleGraceTimer = setTimeout(() => updateDownloadBubble(), 2900);
    updateDownloadBubble();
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
  } else if (type === 'cellular_confirm') {
    toast(`Cellular network active for ${task.filename}`, 'info', {
      subtitle: 'Approve mobile data transfer or wait for Wi-Fi.',
      actions: [
        { label: 'Use Cellular', primary: true, onClick: () => downloadManager.approveCellular(task.id) },
        { label: 'Queue', onClick: () => { switchTab('library'); libraryApi?.openQueue(); } }
      ],
      durationMs: 7000
    });
  } else if (type === 'canceled') {
    if (task.reason === 'notif_cancel') {
      toast(`Stopped from notification: ${task.filename}`, 'info', {
        subtitle: 'Auto-retry suppressed (notif_cancel).'
      });
    }
    libraryApi?.refresh?.();
  } else if (type === 'error') {
    const actions = [];
    if (isRetryableReason(task.reason)) {
      actions.push({ label: 'Retry', primary: true, onClick: () => downloadManager.retryTask(task.id, { manual: true }) });
    }
    actions.push({
      label: 'Copy Error',
      onClick: async () => {
        const ok = await writeClipboardText(formatErrorReport(task));
        toast(ok ? 'Redacted error report copied.' : 'Clipboard unavailable.');
      }
    });
    toast(`Download failed: ${task.error || task.filename}`, 'error', {
      subtitle: `${task.filename}${task.reason ? ` (${task.reason})` : ''}`,
      actions,
      durationMs: 6500
    });
    libraryApi?.refresh?.();
  }
});

// === Interactive Browser Preview Simulator Drawer (Strictly inactive in Capacitor Native) ===
function openSimulatorDrawer() {
  if (!isWebPreviewSimulator()) return;
  openSheet('Native Simulator (Web Preview)', (body) => {
    const renderSimDrawer = () => {
      const st = getSimulatorState();
      body.innerHTML = `
        <div class="stack-md">
          <div class="stack-xs">
            <span class="group-label">Simulated Network State</span>
            <div class="mode-pills">
              ${['wifi', 'cellular', 'offline'].map((m) => `
                <button type="button" class="seg-btn" data-sim-net="${m}" aria-selected="${st.network === m}">${m.toUpperCase()}</button>
              `).join('')}
            </div>
          </div>

          <div class="hairline-list">
            <div class="hairline-row">
              <div class="stack-xs">
                <strong>Duplicate on Disk (fileExists)</strong>
                <span class="tiny">Trigger live duplicate check prompt</span>
              </div>
              <button type="button" class="switch-track" id="sim-dup-sw" role="switch" aria-checked="${st.duplicateOnDisk}"><span class="switch-knob"></span></button>
            </div>
            <button type="button" class="hairline-row" id="sim-notif-cancel">
              <span>Fire Notification Cancel (notif_cancel)</span>
              <span class="pill pill--warn">Active: ${st.activeCount}</span>
            </button>
            <button type="button" class="hairline-row" id="sim-app-kill">
              <span>Simulate App Kill &amp; Boot Recovery</span>
              <span class="pill">listJobs()</span>
            </button>
            <button type="button" class="hairline-row" id="sim-open-share">
              <span>Preview share.html Quick Save Overlay</span>
              <span class="pill pill--ok">Open</span>
            </button>
          </div>

          <div class="stack-xs">
            <span class="group-label">Scenario Presets (1-Tap Test)</span>
            <div class="cluster">
              ${SIM_PRESETS.map((p) => `
                <button type="button" class="btn btn--sm" data-sim-run="${escapeHtml(p.url)}">${escapeHtml(p.label)} <span class="tiny mono">${escapeHtml(p.badge)}</span></button>
              `).join('')}
            </div>
          </div>

          <div class="stack-xs">
            <span class="group-label">Simulate Native Studio Tools</span>
            <div class="btn-pair-grid">
              <button type="button" class="btn btn--sm" id="sim-tool-mux">Sim MP4+Opus Remux</button>
              <button type="button" class="btn btn--sm" id="sim-tool-pdf">Sim PDF Merge</button>
            </div>
          </div>
        </div>
      `;

      body.querySelectorAll('[data-sim-run]').forEach((b) => {
        b.addEventListener('click', () => {
          const u = b.dataset.simRun;
          closeSheet();
          switchTab('home');
          homeApi?.setUrl?.(u);
          homeApi?.extractUrl?.(u);
        });
      });
      body.querySelectorAll('[data-sim-net]').forEach((b) => {
        b.addEventListener('click', () => {
          setSimulatedNetwork(b.dataset.simNet);
          toast(`Simulated network: ${b.dataset.simNet.toUpperCase()}`);
          renderSimDrawer();
        });
      });
      body.querySelector('#sim-dup-sw')?.addEventListener('click', () => {
        setSimulatedDuplicateOnDisk(!st.duplicateOnDisk);
        renderSimDrawer();
      });
      body.querySelector('#sim-notif-cancel')?.addEventListener('click', () => {
        const count = simTriggerNotifCancelAll();
        toast(count ? `Sent notif_cancel to ${count} active task(s).` : 'Start a download first to test notif_cancel.');
        renderSimDrawer();
      });
      body.querySelector('#sim-app-kill')?.addEventListener('click', async () => {
        const active = downloadManager.tasks.filter((t) => ACTIVE_STATES.has(t.state));
        simSimulateAppKill(active);
        await downloadManager.reconcileBootJobs();
        libraryApi?.refresh?.();
        toast('Simulated OS process kill + JobRegistry listJobs() boot recovery.');
        renderSimDrawer();
      });
      body.querySelector('#sim-open-share')?.addEventListener('click', () => {
        window.open('./share.html?url=' + encodeURIComponent('sim://youtube/4k-mux'), '_blank', 'noopener');
      });
      body.querySelector('#sim-tool-mux')?.addEventListener('click', async () => {
        const res = await simMediaToolAction('muxVideoAudio', { filename: 'demo_4k_opus.mp4' });
        toast(`Simulated FFmpeg Remux: ${res.displayPath}`);
      });
      body.querySelector('#sim-tool-pdf')?.addEventListener('click', async () => {
        const res = await simMediaToolAction('pdfMerge', { filename: 'merged_pages.pdf' });
        toast(`Simulated PdfDocument Merge: ${res.displayPath}`);
      });
    };
    renderSimDrawer();
    const unsub = onSimChange(() => { if (sheet.open) renderSimDrawer(); });
    activeSheetOnClose = unsub;
  });
}

if (isWebPreviewSimulator()) {
  statusPill?.addEventListener('click', openSimulatorDrawer);
} else {
  statusPill?.addEventListener('click', () => {
    switchTab('settings');
    settingsApi?.refresh?.();
    settingsApi?.refreshEngineStatus?.();
  });
}

// Capacitor Hardware Back Button Stack:
// player -> sheet -> draft -> tool sub-view -> previous tab -> home -> exit
globalThis.Capacitor?.Plugins?.App?.addListener?.('backButton', () => {
  const playerOverlay = document.getElementById('vx-player-overlay');
  if (playerOverlay && !playerOverlay.hidden) {
    player.close();
    return;
  }
  if (sheet.open) {
    closeSheet();
    return;
  }
  if (settingsApi?.hasDraftChanges?.()) {
    settingsApi.discardDraft();
    return;
  }
  if (activeTab === 'tools' && toolsApi?.isSubViewOpen?.()) {
    toolsApi.closeTool();
    return;
  }
  if (tabHistory.length) {
    const prev = tabHistory.pop();
    switchTab(prev, { pushHistory: false });
    return;
  }
  if (activeTab !== 'home') {
    switchTab('home', { pushHistory: false });
    return;
  }
  globalThis.Capacitor?.Plugins?.App?.exitApp?.();
});

// Live Clipboard & Safe-Area Refresh on App Resume / Window Focus
const refreshOnResume = () => {
  syncSafeAreaInsets();
  syncKeyboardViewport();
  homeApi?.peekClipboard?.();
};
window.addEventListener('resize', () => { syncSafeAreaInsets(); syncKeyboardViewport(); }, { passive: true });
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
  if (qUrl && /^https?:|^sim:/i.test(qUrl)) {
    homeApi?.setUrl?.(qUrl);
    switchTab('home', { pushHistory: false });
    homeApi?.extractUrl(qUrl);
  }
}

window.addEventListener('vexzhaSharedUrl', (ev) => {
  const shared = ev.detail?.url;
  if (shared) {
    homeApi?.setUrl?.(shared);
    switchTab('home', { pushHistory: false });
    homeApi?.extractUrl(shared);
  }
});

window.addEventListener('storage', (ev) => {
  if (ev.key === 'vexzha_settings_v1') {
    applyResolvedAppearance(getSettings());
    syncThemeToggleIcon();
  }
});

refreshI18nLabels();
positionCapsuleAt(0, false);
downloadManager.reconcileBootJobs().then(() => {
  updateDownloadBubble();
  libraryApi?.refresh?.();
});
handleDeepLink();
