import { TOOL_REGISTRY } from './registry.js';
import { renderMediaTool } from './mediaTools.js';
import { renderPdfTool } from './pdfTools.js';
import { renderNetworkTool } from './networkTools.js';
import { escapeHtml } from '../../utils/filename.js';
import { iconSvg } from '../../utils/icons.js';

const GROUPS = [
  { id: 'discovery', label: 'Discovery & Origin' },
  { id: 'media', label: 'Video & Audio Lab' },
  { id: 'document', label: 'Image & Document Lab' },
  { id: 'privacy', label: 'Privacy & System' }
];

export function initToolsView(container, openSheet, toast, hooks = {}) {
  let query = '';

  function openTool(toolId, prefill = '') {
    const tool = TOOL_REGISTRY.find((x) => x.id === toolId) || TOOL_REGISTRY[0];
    openSheet(tool.name, (body) => {
      if (['video-compressor', 'audio-extractor', 'image-converter', 'fps-converter', 'exif-scrubber'].includes(tool.id)) {
        renderMediaTool(tool.id, body, toast);
      } else if (['pdf-compressor', 'images-to-pdf', 'pdf-to-images'].includes(tool.id)) {
        renderPdfTool(tool.id, body, toast);
      } else {
        renderNetworkTool(tool.id, body, toast, { prefill, onExtractUrl: hooks.onExtractUrl });
      }
    });
  }

  function render() {
    const q = query.toLowerCase();
    const visible = TOOL_REGISTRY.filter((t) => !q || `${t.name} ${t.desc}`.toLowerCase().includes(q));

    container.innerHTML = `
      <div class="stack-lg">
        <div class="row-between">
          <div class="stack-xs">
            <h1 class="section-heading">Tools</h1>
            <p class="section-sub">15 offline studio labs</p>
          </div>
          <input class="field-input" id="tools-search" type="search" placeholder="Filter tools" value="${escapeHtml(query)}" aria-label="Filter tools" style="max-inline-size:160px;">
        </div>

        ${GROUPS.map((g) => {
          const items = visible.filter((t) => t.category === g.id);
          if (!items.length) return '';
          return `
            <div class="stack-sm">
              <h2 class="group-label">${escapeHtml(g.label)}</h2>
              <div class="hairline-list">
                ${items.map((tool) => `
                  <button type="button" class="hairline-row" data-tool="${escapeHtml(tool.id)}">
                    <span class="cluster" style="flex-wrap:nowrap;min-inline-size:0;flex:1 1 auto;">
                      <span class="tool-icon-box">
                        ${iconSvg(tool.icon, 18)}
                        ${tool.highlight ? '<span class="tool-dot" aria-hidden="true"></span>' : ''}
                      </span>
                      <span class="stack-xs" style="min-inline-size:0;">
                        <strong>${escapeHtml(tool.name)}</strong>
                        <span class="tiny">${escapeHtml(tool.desc)}</span>
                      </span>
                    </span>
                    <span class="muted">${iconSvg('chevron', 16)}</span>
                  </button>
                `).join('')}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    container.querySelector('#tools-search').addEventListener('input', (e) => {
      query = e.target.value;
      render();
      const el = container.querySelector('#tools-search');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });

    container.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => openTool(btn.dataset.tool));
    });
  }

  render();
  return { openTool, refresh: render };
}
