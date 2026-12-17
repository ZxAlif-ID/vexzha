import { formatBytes } from '../../utils/filename.js';
import { getSettings } from '../../utils/storage.js';
import {
  bytesToBase64,
  compressVideo,
  extractAudio,
  muxVideoAudio,
  saveBytesToDevice
} from '../../bridge/nativeBridge.js';
import { patchMediaDuration } from '../../utils/mp4Patcher.js';
import { readWebFileBytesCapped, renderFileDropHtml, renderSavedBanner, wireFileDrop } from './fileDrop.js';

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
  const settings = getSettings();

  if (toolId === 'image-converter' || toolId === 'exif-scrubber') {
    const isScrubber = toolId === 'exif-scrubber';
    container.innerHTML = `
      <div class="stack-md">
        ${renderFileDropHtml({
          id: 't-img-file',
          label: 'Select photo (JPG, PNG, WebP)',
          accept: 'image/*',
          previewImage: true,
          hint: 'Pick image from gallery'
        })}
        ${isScrubber ? '<div id="t-exif-report" class="hairline-list"><div class="hairline-row tiny">Pick an image to inspect EXIF/GPS/C2PA and export a stripped clean copy.</div></div>' : `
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
              <label class="field-label" for="t-img-dim">Max dimension</label>
              <select class="field-select" id="t-img-dim">
                <option value="0" selected>Original resolution</option>
                <option value="1920">1920px Full HD</option>
                <option value="1280">1280px Social</option>
                <option value="720">720px Compact</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="t-img-q">Quality (0.1 - 1.0)</label>
              <input class="field-input mono" id="t-img-q" type="number" min="0.1" max="1" step="0.05" value="0.90">
            </div>
          </div>
        `}
        <button type="button" class="btn btn--primary" id="t-img-run">${isScrubber ? 'Strip Metadata & Save' : 'Convert & Save'}</button>
        <div id="t-img-saved"></div>
      </div>
    `;

    const fileDrop = wireFileDrop(container, 't-img-file', async (files) => {
      if (!isScrubber || !files[0] || typeof files[0].arrayBuffer !== 'function') return;
      try {
        const bytes = await readWebFileBytesCapped(files[0]);
        if (!bytes) return;
        const meta = inspectJpegMetadataMarkers(bytes);
        const c2pa = globalThis.VexzhaScrapers?.inspectExifC2pa?.(bytes, files[0].name);
        container.querySelector('#t-exif-report').innerHTML = `
          <div class="hairline-row"><span>Format / Size</span><span class="mono tiny">${meta.format.toUpperCase()} · ${formatBytes(bytes.length)}</span></div>
          <div class="hairline-row"><span>EXIF / XMP</span><span class="pill ${meta.hasExif ? 'pill--err' : 'pill--ok'}">${meta.hasExif ? 'EXIF Found' : 'EXIF Clean'}</span></div>
          <div class="hairline-row"><span>GPS / C2PA</span><span class="tiny">${c2pa?.hasGps ? 'GPS Present' : 'No GPS'} · ${c2pa?.hasC2pa ? 'C2PA Signed' : 'No C2PA'}</span></div>
        `;
      } catch (err) {
        toast(err?.message || 'Could not inspect image.', 'error');
      }
    });

    container.querySelector('#t-img-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = fileDrop.getFiles()[0];
      if (!file) return toast('Choose an image first.', 'error');
      const savedSlot = container.querySelector('#t-img-saved');
      btn.disabled = true;
      savedSlot.innerHTML = '';
      try {
        const mime = isScrubber ? ((file.type || file.mime) === 'image/png' ? 'image/png' : 'image/jpeg') : container.querySelector('#t-img-fmt').value;
        const q = isScrubber ? 0.94 : Math.max(0.1, Math.min(1, Number(container.querySelector('#t-img-q').value) || 0.9));
        const maxDim = isScrubber ? 0 : Number(container.querySelector('#t-img-dim')?.value || 0);
        const imgSource = file.uri && !(file instanceof Blob) ? await (await fetch(globalThis.Capacitor?.convertFileSrc?.(file.uri) || file.uri)).blob() : file;
        const bmp = await createImageBitmap(imgSource);
        const scale = maxDim > 0 ? Math.min(1, maxDim / Math.max(bmp.width || 1, bmp.height || 1)) : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bmp.width * scale));
        canvas.height = Math.max(1, Math.round(bmp.height * scale));
        canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
        bmp.close();
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, q));
        if (!blob) throw new Error('Image encoding failed for this format.');
        const outBytes = new Uint8Array(await blob.arrayBuffer());
        const ext = mime.split('/')[1].replace('jpeg', 'jpg');
        const stem = (file.name || 'image').replace(/\.[^.]+$/, '');
        const res = await saveBytesToDevice(outBytes, `${stem}_${isScrubber ? 'clean' : 'vexzha'}.${ext}`, mime, settings.storageFolder, { saveToPhotos: true, notify: true });
        renderSavedBanner(savedSlot, res, `${canvas.width}x${canvas.height}`);
        toast(`Saved ${res.filename} (${formatBytes(outBytes.length)})`);
      } catch (err) {
        toast(err?.message || 'Image processing failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
    return;
  }

  if (toolId === 'audio-extractor') {
    container.innerHTML = `
      <div class="stack-md">
        ${renderFileDropHtml({
          id: 't-aud-file',
          label: 'Select video file (MP4, MOV, MKV, WebM)',
          accept: 'video/*',
          hint: 'Pick video to extract audio'
        })}
        <div>
          <label class="field-label" for="t-aud-fmt">Target audio format (Native FFmpeg / MediaMuxer)</label>
          <select class="field-select" id="t-aud-fmt">
            <option value="m4a" selected>M4A (AAC Fast Copy / Encode)</option>
            <option value="mp3">MP3 (320k Universal)</option>
            <option value="flac">FLAC (Lossless)</option>
          </select>
        </div>
        <button type="button" class="btn btn--primary" id="t-aud-run">Extract Audio Track</button>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-aud-status">Streams directly via native device media pipeline. Browser preview handles files up to 25 MB.</div></div>
        <div id="t-aud-saved"></div>
      </div>
    `;
    const fileDrop = wireFileDrop(container, 't-aud-file');
    container.querySelector('#t-aud-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = fileDrop.getFiles()[0];
      if (!file) return toast('Select a video file first.', 'error');
      const status = container.querySelector('#t-aud-status');
      const savedSlot = container.querySelector('#t-aud-saved');
      const format = container.querySelector('#t-aud-fmt').value || 'm4a';
      btn.disabled = true;
      savedSlot.innerHTML = '';
      status.textContent = `Extracting ${format.toUpperCase()} audio track...`;
      let ctx = null;
      let nativeErr = '';
      try {
        const uri = file.uri || file.path || '';
        if (uri) {
          const out = await extractAudio({ uri, path: uri, format, filename: file.name });
          if (out?.ok) {
            status.textContent = `Saved ${out.filename}`;
            renderSavedBanner(savedSlot, out);
            toast(`Extracted ${format.toUpperCase()} cleanly.`);
            return;
          }
          nativeErr = out?.error || '';
        }

        const bytes = await readWebFileBytesCapped(file);
        const out = await extractAudio({ base64: bytesToBase64(bytes), filename: file.name, format });
        if (out?.ok) {
          status.textContent = `Saved ${out.filename}`;
          renderSavedBanner(savedSlot, out);
          toast(`Extracted ${format.toUpperCase()} natively.`);
          return;
        }
        ctx = new AudioContext();
        const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
        const wavBytes = encodeWavPcm16(decoded);
        const outName = `${(file.name || 'audio').replace(/\.[^.]+$/, '')}.wav`;
        const saved = await saveBytesToDevice(wavBytes, outName, 'audio/wav', settings.storageFolder, { saveToPhotos: false, notify: true });
        status.textContent = `Saved ${saved.filename} (${formatBytes(wavBytes.length)})`;
        renderSavedBanner(savedSlot, saved);
        toast('Audio extracted cleanly (WAV fallback).');
      } catch (err) {
        const msg = nativeErr || err.message || 'Audio decode failed';
        status.textContent = msg;
        toast(msg, 'error');
      } finally {
        if (ctx) await ctx.close().catch(() => {});
        btn.disabled = false;
      }
    });
    return;
  }

  if (toolId === 'video-compressor' || toolId === 'fps-converter') {
    const isFps = toolId === 'fps-converter';
    container.innerHTML = `
      <div class="stack-md">
        ${renderFileDropHtml({
          id: 't-vid-file',
          label: 'Select video',
          accept: 'video/*',
          hint: 'Pick video file (MP4, MOV, WebM)'
        })}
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
          <div class="stack-sm">
            <div>
              <label class="field-label" for="t-vid-mode">Operation</label>
              <select class="field-select" id="t-vid-mode">
                <option value="compress" selected>Compress Video (H.264 / HEVC)</option>
                <option value="mux">Mux Video + Audio Track</option>
              </select>
            </div>
            <div id="t-vid-mux-wrap" hidden>
              ${renderFileDropHtml({
                id: 't-vid-aud-file',
                label: 'Select audio track to mux (M4A, MP3, AAC)',
                accept: 'audio/*',
                hint: 'Pick audio file'
              })}
            </div>
            <div id="t-vid-comp-opts" class="stack-sm">
              <div>
                <label class="field-label" for="t-vid-codec">Codec</label>
                <select class="field-select" id="t-vid-codec">
                  <option value="h264" selected>H.264 (Universal)</option>
                  <option value="hevc">HEVC / H.265 (Smaller)</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="t-vid-res">Resolution cap</label>
                <select class="field-select" id="t-vid-res">
                  <option value="0">Original resolution</option>
                  <option value="1280" selected>720p HD (Balanced)</option>
                  <option value="854">480p SD (Compact)</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="t-vid-mbps">Target bitrate (Mbps)</label>
                <input class="field-input mono" id="t-vid-mbps" type="number" min="0.4" max="20" step="0.2" value="2.0">
              </div>
              <label class="cluster tiny"><input type="checkbox" id="t-vid-remux"> Fast container remux only</label>
            </div>
          </div>
        `}
        <button type="button" class="btn btn--primary" id="t-vid-run">Process Video</button>
        <div class="queue-track" id="t-vid-bar" hidden><div class="queue-fill" id="t-vid-fill" style="transform:scaleX(0);"></div></div>
        <div class="hairline-list"><div class="hairline-row tiny" id="t-vid-status">Streams directly via native device pipeline. Browser preview handles files up to 25 MB.</div></div>
        <div id="t-vid-saved"></div>
      </div>
    `;
    const fileDrop = wireFileDrop(container, 't-vid-file');
    const audDrop = !isFps ? wireFileDrop(container, 't-vid-aud-file') : null;
    const modeSel = container.querySelector('#t-vid-mode');
    if (modeSel) {
      modeSel.addEventListener('change', () => {
        const isMux = modeSel.value === 'mux';
        container.querySelector('#t-vid-mux-wrap').hidden = !isMux;
        container.querySelector('#t-vid-comp-opts').hidden = isMux;
      });
    }

    container.querySelector('#t-vid-run').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const file = fileDrop.getFiles()[0];
      if (!file) return toast('Pick a video file first.', 'error');
      const status = container.querySelector('#t-vid-status');
      const bar = container.querySelector('#t-vid-bar');
      const fill = container.querySelector('#t-vid-fill');
      const savedSlot = container.querySelector('#t-vid-saved');

      btn.disabled = true;
      savedSlot.innerHTML = '';

      let url = '';
      let ac = null;
      try {
        const uri = file.uri || file.path || '';
        if (modeSel?.value === 'mux') {
          const audFile = audDrop?.getFiles()[0];
          const audUri = audFile?.uri || audFile?.path || '';
          if (!uri || !audUri) {
            throw new Error('Video + Audio muxing requires native Android content:// URIs.');
          }
          status.textContent = 'Muxing video + audio via VexzhaMedia...';
          const out = await muxVideoAudio({ videoUri: uri, audioUri: audUri, filename: `mux_${Date.now()}.mp4` });
          if (!out?.ok) throw new Error(out?.error || 'Mux failed.');
          status.textContent = `Saved ${out.filename}`;
          renderSavedBanner(savedSlot, out);
          toast('Muxed video + audio cleanly.');
          return;
        }

        const fps = isFps ? Number(container.querySelector('#t-vid-fps').value) : 30;
        const maxWidth = isFps ? 1280 : (Number(container.querySelector('#t-vid-res')?.value) || 0);
        const mbps = isFps ? 4.0 : Number(container.querySelector('#t-vid-mbps').value || 2.0);
        const codec = container.querySelector('#t-vid-codec')?.value || 'h264';
        const remuxOnly = Boolean(container.querySelector('#t-vid-remux')?.checked);

        if (uri) {
          status.textContent = 'Running native video processor...';
          const res = await compressVideo({
            uri,
            path: uri,
            maxWidth,
            fps,
            codec,
            remuxOnly,
            bitrateBps: Math.round(mbps * 1_000_000)
          });
          if (res?.ok) {
            status.textContent = `Saved ${res.filename}`;
            renderSavedBanner(savedSlot, res);
            toast('Video processed natively.');
            return;
          }
          throw new Error(res?.error || 'Native video processing failed.');
        }

        const rawBytes = await readWebFileBytesCapped(file);
        if (remuxOnly) {
          const res = await compressVideo({
            base64: bytesToBase64(rawBytes),
            filename: file.name,
            fps,
            codec,
            remuxOnly: true,
            bitrateBps: Math.round(mbps * 1_000_000)
          });
          if (res?.ok) {
            status.textContent = `Saved ${res.filename}`;
            renderSavedBanner(savedSlot, res);
            toast('Container remux complete.');
            return;
          }
        }

        if (typeof MediaRecorder === 'undefined') {
          throw new Error('MediaRecorder unsupported on this WebView.');
        }

        status.textContent = 'Preparing browser video pipeline...';
        bar.hidden = false;
        fill.style.transform = 'scaleX(0.04)';
        url = URL.createObjectURL(file);
        const video = document.createElement('video');
        video.src = url;
        video.playsInline = true;
        await new Promise((resolve, reject) => {
          video.onloadedmetadata = resolve;
          video.onerror = () => reject(new Error('Unsupported video codec or unreadable file.'));
        });

        const srcW = video.videoWidth || 1280;
        const srcH = video.videoHeight || 720;
        const targetW = maxWidth > 0 ? Math.min(maxWidth, srcW) : Math.min(1920, srcW);
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = Math.max(2, Math.round(targetW * (srcH / srcW)));
        const ctx = canvas.getContext('2d');
        if (typeof canvas.captureStream !== 'function') {
          throw new Error('Canvas stream capture unsupported in this browser.');
        }

        const stream = canvas.captureStream(fps);
        try {
          ac = new AudioContext();
          const src = ac.createMediaElementSource(video);
          const dest = ac.createMediaStreamDestination();
          src.connect(dest);
          dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
        } catch {}

        const mimePrefs = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
        const chosenMime = mimePrefs.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
        const recOpts = { videoBitsPerSecond: Math.round(mbps * 1_000_000) };
        if (chosenMime) recOpts.mimeType = chosenMime;

        const chunks = [];
        const rec = new MediaRecorder(stream, recOpts);
        rec.ondataavailable = (ev2) => { if (ev2.data.size) chunks.push(ev2.data); };

        const done = new Promise((resolve) => { rec.onstop = resolve; });
        rec.start(250);
        try {
          await video.play();
        } catch {
          video.muted = true;
          await video.play();
        }

        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
        const pump = () => {
          if (video.paused || video.ended) return;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const pct = Math.min(99, Math.round((video.currentTime / dur) * 100));
          fill.style.transform = `scaleX(${Math.max(0.05, pct / 100)})`;
          status.textContent = `Processing ${pct}% (${canvas.width}x${canvas.height} @ ${fps}fps)...`;
          requestAnimationFrame(pump);
        };
        requestAnimationFrame(pump);
        video.onended = () => { if (rec.state !== 'inactive') rec.stop(); };
        await done;

        const outMime = rec.mimeType || chosenMime || 'video/webm';
        const recBytes = new Uint8Array(await new Blob(chunks, { type: outMime }).arrayBuffer());
        const patched = patchMediaDuration(recBytes, dur, outMime);
        const ext = outMime.includes('mp4') ? 'mp4' : 'webm';
        const outName = `${(file.name || 'video').replace(/\.[^.]+$/, '')}_${isFps ? `${fps}fps` : 'compressed'}.${ext}`;
        const saved = await saveBytesToDevice(patched, outName, outMime, settings.storageFolder, { saveToPhotos: true, notify: true });
        status.textContent = `Saved ${saved.filename} (${formatBytes(patched.length)})`;
        renderSavedBanner(savedSlot, saved);
        toast('Video processed cleanly.');
      } catch (err) {
        status.textContent = err?.message || 'Video processing failed.';
        toast(status.textContent, 'error');
      } finally {
        bar.hidden = true;
        if (url) URL.revokeObjectURL(url);
        if (ac) await ac.close().catch(() => {});
        btn.disabled = false;
      }
    });
  }
}
