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

export async function writeClipboardText(text) {
  try {
    const capClip = globalThis.Capacitor?.Plugins?.Clipboard;
    if (capClip?.write) {
      await capClip.write({ string: String(text || '') });
      return true;
    }
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(String(text || ''));
      return true;
    }
  } catch {}
  return false;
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
  const native = getVexzhaNative();
  if (native?.saveFileBytes) {
    const chunkSize = 0x8000;
    let bin = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const base64 = btoa(bin);
    return native.saveFileBytes({ filename, mime, subdir, base64 });
  }
  const blob = new Blob([bytes], { type: mime });
  saveBlobToBrowser(blob, filename);
  return { ok: true, filename, browserDownload: true };
}

export async function nativeDownloadUrl(url, filename, headers = {}, subdir = 'Download/Vexzha', onProgress = null) {
  const native = getVexzhaNative();
  if (native?.downloadFile) {
    const res = await native.downloadFile({ url, filename, headers, subdir });
    const ios = getIOSBridge();
    if (ios?.saveToCameraRoll && res?.path) ios.saveToCameraRoll(res.path);
    return res;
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
