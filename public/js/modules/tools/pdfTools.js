import { formatBytes } from '../../utils/filename.js';
import { buildPdfFromImages, buildPdfFromJpegs } from '../../utils/pdfWriter.js';
import { bytesToBase64, getVexzhaMedia, saveBytesToDevice } from '../../bridge/nativeBridge.js';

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
  if (toolId === 'images-to-pdf') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-i2p-files">Select images (JPG, PNG, WebP)</label>
          <input class="field-input" id="t-i2p-files" type="file" accept="image/*" multiple>
        </div>
        <div>
          <label class="field-label" for="t-i2p-preset">Page layout</label>
          <select class="field-select" id="t-i2p-preset">
            <option value="fit">Fit to image bounds</option>
            <option value="a4">A4 Document</option>
            <option value="letter">US Letter</option>
          </select>
        </div>
        <button type="button" class="btn btn--primary" id="t-i2p-run">Create PDF</button>
      </div>
    `;

    container.querySelector('#t-i2p-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const files = [...(container.querySelector('#t-i2p-files').files || [])];
      if (!files.length) return toast('Pick at least one image.', 'error');
      btn.disabled = true;
      try {
        const frames = [];
        for (const f of files) {
          frames.push({ bytes: new Uint8Array(await f.arrayBuffer()) });
        }
        const preset = container.querySelector('#t-i2p-preset').value;
        const pdfBytes = await buildPdfFromImages(frames, { preset });
        await saveBytesToDevice(pdfBytes, `vexzha_pack_${frames.length}p.pdf`, 'application/pdf');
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
          <label class="field-label" for="t-pc-file">Select PDF</label>
          <input class="field-input" id="t-pc-file" type="file" accept="application/pdf,.pdf">
        </div>
        <div>
          <label class="field-label" for="t-pc-preset">Compression profile</label>
          <select class="field-select" id="t-pc-preset">
            <option value="0.8">Light (80% JPEG)</option>
            <option value="0.6" selected>Balanced (60% JPEG)</option>
            <option value="0.4">Smallest (40% JPEG)</option>
          </select>
        </div>
        <button type="button" class="btn btn--primary" id="t-pc-run">Compress PDF</button>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-pc-stat">Uses native Android/iOS PDF renderer when on-device.</div></div>
      </div>
    `;

    container.querySelector('#t-pc-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = container.querySelector('#t-pc-file').files?.[0];
      if (!file) return toast('Select a PDF first.', 'error');
      btn.disabled = true;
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
              container.querySelector('#t-pc-stat').textContent = `Compressed cleanly: ${out.filename}`;
              toast('Compressed via native PdfRenderer.');
              return;
            }
          } catch {}
        }

        const rawFrames = extractJpegFramesFromPdfBytes(raw);
        if (!rawFrames.length) return toast('Vector/text-only PDF requires native Android/iOS build.', 'error');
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
        await saveBytesToDevice(outPdf, `${file.name.replace(/\.pdf$/i, '')}_compressed.pdf`, 'application/pdf');
        container.querySelector('#t-pc-stat').textContent = `${formatBytes(raw.length)} -> ${formatBytes(outPdf.length)}`;
        toast('Compressed PDF saved.');
      } catch (err) {
        toast(err?.message || 'PDF compression failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
    return;
  }

  if (toolId === 'pdf-to-images') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-p2i-file">Select PDF</label>
          <input class="field-input" id="t-p2i-file" type="file" accept="application/pdf,.pdf">
        </div>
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
      </div>
    `;
    container.querySelector('#t-p2i-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = container.querySelector('#t-p2i-file').files?.[0];
      if (!file) return toast('Select a PDF first.', 'error');
      btn.disabled = true;
      try {
        const scale = Number(container.querySelector('#t-p2i-scale').value) || 2;
        const bytes = new Uint8Array(await file.arrayBuffer());
        const nativeMedia = getVexzhaMedia();
        if (nativeMedia?.renderPdfPages) {
          try {
            const res = await nativeMedia.renderPdfPages({ base64: bytesToBase64(bytes), scale });
            if (res?.pages?.length) {
              container.querySelector('#t-p2i-out').innerHTML = res.pages.map((p, i) => `
                <div class="carousel-thumb"><img src="data:image/png;base64,${p}" alt="Page ${i + 1}" decoding="async"></div>
              `).join('');
              toast(`Rendered ${res.pages.length} pages natively.`);
              return;
            }
          } catch {}
        }
        const frames = extractJpegFramesFromPdfBytes(bytes);
        if (!frames.length) return toast('Open on Android/iOS app to render vector PDF pages natively.', 'error');
        for (let idx = 0; idx < frames.length; idx++) {
          await saveBytesToDevice(frames[idx], `page_${idx + 1}.jpg`, 'image/jpeg');
        }
        toast(`Saved ${frames.length} extracted pages.`);
      } catch (err) {
        toast(err?.message || 'PDF render failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }
}
