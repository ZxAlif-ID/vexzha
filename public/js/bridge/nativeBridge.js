import { getCookiesMap, getSettings, removeDomainCookie, setDomainCookie } from '../utils/storage.js';
import {
  getSimulatedNetworkStatus,
  isSimUrl,
  onSimNetworkChange,
  onSimProgress,
  onSimState,
  simCancelDownload,
  simFileExists,
  simGetEngineStatus,
  simListJobs,
  simMediaToolAction,
  simRunTransfer
} from './nativeSimulator.js';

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

export function getVexzhaEngine() {
  if (!globalThis.VexzhaEngine && globalThis.Capacitor?.Plugins?.VexzhaEngine) {
    globalThis.VexzhaEngine = globalThis.Capacitor.Plugins.VexzhaEngine;
  }
  return globalThis.VexzhaEngine || null;
}

export function getIOSBridge() {
  return globalThis.VexzhaIOSBridge || null;
}

export function isCapacitorNative() {
  return Boolean(globalThis.Capacitor?.isNativePlatform?.() || getVexzhaNative() || getIOSBridge());
}

export function isWebPreviewSimulator() {
  return typeof window !== 'undefined' && !isCapacitorNative();
}

export function isLocalPreviewOrigin() {
  try {
    if (isCapacitorNative()) return false;
    const loc = globalThis.location;
    if (!loc || !/^https?:$/i.test(loc.protocol)) return false;
    return loc.hostname === '127.0.0.1' || loc.hostname === 'localhost' || Boolean(loc.port);
  } catch {
    return false;
  }
}

export function getScraperTransport() {
  if (isCapacitorNative() || !isLocalPreviewOrigin()) return undefined;
  return async (url, opts = {}) => {
    try {
      const resp = await fetch('/_vxapi/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          method: opts.method || 'GET',
          headers: opts.headers || {},
          body: opts.body,
          timeoutMs: opts.timeoutMs || 15000,
          redirect: opts.redirect || 'follow'
        })
      });
      if (!resp.ok) {
        return { ok: false, status: resp.status, url, headers: {}, body: '', error: `Proxy HTTP ${resp.status}` };
      }
      return await resp.json();
    } catch (err) {
      return { ok: false, status: 0, url, headers: {}, body: '', error: err?.message || 'Preview proxy error' };
    }
  };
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

export async function setSystemBarAppearance({ isDark, canvasHex } = {}) {
  if (typeof document !== 'undefined' && canvasHex) {
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute('content', String(canvasHex));
  }
  try {
    const native = getVexzhaNative();
    if (native?.setSystemBarAppearance) {
      return await native.setSystemBarAppearance({ isDark: Boolean(isDark), canvasHex: String(canvasHex || '') });
    }
    const ios = getIOSBridge();
    if (ios?.setSystemBarAppearance) {
      ios.setSystemBarAppearance(Boolean(isDark), String(canvasHex || ''));
      return { ok: true };
    }
  } catch {}
  return { ok: false };
}

export function getProxyImageUrl(url, referer = '') {
  const target = String(url || '').trim();
  if (!target || !/^https?:\/\//i.test(target)) return target;
  if (target.includes('/_vximg?') || target.startsWith('vximg://')) return target;
  const qs = `u=${encodeURIComponent(target)}${referer ? `&r=${encodeURIComponent(referer)}` : ''}`;
  const isIos = globalThis.Capacitor?.getPlatform?.() === 'ios' || Boolean(getIOSBridge());
  if (isIos) {
    return `vximg://proxy?${qs}`;
  }
  if (isCapacitorNative()) {
    return `https://localhost/_vximg?${qs}`;
  }
  if (isLocalPreviewOrigin()) {
    return `/_vximg?${qs}`;
  }
  return target;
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

  const tryFetchUrl = isLocalPreviewOrigin() ? getProxyImageUrl(target, referer) : target;
  try {
    const resp = await fetch(tryFetchUrl, {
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

export function attachImageFallback(img, url, referer = '', opts = {}) {
  if (!img) return;
  const targetUrl = String(url || img.getAttribute('src') || '').trim();
  img.referrerPolicy = 'no-referrer';
  img.decoding = 'async';

  const host = img.closest('.stage-preview, .carousel-thumb, .media-tile-thumb, .profile-feed-thumb, .lens-match-thumb') || img.parentElement;

  const markReady = () => {
    host?.classList.remove('vx-img-loading');
    img.classList.remove('vx-img-failed');
    img.classList.add('vx-img-ready');
    host?.querySelector('.vx-img-fallback-box')?.remove();
    if (typeof opts.onLoad === 'function') opts.onLoad(img);
  };

  const markFailed = () => {
    host?.classList.remove('vx-img-loading');
    img.classList.remove('vx-img-ready');
    img.classList.add('vx-img-failed');
    if (host && !host.querySelector('.vx-img-fallback-box')) {
      const box = document.createElement('button');
      box.type = 'button';
      box.className = 'vx-img-fallback-box';
      box.setAttribute('aria-label', 'Tap to retry preview');
      box.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-7 7"/></svg>';
      const lbl = document.createElement('span');
      lbl.textContent = opts.compactLabel ? 'Retry' : 'Tap to retry preview';
      box.appendChild(lbl);
      box.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (typeof opts.onRetry === 'function') {
          opts.onRetry();
          return;
        }
        delete img.dataset.vxFallbackStage;
        box.remove();
        img.classList.remove('vx-img-failed');
        tryNativeFallback();
      });
      host.appendChild(box);
    }
  };

  const tryNativeFallback = async () => {
    const stage = img.dataset.vxFallbackStage || '';
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      markFailed();
      return;
    }
    if (!stage) {
      const proxyUrl = getProxyImageUrl(targetUrl, referer);
      if (proxyUrl && proxyUrl !== img.src && proxyUrl !== targetUrl) {
        img.dataset.vxFallbackStage = 'proxy';
        host?.classList.add('vx-img-loading');
        img.src = proxyUrl;
        return;
      }
    }
    if (stage !== 'data') {
      img.dataset.vxFallbackStage = 'data';
      host?.classList.add('vx-img-loading');
      const res = await fetchImageDataUrl(targetUrl, referer);
      if (!img.isConnected) return;
      if (res?.ok && res.dataUrl) {
        img.src = res.dataUrl;
        if (img.complete && img.naturalWidth > 0) markReady();
        return;
      }
    }
    markFailed();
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

export async function readClipboard() {
  const text = await readClipboardText();
  return { text };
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

export async function pickFile({ accept = '*/*', multiple = false } = {}) {
  const native = getVexzhaNative();
  if (native?.pickFile) {
    try {
      const res = await native.pickFile({ accept, multiple });
      if (res?.ok) {
        const files = Array.isArray(res.files)
          ? res.files
          : (res.uri ? [{ uri: res.uri, path: res.uri, name: res.name || 'selected_file', size: res.size || 0, mime: res.mime || '' }] : []);
        return { ok: files.length > 0, files, nativeUri: true };
      }
      return { ok: false, files: [], cancelled: Boolean(res?.cancelled) };
    } catch (err) {
      return { ok: false, files: [], error: err?.message || 'File picker failed' };
    }
  }
  if (typeof document === 'undefined') {
    return { ok: false, files: [], error: 'File picker unavailable' };
  }
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = Boolean(multiple);
    inp.style.display = 'none';
    document.body.appendChild(inp);
    const cleanup = () => inp.remove();
    inp.addEventListener('change', () => {
      const files = [...(inp.files || [])];
      cleanup();
      resolve({ ok: files.length > 0, files, webFallback: true });
    }, { once: true });
    inp.addEventListener('cancel', () => {
      cleanup();
      resolve({ ok: false, files: [], cancelled: true, webFallback: true });
    }, { once: true });
    inp.click();
  });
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

export const saveFileBytes = saveBytesToDevice;

const PROGRESS_CALLBACKS = new Map();
const GLOBAL_PROGRESS_LISTENERS = new Set();
const GLOBAL_STATE_LISTENERS = new Set();
const LAST_STATE_SIG = new Map();
let progressListenerAttached = false;
let engineListenerAttached = false;
let mediaListenerAttached = false;
let simListenersAttached = false;

function normalizeProgressEvent(ev = {}) {
  const bytes = Number(ev.bytes ?? ev.loaded ?? 0) || 0;
  const total = Number(ev.total ?? 0) || 0;
  const speed = Number(ev.speed ?? ev.speedBps ?? 0) || 0;
  const percent = Number.isFinite(Number(ev.percent))
    ? Number(ev.percent)
    : (total > 0 ? Math.min(99, (bytes / total) * 100) : 0);
  return {
    taskId: ev.taskId || '',
    phase: ev.phase || 'downloading',
    bytes,
    loaded: bytes,
    total,
    percent,
    speed,
    speedBps: speed,
    eta: Number(ev.eta || 0) || 0,
    engine: ev.engine || ''
  };
}

function normalizeStateEvent(ev = {}) {
  return {
    taskId: ev.taskId || '',
    state: ev.state || '',
    reason: ev.reason || '',
    uri: ev.uri || ev.path || '',
    displayPath: ev.displayPath || '',
    filename: ev.filename || '',
    mime: ev.mime || '',
    bytes: Number(ev.bytes || 0) || 0,
    diag: ev.diag || ''
  };
}

function dispatchProgress(raw) {
  const ev = normalizeProgressEvent(raw);
  const cb = PROGRESS_CALLBACKS.get(ev.taskId);
  if (cb) cb(ev);
  for (const fn of GLOBAL_PROGRESS_LISTENERS) fn(ev);
}

function dispatchState(raw) {
  const ev = normalizeStateEvent(raw);
  if (ev.taskId) {
    const sig = `${ev.state}|${ev.reason}|${ev.uri || ''}`;
    if (LAST_STATE_SIG.get(ev.taskId) === sig) return;
    LAST_STATE_SIG.set(ev.taskId, sig);
    if (LAST_STATE_SIG.size > 200) {
      const oldestKey = LAST_STATE_SIG.keys().next().value;
      if (oldestKey) LAST_STATE_SIG.delete(oldestKey);
    }
  }
  for (const fn of GLOBAL_STATE_LISTENERS) fn(ev);
}

function ensureNativeListeners() {
  const native = getVexzhaNative();
  if (!progressListenerAttached && native?.addListener) {
    progressListenerAttached = true;
    native.addListener('downloadProgress', dispatchProgress);
    native.addListener('downloadState', dispatchState);
  }
  const eng = getVexzhaEngine();
  if (!engineListenerAttached && eng?.addListener) {
    engineListenerAttached = true;
    eng.addListener('downloadProgress', dispatchProgress);
    eng.addListener('downloadState', dispatchState);
    eng.addListener('engineProgress', dispatchProgress);
  }
  const media = getVexzhaMedia();
  if (!mediaListenerAttached && media?.addListener) {
    mediaListenerAttached = true;
    media.addListener('downloadProgress', dispatchProgress);
    media.addListener('downloadState', dispatchState);
  }
  if (!simListenersAttached && !isCapacitorNative()) {
    simListenersAttached = true;
    onSimProgress(dispatchProgress);
    onSimState(dispatchState);
  }
}

export function onDownloadProgress(fn) {
  ensureNativeListeners();
  GLOBAL_PROGRESS_LISTENERS.add(fn);
  return () => GLOBAL_PROGRESS_LISTENERS.delete(fn);
}

export function onDownloadState(fn) {
  ensureNativeListeners();
  GLOBAL_STATE_LISTENERS.add(fn);
  return () => GLOBAL_STATE_LISTENERS.delete(fn);
}

export async function cancelDownload(taskId) {
  PROGRESS_CALLBACKS.delete(taskId);
  const calls = [];
  try {
    const native = getVexzhaNative();
    if (native?.cancelDownload) {
      calls.push(native.cancelDownload({ taskId }));
    }
    const eng = getVexzhaEngine();
    if (eng?.cancelTask) {
      calls.push(eng.cancelTask({ taskId }));
    }
    const media = getVexzhaMedia();
    if (media?.cancelMediaTask) {
      calls.push(media.cancelMediaTask({ taskId }));
    } else if (media?.cancelMux) {
      calls.push(media.cancelMux({ taskId }));
    }
    if (!isCapacitorNative()) {
      calls.push(Promise.resolve(simCancelDownload(taskId, 'user_cancel')));
    }
    if (calls.length) await Promise.allSettled(calls);
  } catch {}
  return { ok: true, taskId };
}

export async function listJobs() {
  ensureNativeListeners();
  const out = [];
  const seen = new Set();
  const pushAll = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const j of arr) {
      if (j?.taskId && !seen.has(j.taskId)) {
        seen.add(j.taskId);
        out.push(normalizeStateEvent(j));
      }
    }
  };
  try {
    const native = getVexzhaNative();
    if (native?.listJobs) {
      const r = await native.listJobs();
      pushAll(Array.isArray(r) ? r : r?.jobs);
    }
  } catch {}
  try {
    const eng = getVexzhaEngine();
    if (eng?.listJobs) {
      const r = await eng.listJobs();
      pushAll(Array.isArray(r) ? r : r?.jobs);
    }
  } catch {}
  if (!isCapacitorNative() && !out.length) {
    pushAll(simListJobs());
  }
  return out;
}

export async function fileExists(uriOrOpts) {
  const opts = typeof uriOrOpts === 'string' ? { uri: uriOrOpts } : (uriOrOpts || {});
  try {
    const native = getVexzhaNative();
    if (native?.fileExists) {
      const r = await native.fileExists(opts);
      return Boolean(r?.exists);
    }
    const ios = getIOSBridge();
    if (ios?.fileExists && opts.uri) {
      return Boolean(await ios.fileExists(opts.uri));
    }
  } catch {}
  if (!isCapacitorNative()) {
    return simFileExists(opts);
  }
  return false;
}

export async function getNetworkStatus() {
  try {
    const net = globalThis.Capacitor?.Plugins?.Network;
    if (net?.getStatus) {
      const st = await net.getStatus();
      return {
        connected: st?.connected !== false,
        connectionType: st?.connectionType || 'wifi'
      };
    }
  } catch {}
  if (!isCapacitorNative()) {
    return getSimulatedNetworkStatus();
  }
  const online = typeof navigator !== 'undefined' && navigator.onLine !== undefined ? navigator.onLine : true;
  return { connected: online, connectionType: online ? 'wifi' : 'none' };
}

export function onNetworkStatusChange(fn) {
  const net = globalThis.Capacitor?.Plugins?.Network;
  if (net?.addListener) {
    let handlePromise = net.addListener('networkStatusChange', (st) => {
      fn({ connected: st?.connected !== false, connectionType: st?.connectionType || 'wifi' });
    });
    return () => {
      Promise.resolve(handlePromise).then((h) => h?.remove?.()).catch(() => {});
    };
  }
  if (!isCapacitorNative()) {
    return onSimNetworkChange(fn);
  }
  if (typeof window !== 'undefined') {
    const onUp = () => fn({ connected: true, connectionType: 'wifi' });
    const onDown = () => fn({ connected: false, connectionType: 'none' });
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }
  return () => {};
}

export async function downloadFile(opts = {}) {
  return nativeDownloadUrl(opts.url, opts.filename, opts.headers, opts.subdir, opts.onProgress, opts);
}

export async function nativeDownloadUrl(url, filename, headers = {}, subdir = 'Download/Vexzha', onProgress = null, opts = {}) {
  ensureNativeListeners();
  const s = getSettings();
  const resolvedSubdir = subdir || s.storageSubdir || 'Download/Vexzha';
  const taskId = opts.taskId || `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const native = getVexzhaNative();
  if (native?.downloadFile) {
    if (onProgress) PROGRESS_CALLBACKS.set(taskId, onProgress);
    try {
      const res = await native.downloadFile({
        url,
        filename,
        headers,
        subdir: resolvedSubdir,
        storageTreeUri: opts.storageTreeUri ?? s.storageTreeUri ?? '',
        taskId,
        saveToPhotos: opts.saveToPhotos !== false
      });
      const ios = getIOSBridge();
      if (ios?.saveToCameraRoll && res?.path && res?.savedToPhotos === false && opts.saveToPhotos !== false) {
        ios.saveToCameraRoll(res.path);
      }
      return {
        ok: Boolean(res?.ok ?? true),
        bytes: res?.bytes || 0,
        filename: res?.filename || filename,
        uri: res?.uri || res?.path || '',
        displayPath: res?.displayPath || `${resolvedSubdir}/${res?.filename || filename}`,
        mime: res?.mime || '',
        reason: res?.reason || '',
        diag: res?.diag || ''
      };
    } finally {
      PROGRESS_CALLBACKS.delete(taskId);
    }
  }

  if (!isCapacitorNative() && (isSimUrl(url) || typeof window !== 'undefined')) {
    if (isSimUrl(url) || isWebPreviewSimulator()) {
      return simRunTransfer({
        taskId,
        url,
        filename,
        subdir: resolvedSubdir,
        mime: opts.mime || 'video/mp4',
        needsMux: Boolean(opts.needsMux),
        engine: 'sim-http',
        onProgress
      });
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
      onProgress({ taskId, phase: 'downloading', bytes: loaded, loaded, total, speed: loaded / sec, speedBps: loaded / sec, percent: total ? (loaded / total) * 100 : 50 });
    }
  }
  const blob = new Blob(chunks);
  saveBlobToBrowser(blob, filename);
  return { ok: true, bytes: loaded, filename, displayPath: `Downloads/${filename}`, uri: '', mime: '' };
}

export async function openSniffer({ url = 'https://', autoGrab = false } = {}) {
  const native = getVexzhaNative();
  if (native?.openSniffer) {
    return native.openSniffer({ url, autoGrab: Boolean(autoGrab) });
  }
  if (native?.openLiveSniffer) {
    return native.openLiveSniffer({ url, autoGrab: Boolean(autoGrab) });
  }
  const ios = getIOSBridge();
  if (ios?.openSnifferBrowser) {
    ios.openSnifferBrowser(url);
    return { ok: true, launched: 'ios' };
  }
  return { ok: false, webFallback: true };
}

export async function openLiveSniffer(urlOrOpts = 'https://') {
  if (typeof urlOrOpts === 'object' && urlOrOpts !== null) {
    return openSniffer(urlOrOpts);
  }
  return openSniffer({ url: urlOrOpts, autoGrab: false });
}

export async function openCookieLogin(domainOrUrl) {
  const raw = String(domainOrUrl || '').trim();
  let domain = raw;
  let url = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      domain = new URL(raw).hostname.replace(/^www\./, '');
    } else if (raw) {
      domain = raw.replace(/^www\./, '');
      url = `https://${domain}/`;
    }
  } catch {}
  const native = getVexzhaNative();
  if (native?.openCookieLogin) {
    const res = await native.openCookieLogin({ domain, url });
    if (res?.ok && res?.cookies) {
      setDomainCookie(res.domain || domain, res.cookies);
    }
    return res;
  }
  const ios = getIOSBridge();
  if (ios?.openCookieLogin) {
    const res = await ios.openCookieLogin(url);
    if (res?.cookies) setDomainCookie(domain, res.cookies);
    return res;
  }
  return { ok: false, webFallback: true, domain };
}

export async function getSavedCookies(domain) {
  const clean = String(domain || '').toLowerCase().replace(/^www\./, '').trim();
  const native = getVexzhaNative();
  if (native?.getSavedCookies) {
    try {
      const res = await native.getSavedCookies({ domain: clean });
      if (res?.cookies) return res.cookies;
    } catch {}
  }
  const map = getCookiesMap();
  return map[clean] || '';
}

export async function listCookieDomains() {
  const localDomains = Object.keys(getCookiesMap());
  const native = getVexzhaNative();
  if (native?.listCookieDomains) {
    try {
      const res = await native.listCookieDomains();
      const natDomains = Array.isArray(res?.domains) ? res.domains : [];
      return [...new Set([...natDomains, ...localDomains])].sort();
    } catch {}
  }
  return localDomains.sort();
}

export async function clearSavedCookies(domain) {
  const clean = String(domain || '').toLowerCase().replace(/^www\./, '').trim();
  removeDomainCookie(clean);
  const native = getVexzhaNative();
  if (native?.clearSavedCookies) {
    try {
      return await native.clearSavedCookies({ domain: clean });
    } catch {}
  }
  return { ok: true };
}

export async function generateVideoThumbnail(path) {
  const native = getVexzhaNative();
  if (native?.generateVideoThumbnail && path) {
    try {
      return await native.generateVideoThumbnail({ path });
    } catch {}
  }
  const ios = getIOSBridge();
  if (ios?.generateVideoThumbnail && path) {
    try {
      return await ios.generateVideoThumbnail(path);
    } catch {}
  }
  return { ok: false };
}

export async function muxVideoAudio(opts = {}) {
  ensureNativeListeners();
  const s = getSettings();
  const taskId = opts.taskId || `mux_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const media = getVexzhaMedia();
  if (media?.muxVideoAudio) {
    if (onProgress) PROGRESS_CALLBACKS.set(taskId, onProgress);
    try {
      const payload = {
        ...opts,
        taskId,
        subdir: opts.subdir || s.storageSubdir || 'Download/Vexzha',
        storageTreeUri: opts.storageTreeUri ?? s.storageTreeUri ?? ''
      };
      delete payload.onProgress;
      return await media.muxVideoAudio(payload);
    } finally {
      PROGRESS_CALLBACKS.delete(taskId);
    }
  }
  if (!isCapacitorNative()) {
    if (opts.taskId || isSimUrl(opts.videoUrl)) {
      return simRunTransfer({
        taskId,
        url: opts.videoUrl || opts.videoUri || 'sim://mux',
        filename: opts.filename || 'muxed.mp4',
        subdir: opts.subdir || 'Download/Vexzha',
        mime: 'video/mp4',
        needsMux: true,
        engine: 'sim-ffmpeg',
        onProgress
      });
    }
    return simMediaToolAction('muxVideoAudio', opts);
  }
  return { ok: false, unsupported: true };
}

export async function compressVideo(opts = {}) {
  const media = getVexzhaMedia();
  if (media?.compressVideo) return media.compressVideo(opts);
  if (media?.transcodeVideo) return media.transcodeVideo(opts);
  if (!isCapacitorNative() && opts.simulated) return simMediaToolAction('compressVideo', opts);
  return { ok: false, unsupported: true };
}

export async function extractAudio(opts = {}) {
  const media = getVexzhaMedia();
  if (media?.extractAudio) return media.extractAudio(opts);
  if (!isCapacitorNative() && opts.simulated) return simMediaToolAction('extractAudio', opts);
  return { ok: false, unsupported: true };
}

export async function pdfMerge(opts = {}) {
  const media = getVexzhaMedia();
  if (media?.pdfMerge) return media.pdfMerge(opts);
  if (!isCapacitorNative()) return simMediaToolAction('pdfMerge', opts);
  return { ok: false, unsupported: true };
}

export async function pdfSplit(opts = {}) {
  const media = getVexzhaMedia();
  if (media?.pdfSplit) return media.pdfSplit(opts);
  if (!isCapacitorNative()) return simMediaToolAction('pdfSplit', opts);
  return { ok: false, unsupported: true };
}

export async function imagesToPdf(opts = {}) {
  const media = getVexzhaMedia();
  if (media?.imagesToPdf) return media.imagesToPdf(opts);
  return { ok: false, unsupported: true };
}

export async function getEngineStatus() {
  const eng = getVexzhaEngine();
  if (eng?.getEngineStatus) {
    try {
      return await eng.getEngineStatus();
    } catch {}
  }
  if (!isCapacitorNative()) {
    return simGetEngineStatus();
  }
  return {
    ok: false,
    webMode: !isCapacitorNative(),
    engines: {
      vexzhaJs: true,
      ytDlp: false,
      galleryDl: false,
      ffmpeg: false,
      aria2c: false,
      curlCffi: false
    }
  };
}

export async function extractWithYtDlp(url, opts = {}) {
  const eng = getVexzhaEngine();
  if (eng?.extractWithYtDlp) {
    return eng.extractWithYtDlp({ url, ...opts });
  }
  return { ok: false, unsupported: true };
}

export async function downloadWithYtDlp(url, opts = {}) {
  ensureNativeListeners();
  const s = getSettings();
  const taskId = opts.taskId || `yt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const eng = getVexzhaEngine();
  if (eng?.downloadWithYtDlp) {
    if (onProgress) PROGRESS_CALLBACKS.set(taskId, onProgress);
    try {
      const payload = {
        ...opts,
        url,
        taskId,
        cookieHeader: opts.cookieHeader ?? opts.cookies ?? '',
        useAria2c: opts.useAria2c ?? opts.useAria2 ?? true,
        embedSubs: Boolean(opts.embedSubs),
        embedThumb: Boolean(opts.embedThumb),
        subdir: opts.subdir || s.storageSubdir || 'Download/Vexzha',
        storageTreeUri: opts.storageTreeUri ?? s.storageTreeUri ?? '',
        saveToPhotos: opts.saveToPhotos !== false
      };
      delete payload.onProgress;
      return await eng.downloadWithYtDlp(payload);
    } finally {
      PROGRESS_CALLBACKS.delete(taskId);
    }
  }
  if (!isCapacitorNative()) {
    return simRunTransfer({
      taskId,
      url,
      filename: opts.filename || 'engine_media.mp4',
      subdir: opts.subdir || s.storageSubdir || 'Download/Vexzha',
      mime: opts.mime || 'video/mp4',
      needsMux: Boolean(opts.needsMux),
      engine: 'sim-yt-dlp',
      onProgress
    });
  }
  return { ok: false, unsupported: true };
}

export async function updateExtractors(opts = {}) {
  const eng = getVexzhaEngine();
  if (eng?.updateExtractors) {
    return eng.updateExtractors({
      packUrl: opts.packUrl || '',
      sha256: opts.sha256 || ''
    });
  }
  if (!isCapacitorNative()) {
    return { ok: true, simulated: true, version: '2026.12.15' };
  }
  return { ok: false, unsupported: true };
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
