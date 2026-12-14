import { escapeHtml, formatBytes } from '../utils/filename.js';
import { getHistory, getSettings, isAgeConfirmed, updateHistoryList } from '../utils/storage.js';

export function initHistoryView(container, toast) {
  let query = '';
  let onlyFav = false;
  const selected = new Set();

  function render() {
    const allowAdult = getSettings().showAdult && isAgeConfirmed();
    const list = getHistory().filter((x) => !x.isAdult || allowAdult);
    const filtered = list.filter((x) => {
      if (onlyFav && !x.favorite) return false;
      if (query && !`${x.title} ${x.platform} ${x.filename}`.toLowerCase().includes(query.toLowerCase())) return false;
      return true;
    });

    const totalBytes = list.reduce((s, x) => s + (Number(x.filesize) || 0), 0);
    const doneCount = list.filter((x) => x.status === 'done').length;

    container.innerHTML = `
      <div class="stack-lg">
        <div class="split-head">
          <div class="stack-xs">
            <h1>Download History</h1>
            <p class="lead">Track completed downloads, filter favorites, and manage local records.</p>
          </div>
          <input class="input" id="hist-search" style="max-inline-size:240px" placeholder="Filter history" value="${escapeHtml(query)}" aria-label="Filter history">
        </div>

        <div class="kpi-grid">
          <div class="kpi-cell"><div class="kpi-val">${list.length}</div><div class="muted">Total tasks</div></div>
          <div class="kpi-cell"><div class="kpi-val">${doneCount}</div><div class="muted">Completed</div></div>
          <div class="kpi-cell"><div class="kpi-val">${list.filter((x) => x.favorite).length}</div><div class="muted">Favorites</div></div>
          <div class="kpi-cell"><div class="kpi-val">${formatBytes(totalBytes)}</div><div class="muted">Tracked volume</div></div>
        </div>

        <div class="cluster">
          <button type="button" class="chip" id="btn-fav-only" aria-pressed="${onlyFav}">Favorites only</button>
          <button type="button" class="key key--sm" id="btn-del-selected" ${selected.size ? '' : 'disabled'}>Delete selected (${selected.size})</button>
          <button type="button" class="key key--sm" id="btn-mark-read">Mark all read</button>
        </div>

        ${filtered.length ? `
          <div class="cut cut-pad">
            <div class="row-list">
              ${filtered.map((item) => `
                <div class="row-item">
                  <label class="cluster" style="cursor:pointer">
                    <input type="checkbox" data-sel="${escapeHtml(item.id)}" ${selected.has(item.id) ? 'checked' : ''}>
                    <div class="stack-xs">
                      <strong>${escapeHtml(item.title || item.filename)}</strong>
                      <span class="mono muted">${escapeHtml(item.platform)} | ${escapeHtml(item.filename || '')}</span>
                    </div>
                  </label>
                  <div class="cluster">
                    <button type="button" class="key key--sm" data-fav="${escapeHtml(item.id)}">${item.favorite ? 'Starred' : 'Star'}</button>
                    <span class="status-inline ${item.status === 'done' ? 'status-inline--ok' : 'status-inline--err'}">${escapeHtml(item.status)}</span>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : `
          <div class="empty-state">
            <strong>No download history recorded</strong>
            <p>Completed downloads and PDF exports appear here automatically.</p>
          </div>
        `}
      </div>
    `;

    container.querySelector('#hist-search').addEventListener('input', (e) => { query = e.target.value; render(); });
    container.querySelector('#btn-fav-only').addEventListener('click', () => { onlyFav = !onlyFav; render(); });

    container.querySelectorAll('[data-sel]').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(cb.dataset.sel);
        else selected.delete(cb.dataset.sel);
        render();
      });
    });

    container.querySelectorAll('[data-fav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = getHistory().map((x) => x.id === btn.dataset.fav ? { ...x, favorite: !x.favorite } : x);
        updateHistoryList(next);
        render();
      });
    });

    container.querySelector('#btn-del-selected').addEventListener('click', () => {
      const next = getHistory().filter((x) => !selected.has(x.id));
      selected.clear();
      updateHistoryList(next);
      toast('Deleted selected entries.');
      render();
    });

    container.querySelector('#btn-mark-read').addEventListener('click', () => {
      updateHistoryList(getHistory().map((x) => ({ ...x, unread: false })));
      toast('All entries marked read.');
      render();
    });
  }

  render();
  return { refresh: render };
}
