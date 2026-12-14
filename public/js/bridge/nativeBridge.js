export function getVexzhaNative() {
  if (!globalThis.VexzhaNative && globalThis.Capacitor?.Plugins?.VexzhaNative) {
    globalThis.VexzhaNative = globalThis.Capacitor.Plugins.VexzhaNative;
  }
  return globalThis.VexzhaNative || null;
}

export function isCapacitorNative() {
  return Boolean(globalThis.Capacitor?.isNativePlatform?.() || getVexzhaNative());
}

export async function readClipboardText() {
  try {
    const capClip = globalThis.Capacitor?.Plugins?.Clipboard;
    if (capClip?.read) {
      const res = await capClip.read();
      return res?.value || '';
    }
    if (globalThis.navigator?.clipboard?.readText) {
      return await globalThis.navigator.clipboard.readText();
    }
  } catch {}
  return '';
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

export async function saveBytesToDevice(bytes, filename, mime = 'application/octet-stream', subdir = 'Download/Vexzha') {
  if (globalThis.VexzhaNative?.saveFileBytes) {
    const bin = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
    const base64 = btoa(bin);
    return globalThis.VexzhaNative.saveFileBytes({ filename, mime, subdir, base64 });
  }
  const blob = new Blob([bytes], { type: mime });
  saveBlobToBrowser(blob, filename);
  return { ok: true, filename, browserDownload: true };
}

export async function nativeDownloadUrl(url, filename, headers = {}, subdir = 'Download/Vexzha', onProgress = null) {
  if (globalThis.VexzhaNative?.downloadFile) {
    return globalThis.VexzhaNative.downloadFile({ url, filename, headers, subdir });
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
  return { ok: true, bytes: loaded, filename };
}

export async function biometricVerify(reason = 'Unlock Vexzha Vault') {
  const bio = globalThis.Capacitor?.Plugins?.NativeBiometric;
  if (!bio?.verifyIdentity) return { ok: false, unavailable: true };
  try {
    await bio.verifyIdentity({ reason, title: 'Vexzha Vault' });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Biometric rejected' };
  }
}
