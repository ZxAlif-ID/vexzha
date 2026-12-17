import { escapeHtml, formatBytes, sanitizeSegment } from '../utils/filename.js';
import { getGalleryItems, getHistory, getSettings, isAgeConfirmed, removeGalleryItem, saveSettings, updateGalleryList, updateHistoryList } from '../utils/storage.js';
import { hasPinConfigured, verifyPinCode } from '../utils/pinLock.js';
import { attachImageFallback, biometricVerify, fetchMediaBytes, getProxyImageUrl, openExternalUrl, openSavedFile, saveBytesToDevice, shareSavedFile, writeClipboardText } from '../bridge/nativeBridge.js';
import { buildPdfFromImages } from '../utils/pdfWriter.js';
import { ACTIVE_STATES, RUNNING_TRANSFER_STATES, downloadManager, formatErrorReport } from './downloadManager.js';
import { iconSvg } from '../utils/icons.js';
import { t } from '../i18n/index.js';

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipStore(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes);
    const crc = crc32(data);

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, data);
    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function resolveLibraryThumb(item) {
  const raw = item.thumbUri || (item.category === 'image' ? (item.uri || item.url) : (item.thumbnail || ''));
  if (!raw) return '';
  if (/^data:|^blob:/i.test(raw)) return raw;
  if (raw.startsWith('/') || raw.startsWith('file://') || raw.startsWith('content://')) {
    return globalThis.Capacitor?.convertFileSrc?.(raw) || raw;
  }
  return getProxyImageUrl(raw, item.sourceUrl || '');
}

export function initLibraryView(container, openSheet, toast, hooks = {}) {
  let segment = 'saved'; // saved | queue | vault
  let queueFilter = 'all'; // all | active | cancelled | done
  let filterCat = 'all';
  let filterFolder = 'all';
  let query = '';
  let vaultUnlocked = false;
  let selectMode = false;
  const selectedIds = new Set();
  const DENSITIES = ['2x', '3x', '4x', 'list'];

  // Persistent shell so #lib-search NEVER loses focus
  container.innerHTML = `
    <div class="stack-md">
      <div id="lib-head-slot"></div>
      <div class="segmented" id="lib-seg-bar" role="tablist" aria-label="Library sections">
        <button type="button" class="seg-btn" data-seg="saved" aria-selected="true">${iconSvg('grid', 15)} <span>Saved</span></button>
        <button type="button" class="seg-btn" data-seg="queue" aria-selected="false" id="lib-seg-queue">${iconSvg('download', 15)} <span>Queue</span></button>
        <button type="button" class="seg-btn" data-seg="vault" aria-selected="false">${iconSvg('lock', 15)} <span>Vault</span></button>
      </div>
      <div id="lib-search-wrap" class="search-box">
        <span class="search-box-icon">${iconSvg('search', 16)}</span>
        <input class="field-input" id="lib-search" type="search" placeholder="Search saved media..." aria-label="Search saved media">
      </div>
      <div id="lib-content-slot"></div>
    </div>
  `;

  const headSlot = container.querySelector('#lib-head-slot');
  const segQueueBtn = container.querySelector('#lib-seg-queue');
  const searchWrap = container.querySelector('#lib-search-wrap');
  const searchInp = container.querySelector('#lib-search');
  const contentSlot = container.querySelector('#lib-content-slot');

  function openQueue() {
    segment = 'queue';
    render();
  }

  function confirmDelete(label, onConfirm) {
    openSheet(t('confirmDelete') || 'Confirm Delete', (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <p class="section-sub">Remove ${escapeHtml(label)} from your Vexzha Library? This cannot be undone.</p>
          <div class="cluster">
            <button type="button" class="btn" id="cdel-cancel" style="flex:1 1 auto;">Cancel</button>
            <button type="button" class="btn btn--primary" id="cdel-ok" style="flex:1 1 auto;background:var(--err-ink);color:#fff;">Delete</button>
          </div>
        </div>
      `;
      body.querySelector('#cdel-cancel').addEventListener('click', () => hooks.closeSheet?.());
      body.querySelector('#cdel-ok').addEventListener('click', () => {
        hooks.closeSheet?.();
        onConfirm();
      });
    });
  }

  function renderVaultGate() {
    return `
      <div class="empty-box">
        <div class="empty-icon-circle">${iconSvg('lock', 24)}</div>
        <strong>Locked Vault</strong>
        <p class="section-sub">Unlock with your local PIN or biometrics to browse private items.</p>
        <div class="cluster" style="justify-content:center;">
          ${hasPinConfigured() ? '<button type="button" class="btn btn--primary" id="v-unlock-pin">Enter PIN</button>' : '<span class="tiny">Set a PIN in Settings &rarr; Privacy &amp; Vault.</span>'}
          <button type="button" class="btn" id="v-unlock-bio">Biometrics</button>
        </div>
      </div>
    `;
  }

  function openItemSheet(item) {
    openSheet(item.title || item.filename || 'Media Item', (body) => {
      const folderVal = item.folder || 'General';
      body.innerHTML = `
        <div class="stack-md">
          <div>
            <label class="field-label" for="lib-it-title">Title</label>
            <input class="field-input" id="lib-it-title" type="text" value="${escapeHtml(item.title || '')}">
          </div>
          <div>
            <label class="field-label" for="lib-it-folder">Folder</label>
            <input class="field-input" id="lib-it-folder" type="text" value="${escapeHtml(folderVal)}" placeholder="General">
          </div>
          ${(item.displayPath || item.filename) ? `
            <div class="ephemeral-badge">
              <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                <span class="tiny">Saved Location</span>
                <span class="mono ephemeral-url">${escapeHtml(item.displayPath || `Download/Vexzha/${item.filename}`)}</span>
              </div>
              ${item.filesize ? `<span class="pill mono">${formatBytes(item.filesize)}</span>` : ''}
            </div>
          ` : ''}
          <div class="cluster">
            <button type="button" class="btn btn--primary" id="lib-it-save">Save Changes</button>
            ${item.uri ? `<button type="button" class="btn" id="lib-it-open-file">Open File</button>` : ''}
            ${item.uri ? `<button type="button" class="btn" id="lib-it-share-file">Share</button>` : ''}
            ${item.category !== 'pdf' ? `<button type="button" class="btn" id="lib-it-open">Player</button>` : ''}
            ${item.sourceUrl ? `<button type="button" class="btn" id="lib-it-ext">Re-Extract</button>` : ''}
          </div>
          <div class="hairline-list">
            <button type="button" class="hairline-row" id="lib-it-fav">
              <span>${item.favorite ? 'Remove Favorite' : 'Mark as Favorite'}</span>
              <span class="pill">${item.favorite ? 'Favorited' : 'Normal'}</span>
            </button>
            <button type="button" class="hairline-row" id="lib-it-vault">
              <span>${item.inVault ? 'Move out of Vault' : 'Move to Locked Vault'}</span>
              <span class="pill">${item.inVault ? 'In Vault' : 'Public'}</span>
            </button>
            <button type="button" class="hairline-row" id="lib-it-del">
              <span>Delete from Library</span>
              <span class="pill pill--err">Remove</span>
            </button>
          </div>
        </div>
      `;
      body.querySelector('#lib-it-save').addEventListener('click', () => {
        const nextTitle = body.querySelector('#lib-it-title').value.trim() || item.title;
        const nextFolder = body.querySelector('#lib-it-folder').value.trim() || 'General';
        updateGalleryList(getGalleryItems().map((x) => x.id === item.id ? { ...x, title: nextTitle, folder: nextFolder } : x));
        hooks.closeSheet?.();
        toast('Updated item.');
        render();
      });
      body.querySelector('#lib-it-open-file')?.addEventListener('click', () => {
        openSavedFile(item.uri, item.mime || '*/*');
      });
      body.querySelector('#lib-it-share-file')?.addEventListener('click', () => {
        shareSavedFile(item.uri, item.mime || '*/*', item.title || item.filename);
      });
      body.querySelector('#lib-it-open')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        hooks.onPlayItem?.(item);
      });
      body.querySelector('#lib-it-ext')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        hooks.onExtractUrl?.(item.sourceUrl);
      });
      body.querySelector('#lib-it-fav')?.addEventListener('click', () => {
        updateGalleryList(getGalleryItems().map((x) => x.id === item.id ? { ...x, favorite: !x.favorite } : x));
        hooks.closeSheet?.();
        toast(item.favorite ? 'Removed favorite.' : 'Added to favorites.');
        render();
      });
      body.querySelector('#lib-it-vault').addEventListener('click', () => {
        updateGalleryList(getGalleryItems().map((x) => x.id === item.id ? { ...x, inVault: !x.inVault } : x));
        hooks.closeSheet?.();
        toast(item.inVault ? 'Moved to Saved.' : 'Moved to Vault.');
        render();
      });
      body.querySelector('#lib-it-del').addEventListener('click', () => {
        hooks.closeSheet?.();
        confirmDelete(item.title || item.filename || 'this item', () => {
          removeGalleryItem(item.id);
          selectedIds.delete(item.id);
          toast('Removed item.');
          render();
        });
      });
    });
  }

  function openTaskActionSheet(tk) {
    if (!tk) return;
    const isAct = ACTIVE_STATES.has(tk.state);
    const isFailedOrCanceled = tk.state === 'error' || tk.state === 'canceled' || tk.state === 'waiting_for_network';
    const isDone = tk.state === 'completed';

    openSheet(tk.title || tk.filename || 'Transfer Task', (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <div class="ephemeral-badge">
            <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
              <strong style="font-size:0.86rem;">${escapeHtml(tk.filename || tk.title)}</strong>
              <span class="tiny mono">${escapeHtml(tk.platform || 'Web')} · ${escapeHtml(tk.state)}${tk.reason ? ` (${escapeHtml(tk.reason)})` : ''}${tk.displayPath ? ` · ${escapeHtml(tk.displayPath)}` : ''}</span>
            </div>
            ${tk.total ? `<span class="pill mono">${formatBytes(tk.total)}</span>` : ''}
          </div>
          ${tk.error ? `<div class="hairline-list"><div class="hairline-row tiny" style="color:var(--err-ink);word-break:break-word;">${escapeHtml(tk.error)}</div></div>` : ''}
          <div class="hairline-list">
            ${isDone && tk.uri ? `<button type="button" class="hairline-row" id="qt-open"><span>Open File</span><span class="pill pill--ok">Open</span></button>` : ''}
            ${isDone && tk.uri ? `<button type="button" class="hairline-row" id="qt-share"><span>Share File</span><span class="pill">Share</span></button>` : ''}
            ${(tk.sourceUrl || tk.url) ? `<button type="button" class="hairline-row" id="qt-open-url"><span>Open Source URL</span><span class="pill">Browser</span></button>` : ''}
            ${(tk.sourceUrl || tk.url) ? `<button type="button" class="hairline-row" id="qt-copy-url"><span>Copy URL</span><span class="pill">Copy</span></button>` : ''}
            ${(tk.state === 'error' || tk.state === 'canceled' || tk.diag) ? `<button type="button" class="hairline-row" id="qt-copy-err"><span>Copy Error Report (Redacted)</span><span class="pill">Diagnostics</span></button>` : ''}
            ${isFailedOrCanceled ? `<button type="button" class="hairline-row" id="qt-resume"><span>${tk.reason === 'cellular_confirm' ? 'Approve Cellular &amp; Resume' : 'Resume / Retry'}</span><span class="pill pill--ok">Run</span></button>` : ''}
            ${isAct ? `<button type="button" class="hairline-row" id="qt-cancel"><span>Cancel Transfer</span><span class="pill pill--warn">Stop</span></button>` : ''}
            <button type="button" class="hairline-row" id="qt-del"><span>Delete Task</span><span class="pill pill--err">Remove</span></button>
          </div>
        </div>
      `;
      body.querySelector('#qt-open')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        openSavedFile(tk.uri, tk.mime || '*/*');
      });
      body.querySelector('#qt-share')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        shareSavedFile(tk.uri, tk.mime || '*/*', tk.title || tk.filename);
      });
      body.querySelector('#qt-open-url')?.addEventListener('click', () => {
        openExternalUrl(tk.sourceUrl || tk.url);
      });
      body.querySelector('#qt-copy-url')?.addEventListener('click', async () => {
        const ok = await writeClipboardText(tk.sourceUrl || tk.url);
        toast(ok ? 'Source URL copied.' : 'Clipboard unavailable.', ok ? 'info' : 'error');
      });
      body.querySelector('#qt-copy-err')?.addEventListener('click', async () => {
        const report = formatErrorReport(tk);
        const ok = await writeClipboardText(report);
        toast(ok ? 'Redacted error report copied.' : 'Clipboard unavailable.', ok ? 'info' : 'error');
      });
      body.querySelector('#qt-resume')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        if (tk.reason === 'cellular_confirm') {
          downloadManager.approveCellular(tk.id);
        } else {
          downloadManager.retryTask(tk.id, { manual: true });
        }
        render();
      });
      body.querySelector('#qt-cancel')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        downloadManager.cancelTask(tk.id, 'user_cancel');
        render();
      });
      body.querySelector('#qt-del')?.addEventListener('click', () => {
        hooks.closeSheet?.();
        downloadManager.removeTask(tk.id);
        toast('Task removed.');
        render();
      });
    });
  }

  function render() {
    const settings = getSettings();
    const allowAdult = settings.showAdult && isAgeConfirmed();
    const density = settings.density || '2x';
    const snap = downloadManager.getSnapshot();

    const allSaved = getGalleryItems();
    const savedNormal = allSaved.filter((x) => !x.isAdult && !x.inVault);
    const savedVault = allSaved.filter((x) => (x.isAdult && allowAdult) || x.inVault);
    const vaultLocked = segment === 'vault' && !vaultUnlocked && (hasPinConfigured() || savedVault.some((x) => x.isAdult));

    const activeList = segment === 'vault'
      ? (vaultLocked ? [] : savedVault)
      : savedNormal;

    const folders = ['all', ...new Set(activeList.map((x) => x.folder || 'General'))];

    const items = activeList.filter((x) => {
      if (filterCat !== 'all' && x.category !== filterCat) return false;
      if (filterFolder !== 'all' && (x.folder || 'General') !== filterFolder) return false;
      if (query && !`${x.title} ${x.platform} ${x.filename} ${x.folder || ''}`.toLowerCase().includes(query.toLowerCase())) return false;
      return true;
    });

    const hideSelect = segment === 'queue' || !activeList.length;
    const hideDensity = segment === 'queue';

    headSlot.innerHTML = `
      <div class="row-between lib-head-row">
        <h1 class="section-heading">${escapeHtml(t('navLibrary'))}</h1>
        <div class="cluster">
          <button type="button" class="btn btn--sm ${selectMode ? 'btn--primary' : ''} ${hideSelect ? 'is-reserved-hidden' : ''}" id="lib-select-toggle" ${hideSelect ? 'aria-hidden="true" tabindex="-1"' : ''}>${selectMode ? `Done (${selectedIds.size})` : 'Select'}</button>
          <button type="button" class="btn btn--sm mono ${hideDensity ? 'is-reserved-hidden' : ''}" id="lib-density" aria-label="Cycle grid density" ${hideDensity ? 'aria-hidden="true" tabindex="-1"' : ''}>${escapeHtml(density)}</button>
        </div>
      </div>
    `;
    headSlot.querySelector('#lib-density')?.addEventListener('click', () => {
      if (hideDensity) return;
      const next = DENSITIES[(DENSITIES.indexOf(density) + 1) % DENSITIES.length];
      saveSettings({ density: next });
      render();
    });
    headSlot.querySelector('#lib-select-toggle')?.addEventListener('click', () => {
      if (hideSelect) return;
      selectMode = !selectMode;
      if (!selectMode) selectedIds.clear();
      render();
    });

    container.querySelectorAll('[data-seg]').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.seg === segment));
    });
    if (segQueueBtn) {
      segQueueBtn.innerHTML = `${iconSvg('download', 15)} <span>Queue${snap.activeCount ? ` (${snap.activeCount})` : ''}</span>`;
    }

    searchWrap.hidden = segment === 'queue' || vaultLocked;

    if (segment === 'queue') {
      const qCounts = {
        all: snap.tasks.length,
        active: snap.tasks.filter((tk) => ACTIVE_STATES.has(tk.state)).length,
        cancelled: snap.tasks.filter((tk) => tk.state === 'canceled' || tk.state === 'error').length,
        done: snap.tasks.filter((tk) => tk.state === 'completed').length
      };
      const hasFailed = snap.tasks.some((tk) => tk.state === 'error' || tk.state === 'canceled');
      const hasFinished = snap.tasks.some((tk) => tk.state === 'completed' || tk.state === 'error' || tk.state === 'canceled');
      const filteredTasks = snap.tasks.filter((tk) => {
        if (queueFilter === 'active') return ACTIVE_STATES.has(tk.state);
        if (queueFilter === 'cancelled') return tk.state === 'canceled' || tk.state === 'error';
        if (queueFilter === 'done') return tk.state === 'completed';
        return true;
      });
      const historyRows = getHistory().filter((x) => !x.isAdult || (vaultUnlocked && allowAdult));

      contentSlot.innerHTML = `
        <div class="stack-md">
          <div class="chip-strip">
            ${[
              { id: 'all', label: `${t('filterAll') || 'All'} (${qCounts.all})` },
              { id: 'active', label: `${t('filterActive') || 'Active'} (${qCounts.active})` },
              { id: 'cancelled', label: `${t('filterCanceled') || 'Canceled'} (${qCounts.cancelled})` },
              { id: 'done', label: `${t('filterDone') || 'Done'} (${qCounts.done})` }
            ].map((f) => `<button type="button" class="chip" data-qf="${f.id}" aria-pressed="${queueFilter === f.id}">${escapeHtml(f.label)}</button>`).join('')}
          </div>

          ${(hasFailed || hasFinished) ? `
            <div class="row-between">
              <span class="group-label">Transfers (${filteredTasks.length})</span>
              <div class="cluster">
                ${hasFailed ? `<button type="button" class="btn btn--sm" id="q-retry-all">Retry Failed</button>` : ''}
                ${hasFinished ? `<button type="button" class="btn btn--sm" id="q-clear-done">Clear</button>` : ''}
              </div>
            </div>
          ` : ''}

          ${filteredTasks.length ? `
            <div class="hairline-list">
              ${filteredTasks.map((tk) => {
                const isAct = ACTIVE_STATES.has(tk.state);
                const isRun = RUNNING_TRANSFER_STATES.has(tk.state);
                const isErr = tk.state === 'error' || tk.state === 'canceled';
                const folderOnly = tk.displayPath && tk.displayPath.includes('/')
                  ? tk.displayPath.slice(0, tk.displayPath.lastIndexOf('/'))
                  : (tk.displayPath || '');
                const statusMeta = [
                  tk.platform,
                  tk.state,
                  isRun ? `${tk.percent}%` : '',
                  tk.reason ? tk.reason : '',
                  tk.state === 'completed' ? folderOnly : ''
                ].filter(Boolean).join(' · ');
                return `
                  <div class="hairline-row" data-qtask-row="${escapeHtml(tk.id)}">
                    <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                      <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(tk.title || tk.filename)}</strong>
                      <span class="tiny mono" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(statusMeta)}</span>
                      ${isRun ? `<div class="queue-track"><div class="queue-fill" style="transform:scaleX(${Math.max(0.04, (tk.percent || 0) / 100)});"></div></div>` : ''}
                    </div>
                    <div class="cluster">
                      ${isAct
                        ? `<button type="button" class="btn btn--sm" data-qcancel="${escapeHtml(tk.id)}">Cancel</button>`
                        : isErr
                          ? `<button type="button" class="btn btn--sm btn--primary" data-qretry="${escapeHtml(tk.id)}">Retry</button>`
                          : `<span class="pill pill--ok mono">${formatBytes(tk.total || 0)}</span>`
                      }
                      <button type="button" class="btn btn--square" data-qmore="${escapeHtml(tk.id)}" aria-label="Task actions">${iconSvg('more', 15)}</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : `<div class="empty-box"><div class="empty-icon-circle">${iconSvg('download', 22)}</div><strong>Queue is empty</strong><p class="tiny">Active downloads appear here with live progress and retry.</p></div>`}

          <div class="exp-group-head">${iconSvg('history', 16)} <span>History (${historyRows.length})</span></div>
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
          ` : `<div class="empty-box"><div class="empty-icon-circle">${iconSvg('history', 22)}</div><strong>No history yet</strong><span class="tiny">Extracted links appear here automatically.</span></div>`}
        </div>
      `;

      contentSlot.querySelectorAll('[data-qf]').forEach((b) => {
        b.addEventListener('click', () => { queueFilter = b.dataset.qf; render(); });
      });
      contentSlot.querySelector('#q-retry-all')?.addEventListener('click', () => {
        const c = downloadManager.retryAllFailed();
        toast(c ? `Retrying ${c} transfer(s).` : 'No retryable items.');
      });
      contentSlot.querySelector('#q-clear-done')?.addEventListener('click', () => {
        downloadManager.clearCompleted();
        render();
      });
      contentSlot.querySelectorAll('[data-qcancel]').forEach((b) => {
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          downloadManager.cancelTask(b.dataset.qcancel, 'user_cancel');
        });
      });
      contentSlot.querySelectorAll('[data-qretry]').forEach((b) => {
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          downloadManager.retryTask(b.dataset.qretry, { manual: true });
        });
      });
      contentSlot.querySelectorAll('[data-qmore]').forEach((b) => {
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const tk = downloadManager.tasks.find((x) => x.id === b.dataset.qmore);
          if (tk) openTaskActionSheet(tk);
        });
      });
      contentSlot.querySelectorAll('[data-qtask-row]').forEach((row) => {
        row.addEventListener('click', () => {
          const tk = downloadManager.tasks.find((x) => x.id === row.dataset.qtaskRow);
          if (tk) openTaskActionSheet(tk);
        });
      });
      contentSlot.querySelectorAll('[data-hre]').forEach((b) => {
        b.addEventListener('click', () => hooks.onExtractUrl?.(b.dataset.hre));
      });
      contentSlot.querySelectorAll('[data-hdel]').forEach((b) => {
        b.addEventListener('click', () => {
          updateHistoryList(getHistory().filter((x) => x.id !== b.dataset.hdel));
          render();
        });
      });
      return;
    }

    if (vaultLocked) {
      contentSlot.innerHTML = renderVaultGate();
      contentSlot.querySelector('#v-unlock-bio')?.addEventListener('click', async () => {
        const r = await biometricVerify('Unlock Vexzha Vault');
        if (r.ok) { vaultUnlocked = true; render(); toast('Vault unlocked.'); }
        else toast(r.error || 'Biometrics unavailable on this device.', 'error');
      });
      contentSlot.querySelector('#v-unlock-pin')?.addEventListener('click', () => {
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
              hooks.closeSheet?.();
              toast('Vault unlocked.');
              render();
            } else {
              toast(res.locked ? 'Too many attempts. Locked briefly.' : 'Incorrect PIN.', 'error');
            }
          });
        });
      });
      return;
    }

    const catCounts = {
      all: activeList.length,
      video: activeList.filter((x) => x.category === 'video').length,
      audio: activeList.filter((x) => x.category === 'audio').length,
      image: activeList.filter((x) => x.category === 'image').length,
      pdf: activeList.filter((x) => x.category === 'pdf').length
    };

    contentSlot.innerHTML = `
      <div class="stack-md">
        <div class="chip-strip">
          ${['all', 'video', 'audio', 'image', 'pdf'].map((c) => `
            <button type="button" class="chip" data-lcat="${c}" aria-pressed="${filterCat === c}">${c === 'image' ? 'Photo' : c === 'pdf' ? 'PDF' : c.charAt(0).toUpperCase() + c.slice(1)} (${catCounts[c]})</button>
          `).join('')}
        </div>

        ${folders.length > 2 ? `
          <div class="chip-strip">
            ${folders.map((fld) => `
              <button type="button" class="chip" data-lfolder="${escapeHtml(fld)}" aria-pressed="${filterFolder === fld}">${fld === 'all' ? 'All Folders' : escapeHtml(fld)}</button>
            `).join('')}
          </div>
        ` : ''}

        ${selectMode ? `
          <div class="cluster">
            <button type="button" class="btn btn--sm" id="lib-bulk-all">All</button>
            <button type="button" class="btn btn--sm btn--primary" id="lib-bulk-pdf">Build PDF</button>
            <button type="button" class="btn btn--sm" id="lib-bulk-zip">Export ZIP</button>
            <button type="button" class="btn btn--sm" id="lib-bulk-folder">Folder</button>
            <button type="button" class="btn btn--sm" id="lib-bulk-del">Delete</button>
          </div>
        ` : ''}

        ${items.length ? `
          <div class="media-grid media-grid--${escapeHtml(density)}">
            ${items.map((item) => {
              const thumbSrc = resolveLibraryThumb(item);
              const isSel = selectedIds.has(item.id);
              return `
              <article class="media-tile ${isSel ? 'media-tile--selected' : ''}">
                <button type="button" class="media-tile-thumb" data-play="${escapeHtml(item.id)}" aria-label="Open ${escapeHtml(item.title || 'item')}">
                  ${thumbSrc
                    ? `<img data-lib-img="${escapeHtml(item.id)}" src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(item.title)}" loading="lazy" referrerpolicy="no-referrer" decoding="async">`
                    : `<span class="mono tiny">${escapeHtml((item.category || 'FILE').toUpperCase())}</span>`}
                  ${selectMode ? `<span class="tile-check">${isSel ? '✓' : ''}</span>` : ''}
                </button>
                ${density === 'list' ? `
                  <div class="hairline-row">
                    <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                      <strong>${escapeHtml(item.title)}</strong>
                      <span class="tiny mono">${escapeHtml(item.platform)} · ${escapeHtml(item.folder || 'General')} · ${formatBytes(item.filesize || 0)}</span>
                    </div>
                    <div class="cluster">
                      <button type="button" class="btn btn--square" data-more="${escapeHtml(item.id)}" aria-label="Manage ${escapeHtml(item.title)}">${iconSvg('more', 16)}</button>
                      <button type="button" class="btn btn--sm" data-del="${escapeHtml(item.id)}">Del</button>
                    </div>
                  </div>
                ` : `
                  <div class="media-tile-foot">
                    <span class="media-tile-title">${escapeHtml(item.title || item.category || 'Media')}</span>
                    <button type="button" class="btn btn--square" data-more="${escapeHtml(item.id)}" aria-label="Actions for ${escapeHtml(item.title)}">${iconSvg('more', 15)}</button>
                  </div>
                `}
              </article>
            `;
            }).join('')}
          </div>
        ` : `
          <div class="empty-box">
            <div class="empty-icon-circle">${iconSvg(segment === 'vault' ? 'lock' : 'inbox', 24)}</div>
            <strong>No media in ${segment === 'vault' ? 'Vault' : 'Library'}</strong>
            <p class="tiny">Save videos, audio, photos, or PDFs from Home or Tools.</p>
          </div>
        `}
      </div>
    `;

    contentSlot.querySelectorAll('[data-lib-img]').forEach((imgEl) => {
      const item = items.find((x) => x.id === imgEl.dataset.libImg);
      if (!item) return;
      const src = resolveLibraryThumb(item);
      if (src) attachImageFallback(imgEl, src, item.sourceUrl || '', { compactLabel: true });
    });

    contentSlot.querySelectorAll('[data-lcat]').forEach((b) => {
      b.addEventListener('click', () => { filterCat = b.dataset.lcat; render(); });
    });

    contentSlot.querySelectorAll('[data-lfolder]').forEach((b) => {
      b.addEventListener('click', () => { filterFolder = b.dataset.lfolder; render(); });
    });

    contentSlot.querySelectorAll('[data-play]').forEach((el) => {
      el.addEventListener('click', () => {
        const item = items.find((x) => x.id === el.dataset.play);
        if (!item) return;
        if (selectMode) {
          if (selectedIds.has(item.id)) selectedIds.delete(item.id);
          else selectedIds.add(item.id);
          render();
          return;
        }
        if (item.category === 'pdf') {
          openItemSheet(item);
        } else {
          hooks.onPlayItem?.(item);
        }
      });
    });

    contentSlot.querySelectorAll('[data-more]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = items.find((x) => x.id === b.dataset.more);
        if (item) openItemSheet(item);
      });
    });

    contentSlot.querySelector('#lib-bulk-all')?.addEventListener('click', () => {
      if (selectedIds.size === items.length) selectedIds.clear();
      else items.forEach((x) => selectedIds.add(x.id));
      render();
    });

    contentSlot.querySelector('#lib-bulk-del')?.addEventListener('click', () => {
      if (!selectedIds.size) return toast('Select items first.', 'error');
      const count = selectedIds.size;
      confirmDelete(`${count} selected item(s)`, () => {
        updateGalleryList(getGalleryItems().filter((x) => !selectedIds.has(x.id)));
        selectedIds.clear();
        selectMode = false;
        toast(`Deleted ${count} item(s).`);
        render();
      });
    });

    contentSlot.querySelector('#lib-bulk-folder')?.addEventListener('click', () => {
      if (!selectedIds.size) return toast('Select items first.', 'error');
      openSheet('Move to Folder', (body) => {
        body.innerHTML = `<div class="stack-md"><input class="field-input" id="bulk-fld-in" placeholder="Folder name (e.g. Favorites)"><button type="button" class="btn btn--primary" id="bulk-fld-ok">Apply</button></div>`;
        body.querySelector('#bulk-fld-ok').addEventListener('click', () => {
          const fld = body.querySelector('#bulk-fld-in').value.trim() || 'General';
          updateGalleryList(getGalleryItems().map((x) => selectedIds.has(x.id) ? { ...x, folder: fld } : x));
          selectedIds.clear();
          selectMode = false;
          hooks.closeSheet?.();
          toast(`Moved to "${fld}".`);
          render();
        });
      });
    });

    contentSlot.querySelector('#lib-bulk-pdf')?.addEventListener('click', async () => {
      const sel = items.filter((x) => selectedIds.has(x.id) && (x.category === 'image' || x.thumbnail));
      if (!sel.length) return toast('Select at least one image item.', 'error');
      try {
        toast('Building PDF from selected...');
        const frames = [];
        for (const it of sel) {
          const b = await fetchMediaBytes(it.category === 'image' ? it.url : it.thumbnail, { Referer: it.sourceUrl || '' });
          if (b && b.length) frames.push({ bytes: b });
        }
        if (!frames.length) throw new Error('Could not fetch selected images.');
        const pdfBytes = await buildPdfFromImages(frames, { preset: 'fit' });
        await saveBytesToDevice(pdfBytes, `vexzha_library_${frames.length}p.pdf`, 'application/pdf', settings.storageFolder);
        toast(`Saved PDF (${frames.length} pages).`);
      } catch (err) {
        toast(err?.message || 'Bulk PDF failed.', 'error');
      }
    });

    contentSlot.querySelector('#lib-bulk-zip')?.addEventListener('click', async () => {
      const sel = items.filter((x) => selectedIds.has(x.id) && x.url);
      if (!sel.length) return toast('Select items first.', 'error');
      try {
        toast('Packing ZIP archive...');
        const entries = [];
        for (let i = 0; i < sel.length; i++) {
          const it = sel[i];
          const b = await fetchMediaBytes(it.url, { Referer: it.sourceUrl || '' });
          if (b && b.length) {
            const safeName = sanitizeSegment(it.filename || `${it.title || 'item'}_${i + 1}`, `item_${i + 1}`);
            const hasExt = /\.[a-z0-9]{2,5}$/i.test(safeName);
            entries.push({ name: hasExt ? safeName : `${safeName}.bin`, bytes: b });
          }
        }
        if (!entries.length) throw new Error('Could not fetch selected files for ZIP.');
        const zipBytes = buildZipStore(entries);
        await saveBytesToDevice(zipBytes, `vexzha_bundle_${entries.length}.zip`, 'application/zip', settings.storageFolder);
        toast(`Saved ZIP (${entries.length} files, ${formatBytes(zipBytes.length)}).`);
      } catch (err) {
        toast(err?.message || 'ZIP export failed.', 'error');
      }
    });

    contentSlot.querySelectorAll('[data-del]').forEach((b) => {
      b.addEventListener('click', () => {
        const item = items.find((x) => x.id === b.dataset.del);
        confirmDelete(item?.title || 'this item', () => {
          removeGalleryItem(b.dataset.del);
          toast('Removed item.');
          render();
        });
      });
    });
  }

  container.querySelectorAll('[data-seg]').forEach((b) => {
    b.addEventListener('click', () => {
      segment = b.dataset.seg;
      selectMode = false;
      selectedIds.clear();
      render();
    });
  });

  searchInp.addEventListener('input', (e) => {
    query = e.target.value;
    render();
  });

  downloadManager.subscribe(() => {
    if (segment === 'queue') render();
  });

  render();
  return { refresh: render, openQueue };
}
