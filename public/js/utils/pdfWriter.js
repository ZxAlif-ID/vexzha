// Clean-room zero-dependency pure-JS PDF 1.4 Writer (JPEG DCTDecode + PNG/WebP canvas auto-conversion)

const PAGE_SIZES = {
  a4: [595.28, 841.89],
  letter: [612, 792]
};

export function parseJpegDimensions(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2 || i + 2 + len > bytes.length) break;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = (bytes[i + 5] << 8) | bytes[i + 6];
      const width = (bytes[i + 7] << 8) | bytes[i + 8];
      const components = bytes[i + 9];
      return { width, height, components };
    }
    i += 2 + len;
  }
  return null;
}

function concatBytes(chunks) {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export async function normalizeFrameToJpeg(bytes, quality = 0.92) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && parseJpegDimensions(b)) {
    return b;
  }
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    throw new Error('Cannot convert non-JPEG frame outside browser Canvas context.');
  }
  const blob = new Blob([b]);
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const outBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  return new Uint8Array(await outBlob.arrayBuffer());
}

export async function buildPdfFromImages(images, options = {}) {
  const normalized = [];
  for (const img of images) {
    const raw = img instanceof Uint8Array ? img : (img.bytes instanceof Uint8Array ? img.bytes : new Uint8Array(img.bytes || img));
    const jpg = await normalizeFrameToJpeg(raw, options.quality ?? 0.92);
    normalized.push({ bytes: jpg });
  }
  return buildPdfFromJpegs(normalized, options);
}

export function buildPdfFromJpegs(images, options = {}) {
  if (!Array.isArray(images) || !images.length) {
    throw new Error('At least one JPEG image is required to build a PDF.');
  }
  const preset = options.preset || 'fit';
  const margin = Number(options.margin ?? (preset === 'fit' ? 0 : 24));
  const enc = new TextEncoder();

  const objects = [];
  const addObj = (chunks) => {
    objects.push(chunks);
    return objects.length;
  };

  const catalogId = addObj([]);
  const pagesId = addObj([]);
  const pageIds = [];

  for (let idx = 0; idx < images.length; idx++) {
    const img = images[idx];
    const bytes = img.bytes instanceof Uint8Array ? img.bytes : new Uint8Array(img.bytes);
    const dims = (img.width && img.height)
      ? { width: img.width, height: img.height, components: img.components || 3 }
      : parseJpegDimensions(bytes);
    if (!dims || !dims.width || !dims.height) {
      throw new Error(`Image ${idx + 1} is not a valid JPEG frame.`);
    }

    const cs = dims.components === 1 ? '/DeviceGray' : '/DeviceRGB';
    const imgObjId = addObj([
      enc.encode(`<< /Type /XObject /Subtype /Image /Width ${dims.width} /Height ${dims.height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`),
      bytes,
      enc.encode('\nendstream')
    ]);

    let pageW = dims.width;
    let pageH = dims.height;
    if (PAGE_SIZES[preset]) {
      [pageW, pageH] = PAGE_SIZES[preset];
    }

    const availW = Math.max(10, pageW - margin * 2);
    const availH = Math.max(10, pageH - margin * 2);
    const scale = Math.min(availW / dims.width, availH / dims.height);
    const drawW = +(dims.width * scale).toFixed(2);
    const drawH = +(dims.height * scale).toFixed(2);
    const drawX = +((pageW - drawW) / 2).toFixed(2);
    const drawY = +((pageH - drawH) / 2).toFixed(2);

    const content = `q\n${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm\n/Im0 Do\nQ\n`;
    const contentBytes = enc.encode(content);
    const contentObjId = addObj([
      enc.encode(`<< /Length ${contentBytes.length} >>\nstream\n`),
      contentBytes,
      enc.encode('endstream')
    ]);

    const pageObjId = addObj([
      enc.encode(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Resources << /XObject << /Im0 ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`)
    ]);
    pageIds.push(pageObjId);
  }

  objects[catalogId - 1] = [enc.encode(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)];
  objects[pagesId - 1] = [enc.encode(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)];

  const parts = [enc.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  const offsets = [0];
  let cursor = parts[0].length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(cursor);
    const head = enc.encode(`${i + 1} 0 obj\n`);
    const tail = enc.encode('\nendobj\n');
    const chunk = concatBytes([head, ...objects[i], tail]);
    parts.push(chunk);
    cursor += chunk.length;
  }

  const xrefStart = cursor;
  const xrefRows = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= objects.length; i++) {
    xrefRows.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  xrefRows.push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);
  parts.push(enc.encode(xrefRows.join('')));

  return concatBytes(parts);
}
