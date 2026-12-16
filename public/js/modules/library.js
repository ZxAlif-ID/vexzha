import { escapeHtml, formatBytes, sanitizeSegment } from '../utils/filename.js';
import { getGalleryItems, getHistory, getSettings, isAgeConfirmed, removeGalleryItem, saveSettings, updateGalleryList, updateHistoryList } from '../utils/storage.js';
import { hasPinConfigured, verifyPinCode } from '../utils/pinLock.js';
import { attachImageFallback, biometricVerify, fetchMediaBytes, openSavedFile, saveBytesToDevice, shareSavedFile } from '../bridge/nativeBridge.js';
import { buildPdfFromImages } from '../utils/pdfWriter.js';
import { downloadManager } from './downloadManager.js';
import { iconSvg } from '../utils/icons.js';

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

export function initLibraryView(container, openSheet, toast, hooks = {}) {
  let segment = 'saved'; // saved | queue | vault
  let filterCat = 'all';
  let filterFolder = 'all';
  let query = '';
  let vaultUnlocked = false;
  let selectMode = false;
  const selectedIds = new Set();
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
      body.querySelector('#lib-it-vault').addEventListener('click', () => {
        updateGalleryList(getGalleryItems().map((x) => x.id === item.id ? { ...x, inVault: !x.inVault } : x));
        hooks.closeSheet?.();
        toast(item.inVault ? 'Moved to Saved.' : 'Moved to Vault.');
        render();
      });
      body.querySelector('#lib-it-del').addEventListener('click', () => {
        removeGalleryItem(item.id);
        selectedIds.delete(item.id);
        hooks.closeSheet?.();
        toast('Removed item.');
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

    const historyRows = getHistory().filter((x) => !x.isAdult || (vaultUnlocked && allowAdult));

    container.innerHTML = `
      <div class="stack-md">
        <div class="row-between">
          <h1 class="section-heading">Library</h1>
          <div class="cluster">
            ${segment !== 'queue' && activeList.length ? `<button type="button" class="btn btn--sm ${selectMode ? 'btn--primary' : ''}" id="lib-select-toggle">${selectMode ? `Done (${selectedIds.size})` : 'Select'}</button>` : ''}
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
                  <div class="hairline-row hairline-row--wrap">
                    <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                      <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(t.title || t.filename)}</strong>
                      <span class="tiny mono">${escapeHtml(t.platform)} · ${escapeHtml(t.status)}${t.status === 'downloading' ? ` ${t.percent}%` : ''}${t.status === 'done' && t.displayPath ? ` · ${escapeHtml(t.displayPath)}` : ''}</span>
                      ${t.status === 'downloading' ? `<div class="queue-track"><div class="queue-fill" style="transform:scaleX(${Math.max(0.04, (t.percent || 0) / 100)});"></div></div>` : ''}
                    </div>
                    ${t.status === 'downloading' || t.status === 'queued'
                      ? `<button type="button" class="btn btn--sm" data-qcancel="${escapeHtml(t.id)}">Cancel</button>`
                      : t.status === 'error'
                        ? `<button type="button" class="btn btn--sm btn--primary" data-qretry="${escapeHtml(t.id)}">Retry</button>`
                        : `<div class="cluster">
                             <span class="pill pill--ok mono">${formatBytes(t.total || 0)}</span>
                             ${t.uri ? `<button type="button" class="btn btn--sm" data-qopen="${escapeHtml(t.id)}">Open</button>` : ''}
                             ${t.uri ? `<button type="button" class="btn btn--sm" data-qshare="${escapeHtml(t.id)}">Share</button>` : ''}
                           </div>`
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
        ` : vaultLocked ? renderVaultGate() : `
          <div class="stack-md">
            <div class="chip-strip">
              ${['all', 'video', 'audio', 'image', 'pdf'].map((c) => `
                <button type="button" class="chip" data-lcat="${c}" aria-pressed="${filterCat === c}">${c === 'image' ? 'Photo' : c.charAt(0).toUpperCase() + c.slice(1)}</button>
              `).join('')}
            </div>

            ${folders.length > 2 ? `
              <div class="chip-strip">
                ${folders.map((fld) => `
                  <button type="button" class="chip" data-lfolder="${escapeHtml(fld)}" aria-pressed="${filterFolder === fld}">${fld === 'all' ? 'All Folders' : escapeHtml(fld)}</button>
                `).join('')}
              </div>
            ` : ''}

            <input class="field-input" id="lib-search" type="search" placeholder="Search saved media..." value="${escapeHtml(query)}" aria-label="Search saved media">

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
                  const thumbSrc = item.category === 'image' ? item.url : (item.thumbnail || '');
                  const isSel = selectedIds.has(item.id);
                  return `
                  <article class="media-tile ${isSel ? 'media-tile--selected' : ''}">
                    <div class="media-tile-thumb" data-play="${escapeHtml(item.id)}">
                      ${thumbSrc
                        ? `<img data-lib-img="${escapeHtml(item.id)}" src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(item.title)}" referrerpolicy="no-referrer" decoding="async">`
                        : `<span class="mono tiny">${escapeHtml((item.category || 'FILE').toUpperCase())}</span>`}
                      ${selectMode ? `<span class="tile-check">${isSel ? '✓' : ''}</span>` : ''}
                      <span class="tile-pill mono">${escapeHtml(item.category === 'pdf' ? `${item.pages || '?'}p PDF` : (item.category || '').toUpperCase())}</span>
                      <button type="button" class="tile-more" data-more="${escapeHtml(item.id)}" aria-label="Manage ${escapeHtml(item.title)}">${iconSvg('more', 13)}</button>
                      <button type="button" class="tile-fav" data-fav="${escapeHtml(item.id)}" aria-label="Favorite ${escapeHtml(item.title)}">
                        ${iconSvg('heart', 13)}
                      </button>
                    </div>
                    ${density === 'list' ? `
                      <div class="hairline-row">
                        <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                          <strong>${escapeHtml(item.title)}</strong>
                          <span class="tiny mono">${escapeHtml(item.platform)} · ${escapeHtml(item.folder || 'General')} · ${formatBytes(item.filesize || 0)}</span>
                        </div>
                        <button type="button" class="btn btn--sm" data-del="${escapeHtml(item.id)}">Del</button>
                      </div>
                    ` : ''}
                  </article>
                `;
                }).join('')}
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

    container.querySelectorAll('[data-lib-img]').forEach((imgEl) => {
      const item = items.find((x) => x.id === imgEl.dataset.libImg);
      const src = item?.category === 'image' ? item.url : (item?.thumbnail || '');
      if (src) attachImageFallback(imgEl, src, item?.sourceUrl || '');
    });

    container.querySelector('#lib-density')?.addEventListener('click', () => {
      const next = DENSITIES[(DENSITIES.indexOf(density) + 1) % DENSITIES.length];
      saveSettings({ density: next });
      render();
    });

    container.querySelector('#lib-select-toggle')?.addEventListener('click', () => {
      selectMode = !selectMode;
      if (!selectMode) selectedIds.clear();
      render();
    });

    container.querySelectorAll('[data-seg]').forEach((b) => {
      b.addEventListener('click', () => {
        segment = b.dataset.seg;
        selectMode = false;
        selectedIds.clear();
        render();
      });
    });

    container.querySelectorAll('[data-lcat]').forEach((b) => {
      b.addEventListener('click', () => { filterCat = b.dataset.lcat; render(); });
    });

    container.querySelectorAll('[data-lfolder]').forEach((b) => {
      b.addEventListener('click', () => { filterFolder = b.dataset.lfolder; render(); });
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

    container.querySelectorAll('[data-more]').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = items.find((x) => x.id === b.dataset.more);
        if (item) openItemSheet(item);
      });
    });

    container.querySelector('#lib-bulk-all')?.addEventListener('click', () => {
      if (selectedIds.size === items.length) selectedIds.clear();
      else items.forEach((x) => selectedIds.add(x.id));
      render();
    });

    container.querySelector('#lib-bulk-del')?.addEventListener('click', () => {
      if (!selectedIds.size) return toast('Select items first.', 'error');
      const count = selectedIds.size;
      updateGalleryList(getGalleryItems().filter((x) => !selectedIds.has(x.id)));
      selectedIds.clear();
      selectMode = false;
      toast(`Deleted ${count} item(s).`);
      render();
    });

    container.querySelector('#lib-bulk-folder')?.addEventListener('click', () => {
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

    container.querySelector('#lib-bulk-pdf')?.addEventListener('click', async () => {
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

    container.querySelector('#lib-bulk-zip')?.addEventListener('click', async () => {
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
    container.querySelectorAll('[data-qopen]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = downloadManager.tasks.find((x) => x.id === b.dataset.qopen);
        if (t?.uri) openSavedFile(t.uri, t.mime || '*/*');
      });
    });
    container.querySelectorAll('[data-qshare]').forEach((b) => {
      b.addEventListener('click', () => {
        const t = downloadManager.tasks.find((x) => x.id === b.dataset.qshare);
        if (t?.uri) shareSavedFile(t.uri, t.mime || '*/*', t.filename);
      });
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
            hooks.closeSheet?.();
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
