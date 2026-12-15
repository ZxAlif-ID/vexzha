import { formatBytes } from '../../utils/filename.js';
import { getVexzhaMedia, saveBytesToDevice } from '../../bridge/nativeBridge.js';
import { patchMediaDuration } from '../../utils/mp4Patcher.js';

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
        <div>
          <label class="field-label" for="t-img-file">Select photo (JPG, PNG, WebP)</label>
          <input class="field-input" id="t-img-file" type="file" accept="image/*">
        </div>
        ${isScrubber ? '<div id="t-exif-report" class="hairline-list"><div class="hairline-row tiny">Upload an image to inspect EXIF/GPS/C2PA and export a clean copy.</div></div>' : `
          <div class="stack-sm">
            <div>
              <label class="field-label" for="t-img-fmt">Target format</label>
              <select class="field-select" id="t-img-fmt">
                <option value="image/webp">WebP (Compact)</option>
                <option value="image/jpeg">JPEG (Universal)</option>
                <option value="image/png">PNG (Lossless)</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="t-img-q">Quality (0.1 - 1.0)</label>
              <input class="field-input mono" id="t-img-q" type="number" min="0.1" max="1" step="0.05" value="0.90">
            </div>
          </div>
        `}
        <button type="button" class="btn btn--primary" id="t-img-run">${isScrubber ? 'Strip Metadata & Save' : 'Convert & Save'}</button>
      </div>
    `;

    const fileInput = container.querySelector('#t-img-file');
    if (isScrubber) {
      fileInput.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        const bytes = new Uint8Array(await f.arrayBuffer());
        const meta = inspectJpegMetadataMarkers(bytes);
        const c2pa = globalThis.VexzhaScrapers?.inspectExifC2pa?.(bytes, f.name);
        container.querySelector('#t-exif-report').innerHTML = `
          <div class="hairline-row"><span>Format / Size</span><span class="mono tiny">${meta.format.toUpperCase()} · ${formatBytes(bytes.length)}</span></div>
          <div class="hairline-row"><span>EXIF / XMP</span><span class="pill ${meta.hasExif ? 'pill--err' : 'pill--ok'}">${meta.hasExif ? 'EXIF Found' : 'EXIF Clean'}</span></div>
          <div class="hairline-row"><span>GPS / C2PA</span><span class="tiny">${c2pa?.hasGps ? 'GPS Present' : 'No GPS'} · ${c2pa?.hasC2pa ? 'C2PA Signed' : 'No C2PA'}</span></div>
        `;
      });
    }

    container.querySelector('#t-img-run').addEventListener('click', async () => {
      const file = fileInput.files?.[0];
      if (!file) return toast('Choose an image first.', 'error');
      const mime = isScrubber ? (file.type === 'image/png' ? 'image/png' : 'image/jpeg') : container.querySelector('#t-img-fmt').value;
      const q = isScrubber ? 0.94 : Math.max(0.1, Math.min(1, Number(container.querySelector('#t-img-q').value) || 0.9));
      const bmp = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, q));
      const outBytes = new Uint8Array(await blob.arrayBuffer());
      const ext = mime.split('/')[1].replace('jpeg', 'jpg');
      const stem = file.name.replace(/\.[^.]+$/, '');
      await saveBytesToDevice(outBytes, `${stem}_${isScrubber ? 'clean' : 'vexzha'}.${ext}`, mime);
      toast(`Saved ${stem}.${ext} (${formatBytes(outBytes.length)})`);
    });
    return;
  }

  if (toolId === 'audio-extractor') {
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-aud-file">Select video file (MP4, MOV, MKV, WebM)</label>
          <input class="field-input" id="t-aud-file" type="file" accept="video/*">
        </div>
        <button type="button" class="btn btn--primary" id="t-aud-run">Extract Audio Track</button>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-aud-status">Ready (Native M4A on Android/iOS, WAV fallback in browser)</div></div>
      </div>
    `;
    container.querySelector('#t-aud-run').addEventListener('click', async () => {
      const file = container.querySelector('#t-aud-file').files?.[0];
      if (!file) return toast('Select a video file first.', 'error');
      const status = container.querySelector('#t-aud-status');
      status.textContent = 'Decoding audio track...';
      try {
        const nativeMedia = getVexzhaMedia();
        if (nativeMedia?.extractAudio && file.path) {
          const out = await nativeMedia.extractAudio({ path: file.path });
          if (out?.ok) {
            status.textContent = `Saved ${out.filename}`;
            return toast('Native M4A extracted.');
          }
        }
        const ctx = new AudioContext();
        const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
        const wavBytes = encodeWavPcm16(decoded);
        await ctx.close();
        const outName = `${file.name.replace(/\.[^.]+$/, '')}.wav`;
        await saveBytesToDevice(wavBytes, outName, 'audio/wav');
        status.textContent = `Saved ${outName} (${formatBytes(wavBytes.length)})`;
        toast('Audio extracted cleanly.');
      } catch (err) {
        status.textContent = err.message || 'Audio decode failed';
        toast(status.textContent, 'error');
      }
    });
    return;
  }

  if (toolId === 'video-compressor' || toolId === 'fps-converter') {
    const isFps = toolId === 'fps-converter';
    container.innerHTML = `
      <div class="stack-md">
        <div>
          <label class="field-label" for="t-vid-file">Select video</label>
          <input class="field-input" id="t-vid-file" type="file" accept="video/*">
        </div>
        ${isFps ? `
          <div>
            <label class="field-label" for="t-vid-fps">Target frame rate</label>
            <select class="field-select" id="t-vid-fps">
              <option value="24">24 FPS (Cinema)</option>
              <option value="30" selected>30 FPS (Standard)</option>
              <option value="60">60 FPS (Smooth)</option>
            </select>
          </div>
        ` : `
          <div>
            <label class="field-label" for="t-vid-mbps">Target bitrate (Mbps)</label>
            <input class="field-input mono" id="t-vid-mbps" type="number" min="0.4" max="20" step="0.2" value="2.5">
          </div>
        `}
        <button type="button" class="btn btn--primary" id="t-vid-run">Process Video (Keep Audio)</button>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-vid-status">Uses native MediaCodec/AVFoundation on mobile or Web Audio + MP4/WebM duration patcher.</div></div>
      </div>
    `;
    container.querySelector('#t-vid-run').addEventListener('click', async () => {
      const file = container.querySelector('#t-vid-file').files?.[0];
      if (!file) return toast('Pick a video file first.', 'error');
      const status = container.querySelector('#t-vid-status');
      const fps = isFps ? Number(container.querySelector('#t-vid-fps').value) : 30;
      const mbps = isFps ? 4.0 : Number(container.querySelector('#t-vid-mbps').value || 2.5);

      const nativeMedia = getVexzhaMedia();
      if (nativeMedia?.transcodeVideo && file.path) {
        status.textContent = 'Running native hardware encoder...';
        const res = await nativeMedia.transcodeVideo({ path: file.path, fps, bitrateBps: Math.round(mbps * 1_000_000) });
        if (res?.ok) {
          status.textContent = `Saved ${res.filename}`;
          return toast('Hardware transcode complete.');
        }
      }

      status.textContent = 'Capturing frames with audio & duration header patch...';
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.src = url;
      video.playsInline = true;
      await new Promise((r) => { video.onloadedmetadata = r; });

      const canvas = document.createElement('canvas');
      canvas.width = Math.min(1280, video.videoWidth || 1280);
      canvas.height = Math.round(canvas.width * ((video.videoHeight || 720) / (video.videoWidth || 1280)));
      const ctx = canvas.getContext('2d');

      const stream = canvas.captureStream(fps);
      try {
        const ac = new AudioContext();
        const src = ac.createMediaElementSource(video);
        const dest = ac.createMediaStreamDestination();
        src.connect(dest);
        dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
      } catch { /* fallback if muted stream */ }

      const chunks = [];
      const rec = new MediaRecorder(stream, { videoBitsPerSecond: Math.round(mbps * 1_000_000) });
      rec.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };

      const done = new Promise((resolve) => { rec.onstop = resolve; });
      rec.start(250);
      video.play();

      const pump = () => {
        if (video.paused || video.ended) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        requestAnimationFrame(pump);
      };
      requestAnimationFrame(pump);
      video.onended = () => rec.stop();
      await done;

      const rawBytes = new Uint8Array(await new Blob(chunks, { type: rec.mimeType }).arrayBuffer());
      const patched = patchMediaDuration(rawBytes, video.duration || 1, rec.mimeType || 'video/webm');
      const ext = (rec.mimeType || '').includes('mp4') ? 'mp4' : 'webm';
      const outName = `${file.name.replace(/\.[^.]+$/, '')}_${isFps ? `${fps}fps` : 'compressed'}.${ext}`;
      await saveBytesToDevice(patched, outName, rec.mimeType || 'video/webm');
      URL.revokeObjectURL(url);
      status.textContent = `Saved ${outName} (${formatBytes(patched.length)})`;
      toast('Video processed with audio & valid duration.');
    });
  }
}
