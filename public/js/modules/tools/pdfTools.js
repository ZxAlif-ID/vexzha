import { formatBytes } from '../../utils/filename.js';
import { buildPdfFromJpegs } from '../../utils/pdfWriter.js';
import { saveBlobToBrowser, saveBytesToDevice } from '../../bridge/nativeBridge.js';

async function fileToJpegFrame(file, maxWidth = 0, quality = 0.9) {
  const raw = new Uint8Array(await file.arrayBuffer());
  if (!maxWidth && quality >= 0.95 && raw[0] === 0xff && raw[1] === 0xd8) {
    return { bytes: raw };
  }
  const bmp = await createImageBitmap(file);
  const w = maxWidth > 0 && maxWidth < bmp.width ? maxWidth : bmp.width;
  const h = Math.round(bmp.height * (w / bmp.width));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: w, height: h };
}

export function renderPdfTool(toolId, container, toast) {
  if (toolId === 'images-to-pdf') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-pdf-imgs">Select images (JPG, PNG, WebP)</label>
          <input class="input" id="t-pdf-imgs" type="file" accept="image/*" multiple>
        </div>
        <label class="field">
          <span class="field-label">Page layout preset</span>
          <select class="select" id="t-pdf-preset">
            <option value="fit">Fit to each image</option>
            <option value="a4">A4 portrait</option>
            <option value="letter">US Letter</option>
          </select>
        </label>
        <button type="button" class="key key--primary" id="t-pdf-build">Build offline PDF</button>
        <p class="muted" id="t-pdf-status">Built cleanly in-memory using pure-JS PDF 1.4 writer.</p>
      </div>
    `;

    container.querySelector('#t-pdf-build').addEventListener('click', async () => {
      const files = [...(container.querySelector('#t-pdf-imgs').files || [])];
      if (!files.length) return toast('Select at least one image.', 'error');
      const preset = container.querySelector('#t-pdf-preset').value;
      const frames = [];
      for (const f of files) frames.push(await fileToJpegFrame(f));
      const pdfBytes = buildPdfFromJpegs(frames, { preset });
      await saveBytesToDevice(pdfBytes, `vexzha_${files.length}pages.pdf`, 'application/pdf');
      container.querySelector('#t-pdf-status').textContent = `Built PDF (${frames.length} pages, ${formatBytes(pdfBytes.length)})`;
      toast('PDF exported successfully.', 'success');
    });
    return;
  }

  if (toolId === 'pdf-to-images') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-p2i-file">Select PDF document</label>
          <input class="input" id="t-p2i-file" type="file" accept="application/pdf">
        </div>
        <label class="field">
          <span class="field-label">Output format</span>
          <select class="select" id="t-p2i-fmt">
            <option value="jpg">JPEG</option>
            <option value="png">PNG</option>
          </select>
        </label>
        <button type="button" class="key key--primary" id="t-p2i-run">Render PDF pages</button>
        <p class="muted" id="t-p2i-status">Uses Android native PdfRenderer on APK or extracts embedded JPEG pages directly in browser.</p>
      </div>
    `;
    container.querySelector('#t-p2i-run').addEventListener('click', async () => {
      const f = container.querySelector('#t-p2i-file').files?.[0];
      if (!f) return toast('Select a PDF file first.', 'error');
      const fmt = container.querySelector('#t-p2i-fmt').value;
      const status = container.querySelector('#t-p2i-status');

      if (globalThis.VexzhaNative?.renderPdfPages) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const b64 = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
        const res = await globalThis.VexzhaNative.renderPdfPages({ base64: b64, format: fmt });
        status.textContent = res.ok ? `Rendered ${res.pages} pages to ${res.dir}` : (res.error || 'Failed');
        return;
      }

      // Extract raw JPEG streams inside PDF bytes cleanly when no native PdfRenderer is present
      const bytes = new Uint8Array(await f.arrayBuffer());
      let count = 0;
      for (let i = 0; i < bytes.length - 4; i++) {
        if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
          let end = i + 4;
          while (end < bytes.length - 1 && !(bytes[end] === 0xff && bytes[end + 1] === 0xd9)) end++;
          if (end < bytes.length - 1) {
            const slice = bytes.slice(i, end + 2);
            if (slice.length > 512) {
              count++;
              saveBlobToBrowser(new Blob([slice], { type: 'image/jpeg' }), `${f.name.replace(/\.pdf$/i, '')}_p${count}.jpg`);
            }
            i = end + 1;
          }
        }
      }
      status.textContent = count ? `Extracted ${count} embedded JPEG page(s).` : 'Open in Android APK for full vector PdfRenderer rasterization.';
    });
    return;
  }

  if (toolId === 'pdf-compressor') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-pcmp-file">Select PDF document</label>
          <input class="input" id="t-pcmp-file" type="file" accept="application/pdf">
        </div>
        <label class="field">
          <span class="field-label">Compression preset</span>
          <select class="select" id="t-pcmp-preset">
            <option value="0.82">Low (High quality)</option>
            <option value="0.62" selected>Balanced</option>
            <option value="0.40">Extreme (Smallest size)</option>
          </select>
        </label>
        <button type="button" class="key key--primary" id="t-pcmp-run">Compress PDF</button>
        <p class="muted" id="t-pcmp-status">Re-encodes embedded JPEG image pages at target quality and strips redundant metadata.</p>
      </div>
    `;
    container.querySelector('#t-pcmp-run').addEventListener('click', async () => {
      const f = container.querySelector('#t-pcmp-file').files?.[0];
      if (!f) return toast('Select a PDF file first.', 'error');
      const q = Number(container.querySelector('#t-pcmp-preset').value) || 0.62;
      const bytes = new Uint8Array(await f.arrayBuffer());
      const frames = [];
      for (let i = 0; i < bytes.length - 4; i++) {
        if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
          let end = i + 4;
          while (end < bytes.length - 1 && !(bytes[end] === 0xff && bytes[end + 1] === 0xd9)) end++;
          if (end < bytes.length - 1) {
            const slice = bytes.slice(i, end + 2);
            if (slice.length > 512) {
              const bmp = await createImageBitmap(new Blob([slice], { type: 'image/jpeg' }));
              const c = document.createElement('canvas');
              c.width = bmp.width;
              c.height = bmp.height;
              c.getContext('2d').drawImage(bmp, 0, 0);
              const outBlob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
              frames.push({ bytes: new Uint8Array(await outBlob.arrayBuffer()), width: bmp.width, height: bmp.height });
            }
            i = end + 1;
          }
        }
      }
      if (!frames.length) {
        return toast('No recompressible image streams found in this PDF.', 'error');
      }
      const outPdf = buildPdfFromJpegs(frames, { preset: 'fit' });
      saveBlobToBrowser(new Blob([outPdf], { type: 'application/pdf' }), `${f.name.replace(/\.pdf$/i, '')}_compressed.pdf`);
      container.querySelector('#t-pcmp-status').textContent = `Compressed ${formatBytes(f.size)} to ${formatBytes(outPdf.length)}`;
      toast('PDF compressed.', 'success');
    });
  }
}
