import { escapeHtml, formatBytes } from '../utils/filename.js';
import { getGalleryItems, getHistory, getSettings, isAgeConfirmed, removeGalleryItem, saveSettings, updateGalleryList, updateHistoryList } from '../utils/storage.js';
import { hasPinConfigured, verifyPinCode } from '../utils/pinLock.js';
import { biometricVerify } from '../bridge/nativeBridge.js';
import { downloadManager } from './downloadManager.js';
import { iconSvg } from '../utils/icons.js';

export function initLibraryView(container, openSheet, toast, hooks = {}) {
  let segment = 'saved'; // saved | queue | vault
  let filterCat = 'all';
  let query = '';
  let vaultUnlocked = false;
  const DENSITIES = ['2x', '3x', '4x', 'list'];

  function openQueue() {
    segment = 'queue';
    render();
  }

  function renderVaultGate() {
    return `
      <div class="empty-box">
        <div style="margin-inline:auto;">${iconSvg('lock', 24)}</div>
        <strong>Locked Vault</strong>
        <p class="section-sub">Unlock with your local PIN or device biometrics to browse private &amp; 18+ saved items.</p>
        <div class="cluster" style="justify-content:center;">
          ${hasPinConfigured() ? '<button type="button" class="btn btn--primary" id="v-unlock-pin">Enter PIN</button>' : '<span class="tiny">Configure a PIN in Settings &rarr; Privacy &amp; Vault.</span>'}
          <button type="button" class="btn" id="v-unlock-bio">Biometrics</button>
        </div>
      </div>
    `;
  }

  function render() {
    const settings = getSettings();
    const allowAdult = settings.showAdult && isAgeConfirmed();
    const density = settings.density || '2x';
    const snap = downloadManager.getSnapshot();

    const allSaved = getGalleryItems();
    const savedNormal = allSaved.filter((x) => !x.isAdult);
    const savedVault = allSaved.filter((x) => x.isAdult);

    const activeList = segment === 'vault'
      ? (vaultUnlocked && allowAdult ? savedVault : [])
      : savedNormal;

    const items = activeList.filter((x) => {
      if (filterCat !== 'all' && x.category !== filterCat) return false;
      if (query && !`${x.title} ${x.platform} ${x.filename}`.toLowerCase().includes(query.toLowerCase())) return false;
      return true;
    });

    const historyRows = getHistory().filter((x) => !x.isAdult || (vaultUnlocked && allowAdult));

    container.innerHTML = `
      <div class="stack-md">
        <div class="row-between">
          <h1 class="section-heading">Library</h1>
          <div class="cluster">
            <button type="button" class="btn btn--sm mono" id="lib-density" aria-label="Cycle grid density">${escapeHtml(density)}</button>
          </div>
        </div>

        <div class="segmented" role="tablist" aria-label="Library sections">
          <button type="button" class="seg-btn" data-seg="saved" aria-selected="${segment === 'saved'}">Saved</button>
          <button type="button" class="seg-btn" data-seg="queue" aria-selected="${segment === 'queue'}">Queue${snap.activeCount ? ` (${snap.activeCount})` : ''}</button>
          <button type="button" class="seg-btn" data-seg="vault" aria-selected="${segment === 'vault'}">${iconSvg('lock', 13)} Vault</button>
        </div>

        ${segment === 'queue' ? `
          <div class="stack-md">
            <div class="row-between">
              <span class="group-label">Active &amp; Recent Transfers</span>
              <div class="cluster">
                <button type="button" class="btn btn--sm" id="q-retry-all">Retry Failed</button>
                <button type="button" class="btn btn--sm" id="q-clear-done">Clear</button>
              </div>
            </div>
            ${snap.tasks.length ? `
              <div class="hairline-list">
                ${snap.tasks.map((t) => `
                  <div class="hairline-row">
                    <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                      <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(t.title || t.filename)}</strong>
                      <span class="tiny mono">${escapeHtml(t.platform)} · ${escapeHtml(t.status)} ${t.status === 'downloading' ? `${t.percent}%` : ''}</span>
                    </div>
                    ${t.status === 'downloading' || t.status === 'queued'
                      ? `<button type="button" class="btn btn--sm" data-qcancel="${escapeHtml(t.id)}">Cancel</button>`
                      : t.status === 'error'
                        ? `<button type="button" class="btn btn--sm btn--primary" data-qretry="${escapeHtml(t.id)}">Retry</button>`
                        : `<span class="pill pill--ok mono">${formatBytes(t.total || 0)}</span>`
                    }
                  </div>
                `).join('')}
              </div>
            ` : '<div class="empty-box"><strong>Queue is empty</strong><p class="tiny">Active downloads appear here with live speed and retry controls.</p></div>'}

            <span class="group-label">History (${historyRows.length})</span>
            ${historyRows.length ? `
              <div class="hairline-list">
                ${historyRows.slice(0, 30).map((h) => `
                  <div class="hairline-row">
                    <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                      <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(h.title || h.filename)}</strong>
                      <span class="tiny mono">${escapeHtml(h.platform)} · ${formatBytes(h.filesize || 0)}</span>
                    </div>
                    <div class="cluster">
                      <button type="button" class="btn btn--sm" data-hre="${escapeHtml(h.url || '')}">Extract</button>
                      <button type="button" class="btn btn--sm" data-hdel="${escapeHtml(h.id)}">Del</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : '<div class="empty-box"><span class="tiny">No history logged yet.</span></div>'}
          </div>
        ` : (segment === 'vault' && (!vaultUnlocked || !allowAdult)) ? renderVaultGate() : `
          <div class="stack-md">
            <div class="chip-strip">
              ${['all', 'video', 'audio', 'image', 'pdf'].map((c) => `
                <button type="button" class="chip" data-lcat="${c}" aria-pressed="${filterCat === c}">${c === 'image' ? 'Photo' : c.charAt(0).toUpperCase() + c.slice(1)}</button>
              `).join('')}
            </div>

            <input class="field-input" id="lib-search" type="search" placeholder="Search saved media..." value="${escapeHtml(query)}" aria-label="Search saved media">

            ${items.length ? `
              <div class="media-grid media-grid--${escapeHtml(density)}">
                ${items.map((item) => `
                  <article class="media-tile">
                    <div class="media-tile-thumb" data-play="${escapeHtml(item.id)}">
                      ${item.category === 'image'
                        ? `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.title)}">`
                        : `<span class="mono tiny">${escapeHtml((item.category || 'FILE').toUpperCase())}</span>`}
                      <span class="tile-pill mono">${escapeHtml(item.category === 'pdf' ? `${item.pages || '?'}p PDF` : (item.category || '').toUpperCase())}</span>
                      <button type="button" class="tile-fav" data-fav="${escapeHtml(item.id)}" aria-label="Favorite ${escapeHtml(item.title)}">
                        ${iconSvg('heart', 13)}
                      </button>
                    </div>
                    ${density === 'list' ? `
                      <div class="hairline-row">
                        <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                          <strong>${escapeHtml(item.title)}</strong>
                          <span class="tiny mono">${escapeHtml(item.platform)} · ${formatBytes(item.filesize || 0)}</span>
                        </div>
                        <button type="button" class="btn btn--sm" data-del="${escapeHtml(item.id)}">Del</button>
                      </div>
                    ` : ''}
                  </article>
                `).join('')}
              </div>
            ` : `
              <div class="empty-box">
                <strong>No media in ${segment === 'vault' ? 'Vault' : 'Library'}</strong>
                <p class="tiny">Save videos, audio, photos, or multi-page PDFs from Home or Tools.</p>
              </div>
            `}
          </div>
        `}
      </div>
    `;

    container.querySelector('#lib-density')?.addEventListener('click', () => {
      const next = DENSITIES[(DENSITIES.indexOf(density) + 1) % DENSITIES.length];
      saveSettings({ density: next });
      render();
    });

    container.querySelectorAll('[data-seg]').forEach((b) => {
      b.addEventListener('click', () => { segment = b.dataset.seg; render(); });
    });

    container.querySelectorAll('[data-lcat]').forEach((b) => {
      b.addEventListener('click', () => { filterCat = b.dataset.lcat; render(); });
    });

    const srch = container.querySelector('#lib-search');
    srch?.addEventListener('input', (e) => {
      query = e.target.value;
      render();
      const nextInp = container.querySelector('#lib-search');
      if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length); }
    });

    container.querySelectorAll('[data-play]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = items.find((x) => x.id === el.dataset.play);
        if (item) hooks.onPlayItem?.(item);
      });
    });

    container.querySelectorAll('[data-fav]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        updateGalleryList(getGalleryItems().map((x) => x.id === b.dataset.fav ? { ...x, favorite: !x.favorite } : x));
        toast('Updated favorite.');
        render();
      });
    });

    container.querySelectorAll('[data-del]').forEach((b) => {
      b.addEventListener('click', () => {
        removeGalleryItem(b.dataset.del);
        toast('Removed item.');
        render();
      });
    });

    container.querySelector('#q-retry-all')?.addEventListener('click', () => {
      const c = downloadManager.retryAllFailed();
      toast(c ? `Retrying ${c} transfer(s).` : 'No failed items.');
    });

    container.querySelector('#q-clear-done')?.addEventListener('click', () => {
      downloadManager.clearCompleted();
      render();
    });

    container.querySelectorAll('[data-qcancel]').forEach((b) => {
      b.addEventListener('click', () => downloadManager.cancelTask(b.dataset.qcancel));
    });
    container.querySelectorAll('[data-qretry]').forEach((b) => {
      b.addEventListener('click', () => downloadManager.retryTask(b.dataset.qretry));
    });
    container.querySelectorAll('[data-hre]').forEach((b) => {
      b.addEventListener('click', () => hooks.onExtractUrl?.(b.dataset.hre));
    });
    container.querySelectorAll('[data-hdel]').forEach((b) => {
      b.addEventListener('click', () => {
        updateHistoryList(getHistory().filter((x) => x.id !== b.dataset.hdel));
        render();
      });
    });

    container.querySelector('#v-unlock-bio')?.addEventListener('click', async () => {
      const r = await biometricVerify('Unlock Vexzha Vault');
      if (r.ok) { vaultUnlocked = true; render(); toast('Vault unlocked.'); }
      else toast(r.error || 'Biometrics unavailable on this device.', 'error');
    });

    container.querySelector('#v-unlock-pin')?.addEventListener('click', () => {
      openSheet('Unlock Vault', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <input class="field-input mono" id="v-pin-in" type="password" inputmode="numeric" maxlength="10" placeholder="Enter PIN">
            <button type="button" class="btn btn--primary" id="v-pin-go">Unlock</button>
          </div>
        `;
        body.querySelector('#v-pin-go').addEventListener('click', async () => {
          const res = await verifyPinCode(body.querySelector('#v-pin-in').value);
          if (res.ok) {
            vaultUnlocked = true;
            toast('Vault unlocked.');
            render();
          } else {
            toast(res.locked ? 'Too many attempts. Locked briefly.' : 'Incorrect PIN.', 'error');
          }
        });
      });
    });
  }

  downloadManager.subscribe(() => {
    if (segment === 'queue') render();
  });

  render();
  return { refresh: render, openQueue };
}
