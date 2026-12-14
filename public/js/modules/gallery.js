import { escapeHtml, formatBytes } from '../utils/filename.js';
import { getGalleryItems, getSettings, isAgeConfirmed, removeGalleryItem } from '../utils/storage.js';

export function initGalleryView(container, openDialog, toast) {
  let filterCat = 'all';
  let query = '';

  function render() {
    const allowAdult = getSettings().showAdult && isAgeConfirmed();
    const all = getGalleryItems().filter((x) => !x.isAdult || allowAdult);
    const items = all.filter((x) => {
      if (filterCat !== 'all' && x.category !== filterCat) return false;
      if (query && !`${x.title} ${x.platform} ${x.filename}`.toLowerCase().includes(query.toLowerCase())) return false;
      return true;
    });

    container.innerHTML = `
      <div class="stack-lg">
        <div class="split-head">
          <div class="stack-xs">
            <h1>Local Gallery</h1>
            <p class="lead">Saved videos, audio tracks, photos, and PDFs stored on this device.</p>
          </div>
          <input class="input" id="gal-search" style="max-inline-size:240px" placeholder="Search saved media" value="${escapeHtml(query)}" aria-label="Search gallery">
        </div>

        <div class="chip-row">
          ${['all', 'video', 'audio', 'image', 'pdf'].map((c) => `
            <button type="button" class="chip" data-gcat="${c}" aria-pressed="${filterCat === c}">${c.charAt(0).toUpperCase() + c.slice(1)}</button>
          `).join('')}
        </div>

        ${items.length ? `
          <div class="gallery-grid">
            ${items.map((item) => `
              <article class="media-card">
                <div class="media-card-thumb">
                  ${item.category === 'image' ? `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.title)}">` : `<span class="mono muted">${escapeHtml(item.category.toUpperCase())}</span>`}
                </div>
                <div class="media-card-body">
                  <strong>${escapeHtml(item.title)}</strong>
                  <span class="muted">${escapeHtml(item.platform)} | ${formatBytes(item.filesize || 0)}</span>
                  <div class="cluster">
                    <button type="button" class="key key--sm key--primary" data-play="${escapeHtml(item.id)}">Open</button>
                    <button type="button" class="key key--sm" data-del="${escapeHtml(item.id)}">Delete</button>
                  </div>
                </div>
              </article>
            `).join('')}
          </div>
        ` : `
          <div class="empty-state">
            <strong>No saved items match this filter</strong>
            <p>Download any media from Home or run an offline PDF/audio tool to populate your gallery.</p>
          </div>
        `}
      </div>
    `;

    container.querySelector('#gal-search').addEventListener('input', (e) => {
      query = e.target.value;
      render();
    });

    container.querySelectorAll('[data-gcat]').forEach((btn) => {
      btn.addEventListener('click', () => { filterCat = btn.dataset.gcat; render(); });
    });

    container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        removeGalleryItem(btn.dataset.del);
        toast('Removed from gallery.');
        render();
      });
    });

    container.querySelectorAll('[data-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = items.find((x) => x.id === btn.dataset.play);
        if (!item) return;
        openDialog(item.title, (body) => {
          if (item.category === 'video') {
            body.innerHTML = `<div class="stack-sm"><video id="vx-player" controls src="${escapeHtml(item.url)}" style="inline-size:100%;border-radius:8px"></video><div class="cluster"><button type="button" class="key key--sm" id="seek-back">-10s</button><button type="button" class="key key--sm" id="seek-fwd">+10s</button></div></div>`;
            const v = body.querySelector('#vx-player');
            body.querySelector('#seek-back').addEventListener('click', () => { v.currentTime = Math.max(0, v.currentTime - 10); });
            body.querySelector('#seek-fwd').addEventListener('click', () => { v.currentTime += 10; });
          } else if (item.category === 'audio') {
            body.innerHTML = `<audio controls src="${escapeHtml(item.url)}" style="inline-size:100%"></audio>`;
          } else {
            body.innerHTML = `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.title)}" style="inline-size:100%;border-radius:8px">`;
          }
        });
      });
    });
  }

  render();
  return { refresh: render };
}
