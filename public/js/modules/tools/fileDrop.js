import { escapeHtml, formatBytes } from '../../utils/filename.js';
import {
  extractFirstUrlFromText,
  getVexzhaNative,
  openSavedFile,
  pickFile,
  readClipboardText,
  shareSavedFile
} from '../../bridge/nativeBridge.js';
import { iconSvg } from '../../utils/icons.js';

export const MAX_WEB_FALLBACK_BYTES = 25 * 1024 * 1024;

export function renderFileDropHtml({ id, label, accept = '*/*', multiple = false, previewImage = false, hint = 'Tap to browse file' }) {
  return `
    <div>
      <label class="field-label" for="${escapeHtml(id)}">${escapeHtml(label)}</label>
      <label class="vx-file-drop" for="${escapeHtml(id)}" id="${escapeHtml(id)}-drop">
        <input class="vx-file-input" id="${escapeHtml(id)}" type="file" accept="${escapeHtml(accept)}" ${multiple ? 'multiple' : ''}>
        ${previewImage ? `<div class="vx-file-drop-preview" id="${escapeHtml(id)}-preview" hidden></div>` : ''}
        <div class="vx-file-drop-icon" id="${escapeHtml(id)}-icon">${iconSvg(previewImage ? 'image' : 'upload', 20)}</div>
        <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
          <strong id="${escapeHtml(id)}-name">${escapeHtml(hint)}</strong>
          <span class="tiny" id="${escapeHtml(id)}-meta">${multiple ? 'Tap to pick one or more files from device' : 'Tap to choose photo, video, or PDF'}</span>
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
  const iconEl = container.querySelector(`#${id}-icon`);
  if (!input || !drop) return { input, getFiles: () => [] };

  let prevObjectUrl = '';
  let selectedFiles = [];

  const applyFiles = (files) => {
    selectedFiles = files || [];
    if (prevObjectUrl) {
      URL.revokeObjectURL(prevObjectUrl);
      prevObjectUrl = '';
    }
    if (!selectedFiles.length) {
      drop.classList.remove('has-file');
      if (iconEl) iconEl.hidden = false;
      if (prevEl) { prevEl.hidden = true; prevEl.innerHTML = ''; }
      return;
    }
    drop.classList.add('has-file');
    const totalBytes = selectedFiles.reduce((s, f) => s + (Number(f.size) || 0), 0);
    const hasNativeUri = selectedFiles.some((f) => Boolean(f.uri || f.path));
    if (nameEl) {
      nameEl.textContent = selectedFiles.length === 1 ? (selectedFiles[0].name || 'Selected file') : `${selectedFiles.length} files selected`;
    }
    if (metaEl) {
      const sizeStr = totalBytes ? formatBytes(totalBytes) : (hasNativeUri ? 'Native URI' : '');
      metaEl.textContent = [sizeStr, selectedFiles.length === 1 ? (selectedFiles[0].mime || selectedFiles[0].type || '') : ''].filter(Boolean).join(' · ') || 'Ready';
    }
    const first = selectedFiles[0];
    if (prevEl && first && ((first.type || first.mime || '').startsWith('image/')) && typeof first.arrayBuffer === 'function') {
      prevObjectUrl = URL.createObjectURL(first);
      if (iconEl) iconEl.hidden = true;
      prevEl.hidden = false;
      prevEl.innerHTML = `<img src="${escapeHtml(prevObjectUrl)}" alt="Preview">`;
    } else if (prevEl) {
      if (iconEl) iconEl.hidden = false;
      prevEl.hidden = true;
      prevEl.innerHTML = '';
    }
    onFiles?.(selectedFiles);
  };

  input.addEventListener('change', () => {
    applyFiles([...(input.files || [])]);
  });

  if (getVexzhaNative()?.pickFile) {
    drop.addEventListener('click', async (ev) => {
      ev.preventDefault();
      const res = await pickFile({ accept: input.accept || '*/*', multiple: input.multiple });
      if (res?.ok && res.files?.length) {
        applyFiles(res.files);
      }
    });
  }

  return {
    input,
    getFiles: () => selectedFiles
  };
}

export async function readWebFileBytesCapped(file, capBytes = MAX_WEB_FALLBACK_BYTES) {
  if (!file) throw new Error('No file selected.');
  if (file.uri || file.path) {
    return null; // Caller should pass native content:// URI directly
  }
  if (typeof file.size === 'number' && file.size > capBytes) {
    throw new Error(`Browser preview supports files up to ${formatBytes(capBytes)}. Use the native app for larger files.`);
  }
  if (typeof file.arrayBuffer !== 'function') {
    throw new Error('File stream unavailable in this context.');
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf.length > capBytes) {
    throw new Error(`File exceeds ${formatBytes(capBytes)} browser preview limit.`);
  }
  return buf;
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
