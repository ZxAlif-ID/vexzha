import { TOOL_REGISTRY } from './registry.js';
import { renderMediaTool } from './mediaTools.js';
import { renderPdfTool } from './pdfTools.js';
import { renderNetworkTool } from './networkTools.js';
import { escapeHtml } from '../../utils/filename.js';
import { iconSvg } from '../../utils/icons.js';
import { t } from '../../i18n/index.js';

const GROUPS = [
  { id: 'discovery', label: 'Discovery', icon: 'lens' },
  { id: 'media', label: 'Video & Audio', icon: 'video' },
  { id: 'document', label: 'Image & PDF', icon: 'pdf' },
  { id: 'privacy', label: 'Privacy & Network', icon: 'shield' }
];

export function initToolsView(container, openSheet, toast, hooks = {}) {
  let query = '';
  let activeToolId = '';

  container.innerHTML = `
    <div id="tools-list-wrap" class="stack-md">
      <div class="row-between">
        <h1 class="section-heading">${escapeHtml(t('navTools'))}</h1>
        <span class="platform-count-pill mono">${TOOL_REGISTRY.length}</span>
      </div>
      <div class="search-box">
        <span class="search-box-icon">${iconSvg('search', 16)}</span>
        <input class="field-input" id="tools-search" type="search" placeholder="Search studio tools..." aria-label="Filter tools">
      </div>
      <div id="tools-groups-slot" class="stack-lg"></div>
    </div>
    <div id="tools-sub-view" class="tool-sub-view" hidden>
      <div class="tool-sub-header">
        <button type="button" class="icon-circle-btn tool-sub-back" id="tool-sub-back" aria-label="Back">${iconSvg('arrowLeft', 18)}</button>
        <h2 class="tool-sub-title" id="tool-sub-title">Tool</h2>
      </div>
      <div id="tool-sub-body" class="stack-md"></div>
    </div>
  `;

  const listWrap = container.querySelector('#tools-list-wrap');
  const groupsSlot = container.querySelector('#tools-groups-slot');
  const searchInp = container.querySelector('#tools-search');
  const subView = container.querySelector('#tools-sub-view');
  const subTitle = container.querySelector('#tool-sub-title');
  const subBody = container.querySelector('#tool-sub-body');
  const backBtn = container.querySelector('#tool-sub-back');

  function closeTool() {
    activeToolId = '';
    subBody.innerHTML = '';
    subView.hidden = true;
    listWrap.hidden = false;
  }

  function openTool(toolId, prefill = '') {
    const tool = TOOL_REGISTRY.find((x) => x.id === toolId) || TOOL_REGISTRY[0];
    activeToolId = tool.id;
    subTitle.textContent = tool.name;
    subBody.innerHTML = '';
    listWrap.hidden = true;
    subView.hidden = false;

    if (['video-compressor', 'audio-extractor', 'image-converter', 'fps-converter', 'exif-scrubber'].includes(tool.id)) {
      renderMediaTool(tool.id, subBody, toast);
    } else if (['pdf-compressor', 'images-to-pdf', 'pdf-to-images'].includes(tool.id)) {
      renderPdfTool(tool.id, subBody, toast);
    } else {
      renderNetworkTool(tool.id, subBody, toast, { prefill, onExtractUrl: hooks.onExtractUrl });
    }
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderGroups() {
    const q = query.trim().toLowerCase();
    const visible = TOOL_REGISTRY.filter((item) => !q || `${item.name} ${item.desc}`.toLowerCase().includes(q));

    groupsSlot.innerHTML = GROUPS.map((g) => {
      const items = visible.filter((item) => item.category === g.id);
      if (!items.length) return '';
      return `
        <section class="exp-group">
          <div class="exp-group-head">
            ${iconSvg(g.icon, 16)}
            <h2>${escapeHtml(g.label)}</h2>
          </div>
          <div class="tools-grid-2col">
            ${items.map((tool) => `
              <button type="button" class="tool-grid-card" data-tool="${escapeHtml(tool.id)}">
                <span class="tool-icon-box">${iconSvg(tool.icon, 20)}</span>
                <div class="stack-xs" style="min-inline-size:0;inline-size:100%;">
                  <strong class="tool-card-title">${escapeHtml(tool.name)}</strong>
                  <span class="tool-card-sub">${escapeHtml(tool.desc)}</span>
                </div>
              </button>
            `).join('')}
          </div>
        </section>
      `;
    }).join('') || `<div class="empty-box"><div class="empty-icon-circle">${iconSvg('search', 22)}</div><strong>No matching tools</strong><p class="tiny">Try another keyword.</p></div>`;

    groupsSlot.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => openTool(btn.dataset.tool));
    });
  }

  searchInp.addEventListener('input', (e) => {
    query = e.target.value;
    renderGroups();
  });

  backBtn.addEventListener('click', closeTool);

  renderGroups();
  return {
    openTool,
    closeTool,
    isSubViewOpen: () => Boolean(activeToolId),
    refresh: () => {
      if (!activeToolId) renderGroups();
    }
  };
}
