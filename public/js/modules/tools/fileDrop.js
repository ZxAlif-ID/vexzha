import { escapeHtml, formatBytes } from '../../utils/filename.js';
import { extractFirstUrlFromText, openSavedFile, readClipboardText, shareSavedFile } from '../../bridge/nativeBridge.js';
import { iconSvg } from '../../utils/icons.js';

export function renderFileDropHtml({ id, label, accept = '*/*', multiple = false, previewImage = false, hint = 'Tap to browse file from device' }) {
  return `
    <div>
      <label class="field-label" for="${escapeHtml(id)}">${escapeHtml(label)}</label>
      <label class="vx-file-drop" for="${escapeHtml(id)}" id="${escapeHtml(id)}-drop">
        <input class="vx-file-input" id="${escapeHtml(id)}" type="file" accept="${escapeHtml(accept)}" ${multiple ? 'multiple' : ''}>
        ${previewImage ? `<div class="vx-file-drop-preview" id="${escapeHtml(id)}-preview" hidden></div>` : `<div class="vx-file-drop-icon">${iconSvg('layers', 20)}</div>`}
        <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
          <strong id="${escapeHtml(id)}-name">${escapeHtml(hint)}</strong>
          <span class="tiny mono" id="${escapeHtml(id)}-meta">${multiple ? 'Multi-file supported' : 'Select a file to begin'}</span>
        </div>
        <span class="pill" id="${escapeHtml(id)}-btn">Browse</span>
      </label>
    </div>
  `;
}

export function wireFileDrop(container, id, onFiles) {
  const input = container.querySelector(`#${id}`);
  const drop = container.querySelector(`#${id}-drop`);
  const nameEl = container.querySelector(`#${id}-name`);
  const metaEl = container.querySelector(`#${id}-meta`);
  const prevEl = container.querySelector(`#${id}-preview`);
  if (!input || !drop) return input;

  let prevObjectUrl = '';

  const updateUi = () => {
    const files = [...(input.files || [])];
    if (prevObjectUrl) {
      URL.revokeObjectURL(prevObjectUrl);
      prevObjectUrl = '';
    }
    if (!files.length) {
      drop.classList.remove('has-file');
      if (prevEl) { prevEl.hidden = true; prevEl.innerHTML = ''; }
      return;
    }
    drop.classList.add('has-file');
    const totalBytes = files.reduce((s, f) => s + (f.size || 0), 0);
    if (nameEl) {
      nameEl.textContent = files.length === 1 ? files[0].name : `${files.length} files selected`;
    }
    if (metaEl) {
      metaEl.textContent = `${formatBytes(totalBytes)}${files.length === 1 && files[0].type ? ` · ${files[0].type}` : ''}`;
    }
    if (prevEl && files[0]?.type?.startsWith('image/')) {
      prevObjectUrl = URL.createObjectURL(files[0]);
      prevEl.hidden = false;
      prevEl.innerHTML = `<img src="${escapeHtml(prevObjectUrl)}" alt="Preview">`;
    } else if (prevEl) {
      prevEl.hidden = true;
      prevEl.innerHTML = '';
    }
    onFiles?.(files);
  };

  input.addEventListener('change', updateUi);
  return input;
}

export function renderSavedBanner(slotEl, res, extraText = '') {
  if (!slotEl || !res) return;
  const displayPath = res.displayPath || res.filename || 'Saved to Vexzha';
  const sizeStr = res.bytes ? formatBytes(res.bytes) : '';
  slotEl.innerHTML = `
    <div class="saved-banner">
      <div class="row-between">
        <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
          <strong>${escapeHtml(res.filename || 'Export ready')}</strong>
          <span class="tiny mono">${escapeHtml(displayPath)}${sizeStr ? ` · ${sizeStr}` : ''}${extraText ? ` · ${escapeHtml(extraText)}` : ''}</span>
        </div>
        <span class="pill pill--ok">Saved</span>
      </div>
      ${res.uri ? `
        <div class="cluster">
          <button type="button" class="btn btn--sm btn--primary" data-sb-open="1">Open File</button>
          <button type="button" class="btn btn--sm" data-sb-share="1">Share</button>
        </div>
      ` : ''}
    </div>
  `;
  slotEl.querySelector('[data-sb-open]')?.addEventListener('click', () => openSavedFile(res.uri, res.mime || '*/*'));
  slotEl.querySelector('[data-sb-share]')?.addEventListener('click', () => shareSavedFile(res.uri, res.mime || '*/*', res.filename || 'Media'));
}

export function wirePasteButton(btnEl, inputEl, toast, { extractUrl = true } = {}) {
  if (!btnEl || !inputEl) return;
  btnEl.addEventListener('click', async () => {
    const raw = (await readClipboardText()).trim();
    if (!raw) return toast('Clipboard is empty.', 'error');
    inputEl.value = extractUrl ? (extractFirstUrlFromText(raw) || raw) : raw;
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    toast('Pasted from clipboard.');
  });
}
