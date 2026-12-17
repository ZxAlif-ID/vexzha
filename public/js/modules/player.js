import { escapeHtml } from '../utils/filename.js';
import { attachImageFallback, openSavedFile, saveBytesToDevice, shareSavedFile } from '../bridge/nativeBridge.js';

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function createPlayerController({ onFindOrigin, toast }) {
  const root = document.getElementById('vx-player-overlay');
  const titleEl = document.getElementById('vp-title');
  const metaEl = document.getElementById('vp-meta');
  const badgeEl = document.getElementById('vp-badge');
  const stage = document.getElementById('vp-stage');
  const slot = document.getElementById('vp-media-slot');
  const scrubRow = document.getElementById('vp-scrub-row');
  const scrub = document.getElementById('vp-scrub');
  const curEl = document.getElementById('vp-time-cur');
  const durEl = document.getElementById('vp-time-dur');
  const rippleL = document.getElementById('vp-ripple-l');
  const rippleR = document.getElementById('vp-ripple-r');

  const btnPlay = document.getElementById('vp-play');
  const btnMute = document.getElementById('vp-mute');
  const btnSpeed = document.getElementById('vp-speed');
  const btnLoop = document.getElementById('vp-loop');
  const btnRotate = document.getElementById('vp-rotate');
  const btnFrame = document.getElementById('vp-frame');
  const btnLens = document.getElementById('vp-lens');
  const btnShare = document.getElementById('vp-share');

  let activeItem = null;
  let activeMedia = null;
  let speedIdx = 1;
  const SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0];
  let rotationDeg = 0;
  let holdTimer = null;
  let lastTap = 0;

  function showRipple(el) {
    el.hidden = false;
    setTimeout(() => { el.hidden = true; }, 420);
  }

  function applyRotationTransform() {
    if (!rotationDeg) {
      slot.style.transform = '';
      return;
    }
    if (rotationDeg === 90 || rotationDeg === 270) {
      const rect = stage.getBoundingClientRect();
      const child = slot.querySelector('img, video');
      const cw = child?.getBoundingClientRect().width || rect.width;
      const ch = child?.getBoundingClientRect().height || rect.height;
      let scale = 1;
      if (rect.width > 0 && rect.height > 0 && cw > 0 && ch > 0) {
        scale = Math.min(rect.width / ch, rect.height / cw);
        scale = Math.max(0.45, Math.min(1.4, scale));
      }
      slot.style.transform = `rotate(${rotationDeg}deg) scale(${scale.toFixed(3)})`;
    } else {
      slot.style.transform = `rotate(${rotationDeg}deg)`;
    }
  }

  function syncPlayLabel() {
    if (!activeMedia || !btnPlay) return;
    btnPlay.textContent = activeMedia.paused ? 'Play' : 'Pause';
  }

  function close() {
    if (activeMedia?.pause) activeMedia.pause();
    slot.innerHTML = '';
    activeMedia = null;
    activeItem = null;
    root.hidden = true;
    rotationDeg = 0;
    speedIdx = 1;
    btnSpeed.textContent = '1.0x';
    btnMute.textContent = 'Mute';
    btnLoop.textContent = 'Loop';
    slot.style.transform = '';
  }

  document.getElementById('vp-back').addEventListener('click', close);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !root.hidden) close();
  });

  btnPlay?.addEventListener('click', () => {
    if (!activeMedia) return;
    if (activeMedia.paused) {
      activeMedia.play().catch(() => {});
    } else {
      activeMedia.pause();
    }
    syncPlayLabel();
  });

  scrub.addEventListener('input', () => {
    if (activeMedia && Number.isFinite(activeMedia.duration)) {
      activeMedia.currentTime = (Number(scrub.value) / 100) * activeMedia.duration;
    }
  });

  btnMute.addEventListener('click', () => {
    if (!activeMedia) return;
    activeMedia.muted = !activeMedia.muted;
    btnMute.textContent = activeMedia.muted ? 'Unmute' : 'Mute';
  });

  btnSpeed.addEventListener('click', () => {
    if (!activeMedia) return;
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    activeMedia.playbackRate = SPEEDS[speedIdx];
    btnSpeed.textContent = `${SPEEDS[speedIdx]}x`;
  });

  btnLoop.addEventListener('click', () => {
    if (!activeMedia) return;
    activeMedia.loop = !activeMedia.loop;
    btnLoop.textContent = activeMedia.loop ? 'Loop On' : 'Loop';
  });

  btnRotate.addEventListener('click', () => {
    rotationDeg = (rotationDeg + 90) % 360;
    applyRotationTransform();
  });

  btnFrame.addEventListener('click', async () => {
    if (!activeMedia || activeMedia.tagName !== 'VIDEO') return toast('Frame capture works on video playback.');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = activeMedia.videoWidth || 1280;
      canvas.height = activeMedia.videoHeight || 720;
      canvas.getContext('2d').drawImage(activeMedia, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await saveBytesToDevice(bytes, `frame_${Date.now()}.png`, 'image/png');
      toast('Captured PNG frame to Downloads.');
    } catch {
      toast('CORS blocked pixel read on remote stream.', 'error');
    }
  });

  btnLens.addEventListener('click', () => {
    if (!activeItem) return;
    const url = activeItem.url;
    close();
    onFindOrigin?.({ imageUrl: url, filename: activeItem.filename || activeItem.title || '' });
  });

  btnShare?.addEventListener('click', async () => {
    if (!activeItem) return;
    if (activeItem.uri) {
      const res = await shareSavedFile(activeItem.uri, activeItem.mime || '*/*', activeItem.title || activeItem.filename || 'Media');
      if (!res?.ok) await openSavedFile(activeItem.uri, activeItem.mime || '*/*');
    } else if (activeItem.url) {
      await openSavedFile(activeItem.url, activeItem.mime || '*/*');
    }
  });

  stage.addEventListener('pointerdown', (e) => {
    if (!activeMedia) return;
    holdTimer = setTimeout(() => {
      if (activeMedia) {
        activeMedia.playbackRate = 2.0;
        btnSpeed.textContent = '2.0x';
      }
    }, 380);

    const now = Date.now();
    if (now - lastTap < 280) {
      clearTimeout(holdTimer);
      const rect = stage.getBoundingClientRect();
      if (e.clientX - rect.left < rect.width * 0.45) {
        activeMedia.currentTime = Math.max(0, (activeMedia.currentTime || 0) - 10);
        showRipple(rippleL);
      } else {
        activeMedia.currentTime = (activeMedia.currentTime || 0) + 10;
        showRipple(rippleR);
      }
      lastTap = 0;
    } else {
      lastTap = now;
    }
  });

  const endHold = () => {
    clearTimeout(holdTimer);
    if (activeMedia) {
      activeMedia.playbackRate = SPEEDS[speedIdx];
      btnSpeed.textContent = `${SPEEDS[speedIdx]}x`;
    }
  };
  stage.addEventListener('pointerup', endHold);
  stage.addEventListener('pointercancel', endHold);
  stage.addEventListener('pointerleave', endHold);

  function configureHudForType(mediaType) {
    const isImage = mediaType === 'image';
    const isVideo = mediaType === 'video';
    const isAudio = mediaType === 'audio';

    if (scrubRow) scrubRow.hidden = isImage;
    if (btnPlay) btnPlay.hidden = isImage;
    btnMute.hidden = isImage;
    btnSpeed.hidden = isImage;
    btnLoop.hidden = isImage;
    btnRotate.hidden = isAudio;
    btnFrame.hidden = !isVideo;
    btnLens.hidden = isAudio;
    if (btnShare) btnShare.hidden = false;
  }

  function open(item) {
    activeItem = item;
    const cat = item.category === 'video' || item.category === 'audio' ? item.category : 'image';
    const mediaSrc = item.uri
      ? (globalThis.Capacitor?.convertFileSrc?.(item.uri) || item.uri)
      : item.url;

    titleEl.textContent = item.title || item.filename || 'Media';
    metaEl.textContent = item.platform || 'Vexzha';
    badgeEl.textContent = cat.toUpperCase();
    rotationDeg = 0;
    speedIdx = 1;
    btnSpeed.textContent = '1.0x';
    btnMute.textContent = 'Mute';
    btnLoop.textContent = 'Loop';
    slot.style.transform = '';
    curEl.textContent = '00:00';
    durEl.textContent = '00:00';
    scrub.value = '0';

    configureHudForType(cat);

    if (cat === 'video') {
      slot.innerHTML = `<video playsinline preload="metadata" src="${escapeHtml(mediaSrc)}"></video>`;
      activeMedia = slot.querySelector('video');
      activeMedia.play().then(syncPlayLabel).catch(syncPlayLabel);
    } else if (cat === 'audio') {
      slot.innerHTML = `
        <div class="stack-md" style="inline-size:88%;text-align:center;">
          <div class="pill" style="margin-inline:auto;">Audio Playback</div>
          <strong>${escapeHtml(item.title || item.filename || 'Audio')}</strong>
          <audio preload="metadata" src="${escapeHtml(mediaSrc)}"></audio>
        </div>
      `;
      activeMedia = slot.querySelector('audio');
      activeMedia.play().then(syncPlayLabel).catch(syncPlayLabel);
    } else {
      slot.innerHTML = `<img id="vp-preview-img" src="${escapeHtml(mediaSrc)}" alt="${escapeHtml(item.title || 'Preview')}" referrerpolicy="no-referrer" decoding="async">`;
      const imgEl = slot.querySelector('#vp-preview-img');
      if (imgEl) attachImageFallback(imgEl, item.url || mediaSrc, item.sourceUrl || '');
      activeMedia = null;
    }

    if (activeMedia) {
      activeMedia.addEventListener('play', syncPlayLabel);
      activeMedia.addEventListener('pause', syncPlayLabel);
      activeMedia.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(activeMedia?.duration)) {
          durEl.textContent = fmtTime(activeMedia.duration);
        }
      });
      activeMedia.addEventListener('timeupdate', () => {
        if (!activeMedia?.duration) return;
        curEl.textContent = fmtTime(activeMedia.currentTime);
        durEl.textContent = fmtTime(activeMedia.duration);
        scrub.value = String(Math.round((activeMedia.currentTime / activeMedia.duration) * 100));
      });
      activeMedia.addEventListener('error', () => {
        toast('Playback failed or stream blocked.', 'error');
      });
    }

    root.hidden = false;
  }

  return { open, close };
}
