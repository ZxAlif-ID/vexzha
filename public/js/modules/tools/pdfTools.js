import { formatBytes } from '../../utils/filename.js';
import { getSettings } from '../../utils/storage.js';
import { buildPdfFromImages, buildPdfFromJpegs } from '../../utils/pdfWriter.js';
import {
  bytesToBase64,
  getVexzhaMedia,
  imagesToPdf,
  isWebPreviewSimulator,
  pdfMerge,
  pdfSplit,
  saveBytesToDevice
} from '../../bridge/nativeBridge.js';
import { MAX_WEB_FALLBACK_BYTES, readWebFileBytesCapped, renderFileDropHtml, renderSavedBanner, wireFileDrop } from './fileDrop.js';

export function extractJpegFramesFromPdfBytes(pdfBytes) {
  const frames = [];
  for (let i = 0; i < pdfBytes.length - 4; i++) {
    if (pdfBytes[i] === 0xff && pdfBytes[i + 1] === 0xd8 && pdfBytes[i + 2] === 0xff) {
      for (let j = i + 4; j < pdfBytes.length - 1; j++) {
        if (pdfBytes[j] === 0xff && pdfBytes[j + 1] === 0xd9) {
          frames.push(pdfBytes.slice(i, j + 2));
          i = j + 1;
          break;
        }
      }
    }
  }
  return frames;
}

export function renderPdfTool(toolId, container, toast) {
  const settings = getSettings();

  if (toolId === 'images-to-pdf') {
    container.innerHTML = `
      <div class="stack-md">
        ${renderFileDropHtml({
          id: 't-i2p-files',
          label: 'Select images (JPG, PNG, WebP)',
          accept: 'image/*',
          multiple: true,
          previewImage: true,
          hint: 'Pick one or more images'
        })}
        <div>
          <label class="field-label" for="t-i2p-preset">Page layout</label>
          <select class="field-select" id="t-i2p-preset">
            <option value="fit">Fit to image bounds</option>
            <option value="a4">A4 Document</option>
            <option value="letter">US Letter</option>
          </select>
        </div>
        <button type="button" class="btn btn--primary" id="t-i2p-run">Create PDF</button>
        <div id="t-i2p-saved"></div>
      </div>
    `;

    const fileDrop = wireFileDrop(container, 't-i2p-files');
    container.querySelector('#t-i2p-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const files = fileDrop.getFiles();
      if (!files.length) return toast('Pick at least one image.', 'error');
      const savedSlot = container.querySelector('#t-i2p-saved');
      const preset = container.querySelector('#t-i2p-preset').value;
      btn.disabled = true;
      savedSlot.innerHTML = '';
      try {
        const uris = files.map((f) => f.uri || f.path).filter(Boolean);
        if (uris.length === files.length) {
          const nativeRes = await imagesToPdf({ uris, preset, filename: `vexzha_pack_${uris.length}p.pdf` });
          if (nativeRes?.ok) {
            renderSavedBanner(savedSlot, nativeRes, `${uris.length} pages`);
            toast(`Created PDF (${uris.length} pages).`);
            return;
          }
        }
        const totalSize = files.reduce((s, f) => s + (Number(f.size) || 0), 0);
        if (totalSize > MAX_WEB_FALLBACK_BYTES) {
          throw new Error(`Browser preview supports files up to ${formatBytes(MAX_WEB_FALLBACK_BYTES)}.`);
        }
        const frames = [];
        for (const f of files) {
          const b = await readWebFileBytesCapped(f);
          if (b) frames.push({ bytes: b });
        }
        const pdfBytes = await buildPdfFromImages(frames, { preset });
        const res = await saveBytesToDevice(pdfBytes, `vexzha_pack_${frames.length}p.pdf`, 'application/pdf', settings.storageFolder, { saveToPhotos: false, notify: true });
        renderSavedBanner(savedSlot, res, `${frames.length} pages`);
        toast(`Created PDF (${frames.length} pages, ${formatBytes(pdfBytes.length)})`);
      } catch (err) {
        toast(err?.message || 'PDF creation failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
    return;
  }

  if (toolId === 'pdf-compressor') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-pc-op">Document operation</label>
          <select class="field-select" id="t-pc-op">
            <option value="compress" selected>Compress PDF</option>
            <option value="merge">Merge Multiple PDFs</option>
            <option value="split">Split Page Range</option>
          </select>
        </div>
        <div id="t-pc-drop-single">
          ${renderFileDropHtml({
            id: 't-pc-file',
            label: 'Select PDF document',
            accept: 'application/pdf,.pdf',
            hint: 'Pick a .pdf file'
          })}
        </div>
        <div id="t-pc-drop-multi" hidden>
          ${renderFileDropHtml({
            id: 't-pc-files',
            label: 'Select PDFs to merge (2 or more)',
            accept: 'application/pdf,.pdf',
            multiple: true,
            hint: 'Pick PDF files'
          })}
        </div>
        <div id="t-pc-comp-opt">
          <label class="field-label" for="t-pc-preset">Compression profile</label>
          <select class="field-select" id="t-pc-preset">
            <option value="0.8">Light (80% JPEG)</option>
            <option value="0.6" selected>Balanced (60% JPEG)</option>
            <option value="0.4">Smallest (40% JPEG)</option>
          </select>
        </div>
        <div id="t-pc-split-opt" hidden>
          <label class="field-label" for="t-pc-pages">Page range (e.g. 1-5 or 2,4,6)</label>
          <input class="field-input mono" id="t-pc-pages" type="text" value="1-3" placeholder="1-5">
        </div>
        <button type="button" class="btn btn--primary" id="t-pc-run">Run PDF Action</button>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-pc-stat">Uses native Android PdfRenderer/PdfDocument on device. Browser preview handles files up to 25 MB.</div></div>
        <div id="t-pc-saved"></div>
      </div>
    `;

    const opSel = container.querySelector('#t-pc-op');
    const singleDrop = wireFileDrop(container, 't-pc-file');
    const multiDrop = wireFileDrop(container, 't-pc-files');

    opSel.addEventListener('change', () => {
      const op = opSel.value;
      container.querySelector('#t-pc-drop-single').hidden = op === 'merge';
      container.querySelector('#t-pc-drop-multi').hidden = op !== 'merge';
      container.querySelector('#t-pc-comp-opt').hidden = op !== 'compress';
      container.querySelector('#t-pc-split-opt').hidden = op !== 'split';
    });

    container.querySelector('#t-pc-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const op = opSel.value;
      const statEl = container.querySelector('#t-pc-stat');
      const savedSlot = container.querySelector('#t-pc-saved');
      btn.disabled = true;
      savedSlot.innerHTML = '';

      try {
        if (op === 'merge') {
          const files = multiDrop.getFiles();
          const uris = files.map((f) => f.uri || f.path).filter(Boolean);
          if (files.length < 2) throw new Error('Select at least 2 PDF files.');
          if (!uris.length && !isWebPreviewSimulator()) throw new Error('PDF merge requires native Android content:// URIs.');
          statEl.textContent = `Merging ${files.length} PDFs...`;
          const out = await pdfMerge({ uris: uris.length ? uris : files.map((f) => f.name), filename: `vexzha_merged_${files.length}.pdf` });
          if (!out?.ok) throw new Error(out?.error || 'PDF merge failed.');
          statEl.textContent = `Merged ${files.length} files (${formatBytes(out.bytes || 0)})`;
          renderSavedBanner(savedSlot, out);
          toast('Merged PDFs cleanly.');
          return;
        }

        const file = singleDrop.getFiles()[0];
        if (!file) throw new Error('Select a PDF first.');
        const uri = file.uri || file.path || '';

        if (op === 'split') {
          const pages = container.querySelector('#t-pc-pages').value.trim() || '1';
          if (!uri && !isWebPreviewSimulator()) throw new Error('PDF split requires native Android content:// URI.');
          statEl.textContent = `Extracting pages (${pages})...`;
          const out = await pdfSplit({ uri: uri || file.name, pages, filename: `split_${pages.replace(/[^0-9,-]/g, '_')}.pdf` });
          if (!out?.ok) throw new Error(out?.error || 'PDF split failed.');
          statEl.textContent = `Saved split PDF (${formatBytes(out.bytes || 0)})`;
          renderSavedBanner(savedSlot, out);
          toast('Split PDF saved.');
          return;
        }

        statEl.textContent = 'Compressing PDF...';
        const q = Number(container.querySelector('#t-pc-preset').value) || 0.6;
        const nativeMedia = getVexzhaMedia();
        if (uri && nativeMedia?.compressPdf) {
          const out = await nativeMedia.compressPdf({ uri, path: uri, quality: Math.round(q * 100) });
          if (out?.ok) {
            statEl.textContent = `Saved ${out.filename} (${formatBytes(out.bytes || 0)})`;
            renderSavedBanner(savedSlot, out);
            toast('Compressed via native PdfRenderer.');
            return;
          }
          throw new Error(out?.error || 'Native PDF compression failed.');
        }

        const raw = await readWebFileBytesCapped(file);
        if (nativeMedia?.compressPdf) {
          try {
            const out = await nativeMedia.compressPdf({ base64: bytesToBase64(raw), filename: file.name, quality: Math.round(q * 100) });
            if (out?.ok) {
              statEl.textContent = `${formatBytes(raw.length)} -> ${formatBytes(out.bytes || 0)}`;
              renderSavedBanner(savedSlot, out);
              toast('Compressed via native PdfRenderer.');
              return;
            }
          } catch {}
        }

        const rawFrames = extractJpegFramesFromPdfBytes(raw);
        if (!rawFrames.length) {
          throw new Error('Vector/text PDF compression requires native Android PdfRenderer.');
        }
        const recompressed = [];
        for (const frame of rawFrames) {
          const bmp = await createImageBitmap(new Blob([frame], { type: 'image/jpeg' }));
          const canvas = document.createElement('canvas');
          canvas.width = bmp.width;
          canvas.height = bmp.height;
          canvas.getContext('2d').drawImage(bmp, 0, 0);
          bmp.close();
          const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
          if (!blob) throw new Error('JPEG recompression failed.');
          recompressed.push({ bytes: new Uint8Array(await blob.arrayBuffer()) });
        }
        const outPdf = buildPdfFromJpegs(recompressed, { preset: 'fit' });
        const saved = await saveBytesToDevice(outPdf, `${(file.name || 'doc').replace(/\.pdf$/i, '')}_compressed.pdf`, 'application/pdf', settings.storageFolder, { saveToPhotos: false, notify: true });
        statEl.textContent = `${formatBytes(raw.length)} -> ${formatBytes(outPdf.length)}`;
        renderSavedBanner(savedSlot, saved);
        toast('Compressed PDF saved.');
      } catch (err) {
        statEl.textContent = err?.message || 'PDF action failed.';
        toast(statEl.textContent, 'error');
      } finally {
        btn.disabled = false;
      }
    });
    return;
  }

  if (toolId === 'pdf-to-images') {
    container.innerHTML = `
      <div class="stack-md">
        ${renderFileDropHtml({
          id: 't-p2i-file',
          label: 'Select PDF document',
          accept: 'application/pdf,.pdf',
          hint: 'Pick a .pdf file'
        })}
        <div>
          <label class="field-label" for="t-p2i-scale">Render scale</label>
          <select class="field-select" id="t-p2i-scale">
            <option value="1.5">1.5x (Fast)</option>
            <option value="2" selected>2.0x (Sharp)</option>
            <option value="3">3.0x (Ultra Print)</option>
          </select>
        </div>
        <button type="button" class="btn btn--primary" id="t-p2i-run">Render Pages</button>
        <div id="t-p2i-out" class="carousel-strip"></div>
        <div id="t-p2i-saved"></div>
      </div>
    `;
    const fileDrop = wireFileDrop(container, 't-p2i-file');
    container.querySelector('#t-p2i-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = fileDrop.getFiles()[0];
      if (!file) return toast('Select a PDF first.', 'error');
      const savedSlot = container.querySelector('#t-p2i-saved');
      const outGrid = container.querySelector('#t-p2i-out');
      btn.disabled = true;
      savedSlot.innerHTML = '';
      outGrid.innerHTML = '';
      try {
        const scale = Number(container.querySelector('#t-p2i-scale').value) || 2;
        const uri = file.uri || file.path || '';
        const nativeMedia = getVexzhaMedia();
        if (uri && nativeMedia?.renderPdfPages) {
          const res = await nativeMedia.renderPdfPages({ uri, path: uri, scale });
          if (res?.pages?.length) {
            outGrid.innerHTML = res.pages.map((p, i) => `
              <div class="carousel-thumb"><img src="data:image/png;base64,${p}" alt="Page ${i + 1}" loading="lazy" decoding="async"></div>
            `).join('');
            renderSavedBanner(savedSlot, {
              filename: `${res.count || res.pages.length} rendered PNG pages`,
              displayPath: res.displayPath || 'Pictures/Vexzha/',
              uri: res.uri || '',
              mime: 'image/png'
            });
            toast(`Rendered ${res.count || res.pages.length} pages natively.`);
            return;
          }
          throw new Error(res?.error || 'Native PdfRenderer failed.');
        }

        const bytes = await readWebFileBytesCapped(file);
        if (nativeMedia?.renderPdfPages) {
          try {
            const res = await nativeMedia.renderPdfPages({ base64: bytesToBase64(bytes), scale });
            if (res?.pages?.length) {
              outGrid.innerHTML = res.pages.map((p, i) => `
                <div class="carousel-thumb"><img src="data:image/png;base64,${p}" alt="Page ${i + 1}" loading="lazy" decoding="async"></div>
              `).join('');
              renderSavedBanner(savedSlot, {
                filename: `${res.count || res.pages.length} rendered PNG pages`,
                displayPath: res.displayPath || 'Pictures/Vexzha/',
                uri: res.uri || '',
                mime: 'image/png'
              });
              toast(`Rendered ${res.count || res.pages.length} pages natively.`);
              return;
            }
          } catch {}
        }
        const frames = extractJpegFramesFromPdfBytes(bytes);
        if (!frames.length) {
          return toast('Vector PDF page rendering requires native Android APK.', 'error');
        }
        let lastSaved = null;
        for (let idx = 0; idx < frames.length; idx++) {
          lastSaved = await saveBytesToDevice(frames[idx], `page_${idx + 1}.jpg`, 'image/jpeg', settings.storageFolder, { saveToPhotos: true, notify: idx === frames.length - 1 });
        }
        if (lastSaved) renderSavedBanner(savedSlot, lastSaved, `${frames.length} pages`);
        toast(`Saved ${frames.length} extracted pages.`);
      } catch (err) {
        toast(err?.message || 'PDF render failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }
}
