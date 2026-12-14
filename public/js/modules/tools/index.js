import { TOOL_REGISTRY } from './registry.js';
import { renderMediaTool } from './mediaTools.js';
import { renderPdfTool } from './pdfTools.js';
import { renderNetworkTool } from './networkTools.js';
import { iconSvg } from '../../utils/icons.js';

export function initToolsView(container, openDialog, toast) {
  let activeCat = 'all';

  function render() {
    const items = activeCat === 'all'
      ? TOOL_REGISTRY
      : TOOL_REGISTRY.filter((t) => t.category === activeCat);

    container.innerHTML = `
      <div class="stack-lg">
        <div class="split-head">
          <div class="stack-xs">
            <h1>15 Built-in Utilities</h1>
            <p class="lead">Client-side media conversion, PDF authoring, stream sniffing, and Cloak-Waguri diagnostics.</p>
          </div>
          <div class="chip-row" role="group" aria-label="Filter tools">
            <button type="button" class="chip" data-tcat="all" aria-pressed="${activeCat === 'all'}">All (15)</button>
            <button type="button" class="chip" data-tcat="offline" aria-pressed="${activeCat === 'offline'}">Offline Media</button>
            <button type="button" class="chip" data-tcat="pdf" aria-pressed="${activeCat === 'pdf'}">PDF Suite</button>
            <button type="button" class="chip" data-tcat="network" aria-pressed="${activeCat === 'network'}">Network</button>
            <button type="button" class="chip" data-tcat="privacy" aria-pressed="${activeCat === 'privacy'}">Privacy &amp; Bypass</button>
          </div>
        </div>

        <div class="tools-grid">
          ${items.map((tool) => `
            <button type="button" class="tool-tile" data-tool-id="${tool.id}">
              <div class="tool-tile-head">
                <span class="tool-icon-box">${iconSvg(tool.icon, 18)}</span>
                <span class="status-inline status-inline--accent">${tool.badge}</span>
              </div>
              <div class="stack-xs">
                <strong>${tool.name}</strong>
                <span class="muted">${tool.desc}</span>
              </div>
            </button>
          `).join('')}
        </div>
      </div>
    `;

    container.querySelectorAll('[data-tcat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCat = btn.dataset.tcat;
        render();
      });
    });

    container.querySelectorAll('[data-tool-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = TOOL_REGISTRY.find((x) => x.id === btn.dataset.toolId);
        if (!tool) return;
        openDialog(tool.name, (bodyEl) => {
          if (['video-compressor', 'audio-extractor', 'image-converter', 'fps-converter', 'exif-scrubber'].includes(tool.id)) {
            renderMediaTool(tool.id, bodyEl, toast);
          } else if (['images-to-pdf', 'pdf-to-images', 'pdf-compressor'].includes(tool.id)) {
            renderPdfTool(tool.id, bodyEl, toast);
          } else {
            renderNetworkTool(tool.id, bodyEl, toast);
          }
        });
      });
    });
  }

  render();
}
