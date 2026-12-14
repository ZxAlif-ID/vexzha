import { formatBytes } from '../../utils/filename.js';
import { saveBlobToBrowser } from '../../bridge/nativeBridge.js';

export function encodeWavPcm16(audioBuffer) {
  const numChannels = Math.min(2, audioBuffer.numberOfChannels || 1);
  const sampleRate = audioBuffer.sampleRate || 44100;
  const length = audioBuffer.length;
  const bytesPerSample = 2;
  const dataSize = length * numChannels * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);

  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = Array.from({ length: numChannels }, (_, c) => audioBuffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(buf);
}

export function inspectJpegMetadataMarkers(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { format: 'unknown', hasExif: false, hasXmp: false, markers: [] };
  }
  const markers = [];
  let hasExif = false;
  let hasXmp = false;
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) break;
    const m = bytes[i + 1];
    if (m === 0xda || m === 0xd9) break;
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2 || i + 2 + len > bytes.length) break;
    if (m === 0xe1) {
      const sig = String.fromCharCode(...bytes.slice(i + 4, Math.min(i + 10, bytes.length)));
      if (sig.startsWith('Exif')) hasExif = true;
      if (sig.includes('http') || sig.includes('ns')) hasXmp = true;
      markers.push('APP1(EXIF/XMP)');
    } else if (m >= 0xe0 && m <= 0xef) {
      markers.push(`APP${m - 0xe0}`);
    }
    i += 2 + len;
  }
  return { format: 'jpeg', hasExif, hasXmp, markers };
}

export function renderMediaTool(toolId, container, toast) {
  if (toolId === 'image-converter' || toolId === 'exif-scrubber') {
    const isScrubber = toolId === 'exif-scrubber';
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-img-file">Select image (JPG, PNG, WebP)</label>
          <input class="input" id="t-img-file" type="file" accept="image/*">
        </div>
        ${isScrubber ? '<div id="t-exif-report" class="cut cut--subtle cut-pad muted">Upload an image to inspect EXIF/GPS markers and export a clean copy.</div>' : `
          <div class="cluster">
            <label class="field" style="flex:1">
              <span class="field-label">Format</span>
              <select class="select" id="t-img-fmt">
                <option value="image/webp">WebP</option>
                <option value="image/jpeg">JPEG</option>
                <option value="image/png">PNG</option>
              </select>
            </label>
            <label class="field" style="flex:1">
              <span class="field-label">Quality (%)</span>
              <input class="input num" id="t-img-qual" type="number" min="10" max="100" value="85">
            </label>
            <label class="field" style="flex:1">
              <span class="field-label">Max width (px)</span>
              <input class="input num" id="t-img-w" type="number" min="0" placeholder="Original">
            </label>
          </div>
        `}
        <button type="button" class="key key--primary" id="t-img-run">${isScrubber ? 'Scrub EXIF & save clean copy' : 'Convert & download'}</button>
      </div>
    `;

    const fileInput = container.querySelector('#t-img-file');
    if (isScrubber) {
      fileInput.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        const buf = new Uint8Array(await f.arrayBuffer());
        const info = inspectJpegMetadataMarkers(buf);
        container.querySelector('#t-exif-report').textContent =
          `File: ${f.name} (${formatBytes(f.size)}) | EXIF present: ${info.hasExif ? 'YES' : 'No'} | Markers: ${info.markers.join(', ') || 'None'}`;
      });
    }

    container.querySelector('#t-img-run').addEventListener('click', async () => {
      const f = fileInput.files?.[0];
      if (!f) return toast('Select an image file first.', 'error');
      const bmp = await createImageBitmap(f);
      const maxW = Number(container.querySelector('#t-img-w')?.value) || 0;
      const w = maxW > 0 && maxW < bmp.width ? maxW : bmp.width;
      const h = Math.round(bmp.height * (w / bmp.width));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
      const mime = isScrubber ? 'image/jpeg' : container.querySelector('#t-img-fmt').value;
      const q = isScrubber ? 0.94 : Math.max(0.1, Math.min(1, (Number(container.querySelector('#t-img-qual').value) || 85) / 100));
      const outBlob = await new Promise((r) => canvas.toBlob(r, mime, q));
      const ext = mime.split('/')[1].replace('jpeg', 'jpg');
      const outName = `${f.name.replace(/\.[^.]+$/, '')}_${isScrubber ? 'clean' : 'vexzha'}.${ext}`;
      saveBlobToBrowser(outBlob, outName);
      toast(`Saved ${outName} (${formatBytes(outBlob.size)})`, 'success');
    });
    return;
  }

  if (toolId === 'audio-extractor') {
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-aud-file">Select local video (MP4, WebM, MOV)</label>
          <input class="input" id="t-aud-file" type="file" accept="video/*,audio/*">
        </div>
        <button type="button" class="key key--primary" id="t-aud-run">Extract PCM WAV audio</button>
        <p class="muted" id="t-aud-status">Runs 100% offline via Web Audio API (or Android MediaExtractor).</p>
      </div>
    `;
    container.querySelector('#t-aud-run').addEventListener('click', async () => {
      const f = container.querySelector('#t-aud-file').files?.[0];
      if (!f) return toast('Select a video file first.', 'error');
      const status = container.querySelector('#t-aud-status');
      status.textContent = 'Decoding audio stream...';
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const decoded = await ctx.decodeAudioData(await f.arrayBuffer());
        const wavBytes = encodeWavPcm16(decoded);
        const outName = `${f.name.replace(/\.[^.]+$/, '')}.wav`;
        saveBlobToBrowser(new Blob([wavBytes], { type: 'audio/wav' }), outName);
        status.textContent = `Extracted ${outName} (${formatBytes(wavBytes.length)})`;
        toast('Audio extracted cleanly.', 'success');
      } catch (err) {
        status.textContent = `Error: ${err.message}`;
        toast('Could not decode audio track in this browser.', 'error');
      }
    });
    return;
  }

  if (toolId === 'video-compressor' || toolId === 'fps-converter') {
    const isFps = toolId === 'fps-converter';
    container.innerHTML = `
      <div class="stack-md">
        <div class="field">
          <label class="field-label" for="t-vid-file">Select local video file</label>
          <input class="input" id="t-vid-file" type="file" accept="video/*">
        </div>
        <div class="cluster">
          <label class="field" style="flex:1">
            <span class="field-label">${isFps ? 'Target FPS' : 'Video bitrate (Mbps)'}</span>
            <select class="select" id="t-vid-opt">
              ${isFps
                ? '<option value="15">15 FPS</option><option value="24">24 FPS</option><option value="30" selected>30 FPS</option><option value="60">60 FPS</option>'
                : '<option value="1">1 Mbps (Small)</option><option value="2.5" selected>2.5 Mbps (Balanced)</option><option value="5">5 Mbps (High)</option>'}
            </select>
          </label>
          ${isFps ? '' : `
          <label class="field" style="flex:1">
            <span class="field-label">Max height</span>
            <select class="select" id="t-vid-res">
              <option value="480">480p</option>
              <option value="720" selected>720p</option>
              <option value="1080">1080p</option>
            </select>
          </label>`}
        </div>
        <button type="button" class="key key--primary" id="t-vid-run">${isFps ? 'Resample video FPS' : 'Compress video locally'}</button>
        <p class="muted" id="t-vid-status">Uses MediaRecorder canvas pipeline (or native Android MediaCodec on APK).</p>
      </div>
    `;

    container.querySelector('#t-vid-run').addEventListener('click', async () => {
      const f = container.querySelector('#t-vid-file').files?.[0];
      if (!f) return toast('Select a video file first.', 'error');
      const status = container.querySelector('#t-vid-status');
      const opt = Number(container.querySelector('#t-vid-opt').value) || (isFps ? 30 : 2.5);
      const maxH = Number(container.querySelector('#t-vid-res')?.value) || 720;

      if (globalThis.VexzhaNative?.transcodeVideo) {
        status.textContent = 'Running Android hardware MediaCodec...';
        const res = await globalThis.VexzhaNative.transcodeVideo({ name: f.name, fps: isFps ? opt : 30, bitrateMbps: isFps ? 3 : opt, maxHeight: maxH });
        status.textContent = res.ok ? `Saved: ${res.path}` : (res.error || 'Failed');
        return;
      }

      status.textContent = 'Preparing local MediaRecorder encode...';
      const video = document.createElement('video');
      video.src = URL.createObjectURL(f);
      video.muted = true;
      await new Promise((r) => { video.onloadedmetadata = r; });

      const scale = video.videoHeight > maxH ? maxH / video.videoHeight : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(2, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(2, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(isFps ? opt : 30);
      const rec = new MediaRecorder(stream, {
        mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm',
        videoBitsPerSecond: (isFps ? 3 : opt) * 1000000
      });
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        const outName = `${f.name.replace(/\.[^.]+$/, '')}_${isFps ? `${opt}fps` : 'compressed'}.webm`;
        saveBlobToBrowser(blob, outName);
        status.textContent = `Finished ${outName} (${formatBytes(blob.size)})`;
        URL.revokeObjectURL(video.src);
      };

      rec.start();
      await video.play();
      const draw = () => {
        if (video.paused || video.ended) {
          rec.stop();
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        requestAnimationFrame(draw);
      };
      draw();
    });
  }
}
