import { getSettings, saveSettings } from './utils/storage.js';
import { escapeHtml } from './utils/filename.js';
import { setLanguage } from './i18n/index.js';
import { iconSvg } from './utils/icons.js';
import { initHomeView } from './modules/home.js';
import { initToolsView } from './modules/tools/index.js';
import { initGalleryView } from './modules/gallery.js';
import { initHistoryView } from './modules/history.js';
import { initSettingsView } from './modules/settings.js';
import { downloadManager } from './modules/downloadManager.js';
import { hasPinConfigured, verifyPinCode } from './utils/pinLock.js';
import { biometricVerify } from './bridge/nativeBridge.js';

const dialog = document.getElementById('vx-dialog');
const dialogTitle = document.getElementById('vx-dialog-title');
const dialogBody = document.getElementById('vx-dialog-body');
const toastStack = document.getElementById('vx-toasts');
const bubble = document.getElementById('vx-dl-bubble');
const bubbleLabel = document.getElementById('vx-dl-label');

let activeTab = 'home';
let homeCtrl = null;
let galleryCtrl = null;
let historyCtrl = null;

function applyThemeTokens() {
  const s = getSettings();
  document.documentElement.setAttribute('data-theme', s.theme === 'dark' ? 'dark' : 'light');
  document.documentElement.setAttribute('data-palette', s.palette || 'cobalt');
  setLanguage(s.lang || 'en');
  const tBtn = document.getElementById('btn-top-theme');
  if (tBtn) tBtn.innerHTML = iconSvg(s.theme === 'dark' ? 'sun' : 'moon', 17);
}

function toast(msg, tone = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${tone === 'error' ? 'toast--error' : (tone === 'success' ? 'toast--success' : '')}`;
  el.textContent = msg;
  toastStack.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function openDialog(title, builderFn) {
  dialogTitle.textContent = title;
  dialogBody.innerHTML = '';
  builderFn(dialogBody);
  dialog.showModal();
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.view-panel').forEach((sec) => {
    sec.hidden = sec.dataset.view !== tab;
  });
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
  });
  if (tab === 'gallery') galleryCtrl?.refresh();
  if (tab === 'history') historyCtrl?.refresh();
}

function renderQueueDialog(body) {
  const snap = downloadManager.getSnapshot();
  if (!snap.tasks.length) {
    body.innerHTML = '<div class="empty-state"><strong>Queue is empty</strong><p>Queued and active downloads appear here.</p></div>';
    return;
  }
  body.innerHTML = `
    <div class="row-list">
      ${snap.tasks.map((t) => `
        <div class="row-item">
          <div class="stack-xs" style="flex:1">
            <strong>${escapeHtml(t.filename)}</strong>
            <div class="meter"><div class="meter-fill" style="transform: scaleX(${Math.max(0.02, t.percent / 100)})"></div></div>
            <span class="mono muted">${escapeHtml(t.status)} | ${t.percent}% | ${escapeHtml(downloadManager.formatTaskLine(t))}</span>
          </div>
          <div class="cluster">
            ${t.status === 'downloading' || t.status === 'queued'
              ? `<button type="button" class="key key--sm" data-q-cancel="${escapeHtml(t.id)}">Cancel</button>`
              : (t.status === 'error' || t.status === 'cancelled'
                ? `<button type="button" class="key key--sm" data-q-retry="${escapeHtml(t.id)}">Retry</button>`
                : '')}
          </div>
        </div>
      `).join('')}
    </div>
  `;
  body.querySelectorAll('[data-q-cancel]').forEach((b) => b.addEventListener('click', () => { downloadManager.cancelTask(b.dataset.qCancel); renderQueueDialog(body); }));
  body.querySelectorAll('[data-q-retry]').forEach((b) => b.addEventListener('click', () => { downloadManager.retryTask(b.dataset.qRetry); renderQueueDialog(body); }));
}

async function gateStartupPin() {
  if (!hasPinConfigured()) return;
  const bio = await biometricVerify('Unlock Vexzha');
  if (bio.ok) return;

  await new Promise((resolve) => {
    openDialog('Enter Vault PIN', (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <input class="input mono" id="unlock-pin" type="password" inputmode="numeric" placeholder="PIN">
          <p class="field-error" id="unlock-err"></p>
          <button type="button" class="key key--primary" id="unlock-btn">Unlock</button>
        </div>
      `;
      body.querySelector('#unlock-btn').addEventListener('click', async () => {
        const res = await verifyPinCode(body.querySelector('#unlock-pin').value.trim());
        if (res.ok) {
          dialog.close();
          resolve();
        } else {
          body.querySelector('#unlock-err').textContent = res.locked
            ? `Locked for ${Math.ceil(res.remainingMs / 1000)}s`
            : 'Invalid PIN';
        }
      });
    });
  });
}

document.getElementById('vx-dialog-close').addEventListener('click', () => dialog.close());
document.getElementById('btn-top-theme').addEventListener('click', () => {
  const next = getSettings().theme === 'dark' ? 'light' : 'dark';
  saveSettings({ theme: next });
  applyThemeTokens();
});

document.querySelectorAll('[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

bubble.addEventListener('click', () => openDialog('Download Queue', renderQueueDialog));
downloadManager.subscribe((snap) => {
  bubble.hidden = snap.tasks.length === 0;
  bubbleLabel.textContent = snap.activeCount
    ? `${snap.activeCount} active | ${Math.round(snap.avgPct)}%`
    : `${snap.tasks.length} done`;
});

applyThemeTokens();
homeCtrl = initHomeView(document.getElementById('view-home'), openDialog, toast);
initToolsView(document.getElementById('view-tools'), openDialog, toast);
galleryCtrl = initGalleryView(document.getElementById('view-gallery'), openDialog, toast);
historyCtrl = initHistoryView(document.getElementById('view-history'), toast);
initSettingsView(document.getElementById('view-settings'), openDialog, toast, applyThemeTokens);
switchTab('home');
gateStartupPin();

// Support deep link ?url= from Share overlay or launcher
const initialUrl = new URLSearchParams(location.search).get('url');
if (initialUrl) homeCtrl?.extractUrl(initialUrl);
