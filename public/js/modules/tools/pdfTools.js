import { formatBytes } from '../../utils/filename.js';
import { getSettings } from '../../utils/storage.js';
import { buildPdfFromImages, buildPdfFromJpegs } from '../../utils/pdfWriter.js';
import { bytesToBase64, getVexzhaMedia, saveBytesToDevice } from '../../bridge/nativeBridge.js';
import { renderFileDropHtml, renderSavedBanner, wireFileDrop } from './fileDrop.js';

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

    const fileInput = wireFileDrop(container, 't-i2p-files');
    container.querySelector('#t-i2p-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const files = [...(fileInput.files || [])];
      if (!files.length) return toast('Pick at least one image.', 'error');
      const savedSlot = container.querySelector('#t-i2p-saved');
      btn.disabled = true;
      savedSlot.innerHTML = '';
      try {
        const frames = [];
        for (const f of files) {
          frames.push({ bytes: new Uint8Array(await f.arrayBuffer()) });
        }
        const preset = container.querySelector('#t-i2p-preset').value;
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
        ${renderFileDropHtml({
          id: 't-pc-file',
          label: 'Select PDF document',
          accept: 'application/pdf,.pdf',
          hint: 'Pick a .pdf file'
        })}
        <div>
          <label class="field-label" for="t-pc-preset">Compression profile</label>
          <select class="field-select" id="t-pc-preset">
            <option value="0.8">Light (80% JPEG)</option>
            <option value="0.6" selected>Balanced (60% JPEG)</option>
            <option value="0.4">Smallest (40% JPEG)</option>
          </select>
        </div>
        <button type="button" class="btn btn--primary" id="t-pc-run">Compress PDF</button>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-pc-stat">Uses native Android PdfRenderer or JPEG frame recompression.</div></div>
        <div id="t-pc-saved"></div>
      </div>
    `;

    const fileInput = wireFileDrop(container, 't-pc-file');
    container.querySelector('#t-pc-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = fileInput.files?.[0];
      if (!file) return toast('Select a PDF first.', 'error');
      const statEl = container.querySelector('#t-pc-stat');
      const savedSlot = container.querySelector('#t-pc-saved');
      btn.disabled = true;
      savedSlot.innerHTML = '';
      statEl.textContent = 'Compressing PDF...';
      let nativeErr = '';
      try {
        const q = Number(container.querySelector('#t-pc-preset').value) || 0.6;
        const raw = new Uint8Array(await file.arrayBuffer());
        const nativeMedia = getVexzhaMedia();
        if (nativeMedia?.compressPdf) {
          try {
            const payload = file.path
              ? { path: file.path, quality: Math.round(q * 100) }
              : { base64: bytesToBase64(raw), filename: file.name, quality: Math.round(q * 100) };
            const out = await nativeMedia.compressPdf(payload);
            if (out?.ok) {
              statEl.textContent = `${formatBytes(raw.length)} -> ${formatBytes(out.bytes || 0)}`;
              renderSavedBanner(savedSlot, out);
              toast('Compressed via native PdfRenderer.');
              return;
            }
          } catch (e) {
            nativeErr = e?.message || '';
          }
        }

        const rawFrames = extractJpegFramesFromPdfBytes(raw);
        if (!rawFrames.length) {
          const msg = nativeErr || 'Vector/text PDF compression requires native Android PdfRenderer (open in Android APK).';
          statEl.textContent = msg;
          return toast(msg, 'error');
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
        const saved = await saveBytesToDevice(outPdf, `${file.name.replace(/\.pdf$/i, '')}_compressed.pdf`, 'application/pdf', settings.storageFolder, { saveToPhotos: false, notify: true });
        statEl.textContent = `${formatBytes(raw.length)} -> ${formatBytes(outPdf.length)}`;
        renderSavedBanner(savedSlot, saved);
        toast('Compressed PDF saved.');
      } catch (err) {
        statEl.textContent = err?.message || 'PDF compression failed.';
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
    const fileInput = wireFileDrop(container, 't-p2i-file');
    container.querySelector('#t-p2i-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = fileInput.files?.[0];
      if (!file) return toast('Select a PDF first.', 'error');
      const savedSlot = container.querySelector('#t-p2i-saved');
      const outGrid = container.querySelector('#t-p2i-out');
      btn.disabled = true;
      savedSlot.innerHTML = '';
      outGrid.innerHTML = '';
      let nativeErr = '';
      try {
        const scale = Number(container.querySelector('#t-p2i-scale').value) || 2;
        const bytes = new Uint8Array(await file.arrayBuffer());
        const nativeMedia = getVexzhaMedia();
        if (nativeMedia?.renderPdfPages) {
          try {
            const payload = file.path
              ? { path: file.path, scale }
              : { base64: bytesToBase64(bytes), scale };
            const res = await nativeMedia.renderPdfPages(payload);
            if (res?.pages?.length) {
              outGrid.innerHTML = res.pages.map((p, i) => `
                <div class="carousel-thumb"><img src="data:image/png;base64,${p}" alt="Page ${i + 1}" decoding="async"></div>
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
          } catch (e) {
            nativeErr = e?.message || '';
          }
        }
        const frames = extractJpegFramesFromPdfBytes(bytes);
        if (!frames.length) {
          return toast(nativeErr || 'Vector PDF page rendering requires native Android APK.', 'error');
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
