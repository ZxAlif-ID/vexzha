export function getVexzhaNative() {
  if (!globalThis.VexzhaNative && globalThis.Capacitor?.Plugins?.VexzhaNative) {
    globalThis.VexzhaNative = globalThis.Capacitor.Plugins.VexzhaNative;
  }
  return globalThis.VexzhaNative || null;
}

export function getVexzhaMedia() {
  if (!globalThis.VexzhaMedia && globalThis.Capacitor?.Plugins?.VexzhaMedia) {
    globalThis.VexzhaMedia = globalThis.Capacitor.Plugins.VexzhaMedia;
  }
  return globalThis.VexzhaMedia || null;
}

export function getIOSBridge() {
  return globalThis.VexzhaIOSBridge || null;
}

export function isCapacitorNative() {
  return Boolean(globalThis.Capacitor?.isNativePlatform?.() || getVexzhaNative() || getIOSBridge());
}

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const chunkSize = 0x8000;
  let bin = '';
  for (let i = 0; i < arr.length; i += chunkSize) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

export function dataUrlToBytes(dataUrl) {
  const idx = String(dataUrl || '').indexOf(',');
  if (idx === -1) return new Uint8Array(0);
  const b64 = dataUrl.slice(idx + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function syncSafeAreaInsets() {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  const norm = (v) => {
    if (v === undefined || v === null || v === '') return '';
    const n = Number(v);
    if (Number.isFinite(n)) return `${Math.max(0, Math.round(n))}px`;
    return String(v).trim();
  };

  try {
    const native = getVexzhaNative();
    if (native?.getSafeAreaInsets) {
      const insets = await native.getSafeAreaInsets();
      if (insets) {
        if (insets.top !== undefined) rootStyle.setProperty('--safe-top', norm(insets.top));
        if (insets.bottom !== undefined) rootStyle.setProperty('--safe-bottom', norm(insets.bottom));
        if (insets.left !== undefined) rootStyle.setProperty('--safe-left', norm(insets.left));
        if (insets.right !== undefined) rootStyle.setProperty('--safe-right', norm(insets.right));
      }
    }
  } catch {}
}

const IMAGE_DATA_CACHE = new Map();
function cacheImageDataUrl(key, val) {
  if (!key || !val?.ok || !val?.dataUrl) return;
  if (IMAGE_DATA_CACHE.size >= 60) {
    const firstKey = IMAGE_DATA_CACHE.keys().next().value;
    if (firstKey) IMAGE_DATA_CACHE.delete(firstKey);
  }
  IMAGE_DATA_CACHE.set(key, val);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('FileReader failed'));
      reader.readAsDataURL(blob);
      return;
    }
    blob.arrayBuffer().then((buf) => {
      const mime = blob.type || 'image/jpeg';
      resolve(`data:${mime};base64,${bytesToBase64(new Uint8Array(buf))}`);
    }).catch(reject);
  });
}

export async function fetchImageDataUrl(url, referer = '') {
  const target = String(url || '').trim();
  if (!target) return { ok: false, error: 'Empty image URL' };
  if (target.startsWith('data:') || target.startsWith('blob:')) {
    return { ok: true, dataUrl: target, mime: '', bytes: 0 };
  }

  const cacheKey = `${target}|${referer || ''}`;
  const cached = IMAGE_DATA_CACHE.get(cacheKey);
  if (cached) return cached;

  let origin = '';
  try {
    if (referer) origin = new URL(referer).origin;
  } catch {}

  const native = getVexzhaNative();
  if (native?.fetchImageDataUrl) {
    try {
      const res = await native.fetchImageDataUrl({ url: target, referer: referer || '', origin });
      const dataUrl = res?.dataUrl || (res?.base64 ? `data:${res.mime || 'image/jpeg'};base64,${res.base64}` : '');
      if (dataUrl.startsWith('data:')) {
        const out = { ok: true, dataUrl, mime: res.mime || '', bytes: res.bytes || 0, finalUrl: res.finalUrl || target };
        cacheImageDataUrl(cacheKey, out);
        return out;
      }
    } catch {}
  }

  const ios = getIOSBridge();
  if (ios?.fetchImageDataUrl) {
    try {
      const res = await ios.fetchImageDataUrl(target, referer || '');
      const dataUrl = typeof res === 'string' ? res : (res?.dataUrl || (res?.base64 ? `data:${res.mime || 'image/jpeg'};base64,${res.base64}` : ''));
      if (dataUrl.startsWith('data:')) {
        const out = { ok: true, dataUrl, mime: res?.mime || '', bytes: res?.bytes || 0 };
        cacheImageDataUrl(cacheKey, out);
        return out;
      }
    } catch {}
  }

  try {
    const resp = await fetch(target, {
      mode: 'cors',
      referrerPolicy: referer ? 'strict-origin-when-cross-origin' : 'no-referrer'
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    const blob = await resp.blob();
    if (!blob || blob.size === 0 || blob.size > 8 * 1024 * 1024) {
      return { ok: false, error: 'Invalid or oversized image' };
    }
    const dataUrl = await blobToDataUrl(blob);
    if (!dataUrl.startsWith('data:')) return { ok: false, error: 'Invalid data URL' };
    const out = { ok: true, dataUrl, mime: blob.type || 'image/jpeg', bytes: blob.size };
    cacheImageDataUrl(cacheKey, out);
    return out;
  } catch (err) {
    return { ok: false, error: err?.message || 'Image fetch failed' };
  }
}

export async function fetchMediaBytes(url, headers = {}) {
  try {
    const resp = await fetch(url, { headers });
    if (resp.ok) {
      return new Uint8Array(await resp.arrayBuffer());
    }
  } catch {}
  const ref = headers?.Referer || headers?.referer || '';
  const dataRes = await fetchImageDataUrl(url, ref);
  if (dataRes?.ok && dataRes.dataUrl) {
    const bytes = dataUrlToBytes(dataRes.dataUrl);
    if (bytes.length) return bytes;
  }
  return null;
}

export function attachImageFallback(img, url, referer = '') {
  if (!img) return;
  const targetUrl = String(url || img.getAttribute('src') || '').trim();
  img.referrerPolicy = 'no-referrer';
  img.decoding = 'async';

  const host = img.closest('.stage-preview, .carousel-thumb, .media-tile-thumb, .lens-match-thumb') || img.parentElement;

  const markReady = () => {
    host?.classList.remove('vx-img-loading');
    img.classList.remove('vx-img-failed');
    img.classList.add('vx-img-ready');
    host?.querySelector('.vx-img-fallback-box')?.remove();
  };

  const markFailed = () => {
    host?.classList.remove('vx-img-loading');
    img.classList.remove('vx-img-ready');
    img.classList.add('vx-img-failed');
    if (host && !host.querySelector('.vx-img-fallback-box')) {
      const box = document.createElement('div');
      box.className = 'vx-img-fallback-box';
      box.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-7 7"/></svg>';
      if (host.classList.contains('stage-preview')) {
        const lbl = document.createElement('span');
        lbl.textContent = 'Preview unavailable';
        box.appendChild(lbl);
      }
      host.appendChild(box);
    }
  };

  const tryNativeFallback = async () => {
    if (img.dataset.vxFallbackTried === '1') {
      markFailed();
      return;
    }
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      markFailed();
      return;
    }
    img.dataset.vxFallbackTried = '1';
    host?.classList.add('vx-img-loading');
    const res = await fetchImageDataUrl(targetUrl, referer);
    if (!img.isConnected) return;
    if (res?.ok && res.dataUrl) {
      img.src = res.dataUrl;
      if (img.complete && img.naturalWidth > 0) markReady();
    } else {
      markFailed();
    }
  };

  img.addEventListener('load', markReady);
  img.addEventListener('error', tryNativeFallback);

  if (!targetUrl) {
    markFailed();
  } else if (img.complete && img.naturalWidth > 0) {
    markReady();
  } else {
    host?.classList.add('vx-img-loading');
    if (img.complete && img.naturalWidth === 0) {
      tryNativeFallback();
    }
  }
}

export async function openExternalUrl(url) {
  const target = String(url || '').trim();
  if (!target) return false;
  try {
    const browserPlugin = globalThis.Capacitor?.Plugins?.Browser;
    if (browserPlugin?.open && isCapacitorNative()) {
      await browserPlugin.open({ url: target });
      return true;
    }
  } catch {}
  if (typeof window !== 'undefined' && window.open) {
    window.open(target, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

export function extractFirstUrlFromText(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const m = /https?:\/\/[^\s<>"'`\]]+/i.exec(raw);
  if (!m) return '';
  return m[0].replace(/[.,!?;:)'"]+$/, '');
}

export async function readClipboardText() {
  try {
    const native = getVexzhaNative();
    if (native?.readClipboard) {
      const r = await native.readClipboard();
      if (typeof r?.text === 'string' && r.text) return r.text;
    }
    const capClip = globalThis.Capacitor?.Plugins?.Clipboard;
    if (capClip?.read) {
      const res = await capClip.read();
      if (res?.value) return res.value;
    }
    if (globalThis.navigator?.clipboard?.readText) {
      return await globalThis.navigator.clipboard.readText();
    }
  } catch {}
  return '';
}

export async function writeClipboardText(text) {
  const val = String(text || '');
  try {
    const native = getVexzhaNative();
    if (native?.writeClipboard) {
      await native.writeClipboard({ text: val });
      return true;
    }
    const capClip = globalThis.Capacitor?.Plugins?.Clipboard;
    if (capClip?.write) {
      await capClip.write({ string: val });
      return true;
    }
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(val);
      return true;
    }
  } catch {}
  return false;
}

export async function openSavedFile(uri, mime = '*/*') {
  const native = getVexzhaNative();
  if (native?.openFile && uri) {
    try {
      await native.openFile({ uri, mime });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Cannot open file' };
    }
  }
  if (uri && /^https?:|^blob:|^data:/i.test(uri)) {
    openExternalUrl(uri);
    return { ok: true };
  }
  return { ok: false, error: 'Direct file open available inside Android/iOS app.' };
}

export async function shareSavedFile(uri, mime = '*/*', title = 'Share Media') {
  const native = getVexzhaNative();
  if (native?.shareFile && uri) {
    try {
      await native.shareFile({ uri, mime, title });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Cannot share file' };
    }
  }
  try {
    const sharePlugin = globalThis.Capacitor?.Plugins?.Share;
    if (sharePlugin?.share && uri) {
      await sharePlugin.share({ title, url: uri });
      return { ok: true };
    }
  } catch {}
  return { ok: false, error: 'Native share sheet unavailable.' };
}

export async function triggerHaptic(type = 'light') {
  try {
    const haptics = globalThis.Capacitor?.Plugins?.Haptics;
    if (haptics?.impact) {
      await haptics.impact({ style: type === 'heavy' ? 'HEAVY' : 'LIGHT' });
    }
  } catch {}
}

export function saveBlobToBrowser(blob, filename) {
  if (typeof document === 'undefined') return false;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}

export async function saveBytesToDevice(bytes, filename, mime = 'application/octet-stream', subdir = 'Download/Vexzha', opts = {}) {
  const native = getVexzhaNative();
  const saveToPhotos = opts.saveToPhotos !== false;
  const notify = opts.notify !== false;
  if (native?.saveFileBytes) {
    const base64 = bytesToBase64(bytes);
    const res = await native.saveFileBytes({ filename, mime, subdir, base64, saveToPhotos, notify });
    return {
      ok: Boolean(res?.ok ?? true),
      filename: res?.filename || filename,
      displayPath: res?.displayPath || `${subdir}/${filename}`,
      uri: res?.uri || res?.path || '',
      mime: res?.mime || mime,
      bytes: res?.bytes || bytes.length
    };
  }
  const blob = new Blob([bytes], { type: mime });
  saveBlobToBrowser(blob, filename);
  return {
    ok: true,
    filename,
    displayPath: `Downloads/${filename}`,
    uri: '',
    mime,
    bytes: bytes.length,
    browserDownload: true
  };
}

const PROGRESS_CALLBACKS = new Map();
let progressListenerAttached = false;

function ensureNativeDownloadProgressListener() {
  if (progressListenerAttached) return;
  const native = getVexzhaNative();
  if (!native?.addListener) return;
  progressListenerAttached = true;
  native.addListener('downloadProgress', (ev) => {
    const cb = PROGRESS_CALLBACKS.get(ev?.taskId);
    if (cb) cb(ev);
  });
}

export async function nativeDownloadUrl(url, filename, headers = {}, subdir = 'Download/Vexzha', onProgress = null, opts = {}) {
  const native = getVexzhaNative();
  if (native?.downloadFile) {
    ensureNativeDownloadProgressListener();
    const taskId = opts.taskId || `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    if (onProgress) PROGRESS_CALLBACKS.set(taskId, onProgress);
    try {
      const res = await native.downloadFile({
        url,
        filename,
        headers,
        subdir,
        taskId,
        saveToPhotos: opts.saveToPhotos !== false
      });
      const ios = getIOSBridge();
      if (ios?.saveToCameraRoll && res?.path) ios.saveToCameraRoll(res.path);
      return {
        ok: Boolean(res?.ok ?? true),
        bytes: res?.bytes || 0,
        filename: res?.filename || filename,
        uri: res?.uri || res?.path || '',
        displayPath: res?.displayPath || `${subdir}/${res?.filename || filename}`,
        mime: res?.mime || ''
      };
    } finally {
      PROGRESS_CALLBACKS.delete(taskId);
    }
  }

  const resp = await fetch(url, { headers });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const total = Number(resp.headers.get('content-length')) || 0;
  const reader = resp.body?.getReader?.();
  if (!reader) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    saveBlobToBrowser(new Blob([buf]), filename);
    return { ok: true, bytes: buf.length, filename };
  }

  const chunks = [];
  let loaded = 0;
  const t0 = Date.now();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (onProgress) {
      const sec = Math.max(0.1, (Date.now() - t0) / 1000);
      onProgress({ loaded, total, speedBps: loaded / sec, percent: total ? (loaded / total) * 100 : 50 });
    }
  }
  const blob = new Blob(chunks);
  saveBlobToBrowser(blob, filename);
  return { ok: true, bytes: loaded, filename, displayPath: `Downloads/${filename}`, uri: '', mime: '' };
}

export async function openLiveSniffer(url = 'https://') {
  const native = getVexzhaNative();
  if (native?.openLiveSniffer) {
    return native.openLiveSniffer({ url });
  }
  const ios = getIOSBridge();
  if (ios?.openSnifferBrowser) {
    ios.openSnifferBrowser(url);
    return { ok: true, launched: 'ios' };
  }
  return { ok: false, webFallback: true };
}

export async function pickSaveFolder() {
  const native = getVexzhaNative();
  if (native?.pickSaveDirectory) {
    return native.pickSaveDirectory();
  }
  return { ok: false, unsupported: true };
}

export async function setRecentsPrivacyHidden(hidden) {
  const native = getVexzhaNative();
  if (native?.setRecentsHidden) {
    return native.setRecentsHidden({ hidden: Boolean(hidden) });
  }
  const ios = getIOSBridge();
  if (ios?.setPrivacyBlur) {
    ios.setPrivacyBlur(Boolean(hidden));
    return { ok: true };
  }
  return { ok: false };
}

export async function dumpDeviceDiagnostics() {
  const native = getVexzhaNative();
  if (native?.dumpDiagnosticLog) {
    return native.dumpDiagnosticLog();
  }
  return { ok: false, unsupported: true };
}

export async function biometricVerify(reason = 'Unlock Vexzha Vault') {
  const bio = globalThis.Capacitor?.Plugins?.NativeBiometric;
  if (bio?.verifyIdentity) {
    try {
      await bio.verifyIdentity({ reason, title: 'Vexzha Vault' });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Biometric rejected' };
    }
  }
  const native = getVexzhaNative();
  if (native?.authenticateBiometric) {
    return native.authenticateBiometric({ reason });
  }
  return { ok: false, unavailable: true };
}
