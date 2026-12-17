import { formatBytes, formatFilename } from '../utils/filename.js';
import {
  addGalleryItem,
  addHistoryEntry,
  getGalleryItems,
  getPersistedQueue,
  getSettings,
  nextPlatformCounter,
  savePersistedQueue
} from '../utils/storage.js';
import {
  cancelDownload,
  downloadWithYtDlp,
  fetchMediaBytes,
  fileExists,
  generateVideoThumbnail,
  getNetworkStatus,
  listJobs,
  muxVideoAudio,
  nativeDownloadUrl,
  onDownloadProgress,
  onDownloadState,
  onNetworkStatusChange,
  saveBytesToDevice
} from '../bridge/nativeBridge.js';
import { buildPdfFromImages } from '../utils/pdfWriter.js';

export const DOWNLOAD_STATES = [
  'idle',
  'fetching_info',
  'ready_with_info',
  'running',
  'merging',
  'verifying',
  'publishing',
  'waiting_for_network',
  'completed',
  'canceled',
  'error'
];

export const ACTIVE_STATES = new Set([
  'idle',
  'fetching_info',
  'ready_with_info',
  'running',
  'merging',
  'verifying',
  'publishing',
  'waiting_for_network'
]);

export const RUNNING_TRANSFER_STATES = new Set(['running', 'merging', 'verifying', 'publishing']);

export const NON_RETRYABLE_REASONS = new Set([
  'user_cancel',
  'notif_cancel',
  'http_4xx',
  'integrity_fail',
  'mux_incompatible'
]);

export function isRetryableReason(reason) {
  if (!reason) return true;
  return !NON_RETRYABLE_REASONS.has(String(reason));
}

export function redactSecrets(input) {
  let out = String(input || '');
  if (!out) return '';
  out = out.replace(/(authorization\s*:\s*)(?:bearer\s+)?[^\r\n;|]+/gi, '$1[REDACTED]');
  out = out.replace(/((?:set-)?cookie\s*:\s*)[^\r\n|]+/gi, '$1[REDACTED]');
  out = out.replace(/\bbearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
  out = out.replace(/\bcookies?=[^;\s&]+/gi, 'cookie=[REDACTED]');
  out = out.replace(
    /([?&](?:signature|sig|token|auth|key|expires|policy|hdnea|lmt|key-pair-id|session_id|cf_clearance|access_token|x-amz-[a-z0-9-]+)=)[^&\s"'|]+/gi,
    '$1[REDACTED]'
  );
  return out;
}

export function formatErrorReport(task = {}) {
  const lines = [
    '=== Vexzha Error Report ===',
    `Task ID: ${task.id || 'n/a'}`,
    `Title: ${task.title || task.filename || 'Media'}`,
    `Platform: ${task.platform || 'Web'}`,
    `State: ${task.state || 'error'}`,
    `Reason: ${task.reason || 'unknown'}`,
    `Plan: ${task.planKind || 'direct'}`,
    `Source URL: ${redactSecrets(task.sourceUrl || task.url || '')}`,
    `Error: ${redactSecrets(task.error || '')}`,
    `Diag: ${redactSecrets(task.diag || '')}`,
    `Timestamp: ${new Date().toISOString()}`
  ];
  return lines.join('\n');
}

const scheduleFrame = typeof requestAnimationFrame === 'function'
  ? requestAnimationFrame
  : (fn) => setTimeout(fn, 16);

class DownloadManager {
  constructor() {
    this.tasks = [];
    this.listeners = new Set();
    this.eventListeners = new Set();
    this.runningCount = 0;
    this._emitPending = false;
    this._reservedKeys = new Set();
    this._stallTimer = null;
    this._bootReconciled = false;
    this._bridgeWired = false;
    this._restorePersistedTasks();
  }

  _restorePersistedTasks() {
    const saved = getPersistedQueue();
    if (saved.length) {
      this.tasks = saved.map((t) => ({
        ...t,
        state: t.state || t.status || 'canceled',
        status: t.state || t.status || 'canceled'
      }));
    }
  }

  _persistQueue() {
    const serializable = this.tasks.map((t) => ({
      id: t.id,
      parentId: t.parentId || '',
      childrenIds: Array.isArray(t.childrenIds) ? t.childrenIds : [],
      isPlaylistParent: Boolean(t.isPlaylistParent),
      title: t.title || '',
      filename: t.filename || '',
      url: t.url || '',
      audioUrl: t.audioUrl || '',
      formatId: t.formatId || '',
      planKind: t.planKind || 'direct',
      needsMux: Boolean(t.needsMux),
      thumbnail: t.thumbnail || '',
      sourceUrl: t.sourceUrl || '',
      platform: t.platform || 'Web',
      platformKey: t.platformKey || 'generic',
      category: t.category || 'video',
      isAdult: Boolean(t.isAdult),
      subdir: t.subdir || 'Download/Vexzha',
      storageTreeUri: t.storageTreeUri || '',
      displayPath: t.displayPath || '',
      uri: t.uri || '',
      thumbUri: t.thumbUri || '',
      mime: t.mime || '',
      state: t.state,
      status: t.state,
      reason: t.reason || '',
      interrupted: Boolean(t.interrupted),
      percent: Number(t.percent || 0),
      loaded: Number(t.loaded || 0),
      total: Number(t.total || 0),
      speedBps: Number(t.speedBps || 0),
      eta: Number(t.eta || 0),
      phase: t.phase || '',
      engine: t.engine || '',
      error: t.error || '',
      diag: t.diag || '',
      reResolvedOnce: Boolean(t.reResolvedOnce),
      recordedInLibrary: Boolean(t.recordedInLibrary),
      createdAt: t.createdAt || Date.now()
    }));
    savePersistedQueue(serializable);
  }

  _setTaskState(task, nextState, patch = {}) {
    if (!task) return;
    const prev = task.state;
    Object.assign(task, patch);
    task.state = nextState;
    task.status = nextState;
    if (nextState === 'completed') {
      task.percent = 100;
      this._releaseFilename(task);
    } else if (nextState === 'canceled' || nextState === 'error') {
      this._releaseFilename(task);
    }
    if (prev !== nextState || patch.reason !== undefined || patch.uri !== undefined) {
      this._persistQueue();
    }
    if (task.parentId) {
      this._syncPlaylistParent(task.parentId);
    }
  }

  _syncPlaylistParent(parentId) {
    const parent = this.tasks.find((t) => t.id === parentId);
    if (!parent || !parent.childrenIds?.length) return;
    const children = parent.childrenIds
      .map((cid) => this.tasks.find((t) => t.id === cid))
      .filter(Boolean);
    if (!children.length) return;
    const totalPct = children.reduce((s, c) => s + (c.state === 'completed' ? 100 : (c.percent || 0)), 0);
    parent.percent = Math.round(totalPct / children.length);
    const anyActive = children.some((c) => ACTIVE_STATES.has(c.state));
    if (!anyActive && ACTIVE_STATES.has(parent.state)) {
      const anyDone = children.some((c) => c.state === 'completed');
      const allCanceled = children.every((c) => c.state === 'canceled');
      const next = allCanceled ? 'canceled' : (anyDone ? 'completed' : 'error');
      this._setTaskState(parent, next, {
        reason: allCanceled ? (children[0]?.reason || 'user_cancel') : ''
      });
    }
    this.emit();
  }

  _ensureBridgeListeners() {
    if (this._bridgeWired) return;
    this._bridgeWired = true;

    onDownloadProgress((ev) => {
      const task = this.tasks.find((t) => t.id === ev.taskId);
      if (!task || !ACTIVE_STATES.has(task.state)) return;
      task.lastProgressAt = Date.now();
      task.phase = ev.phase || task.phase || 'downloading';
      task.engine = ev.engine || task.engine;
      if (ev.phase === 'merging' && task.state !== 'merging') {
        this._setTaskState(task, 'merging');
      } else if (ev.phase === 'verifying' && task.state !== 'verifying') {
        this._setTaskState(task, 'verifying');
      } else if (ev.phase === 'publishing' && task.state !== 'publishing') {
        this._setTaskState(task, 'publishing');
      }
      task.loaded = ev.bytes || task.loaded;
      task.total = ev.total || task.total;
      task.speedBps = ev.speed || 0;
      task.eta = ev.eta || 0;
      task.percent = Math.min(99, Math.round(ev.percent || 0));
      if (task.parentId) this._syncPlaylistParent(task.parentId);
      this.emit();
    });

    onDownloadState((ev) => {
      const task = this.tasks.find((t) => t.id === ev.taskId);
      if (!task) return;
      if (ev.state === 'canceled' && task.state !== 'canceled') {
        this._setTaskState(task, 'canceled', {
          reason: ev.reason || 'user_cancel',
          diag: ev.diag || task.diag,
          error: ev.reason === 'notif_cancel' ? 'Canceled from notification' : 'Download canceled'
        });
        this.emitEvent('canceled', task);
        this.emit();
      } else if (ev.state === 'waiting_for_network') {
        this._setTaskState(task, 'waiting_for_network', {
          reason: ev.reason || 'network_lost',
          diag: ev.diag || ''
        });
        this.emit();
      } else if (ev.state === 'error' && ev.reason === 'notif_cancel') {
        this._setTaskState(task, 'canceled', { reason: 'notif_cancel', diag: ev.diag || '' });
        this.emitEvent('canceled', task);
        this.emit();
      } else if (ev.state === 'merging' || ev.state === 'verifying' || ev.state === 'publishing') {
        this._setTaskState(task, ev.state, { phase: ev.state });
        this.emit();
      }
    });

    onNetworkStatusChange((st) => {
      if (st?.connected) {
        const s = getSettings();
        let resumed = 0;
        for (const t of this.tasks) {
          if (t.state !== 'waiting_for_network') continue;
          if (t.reason === 'wifi_only' && st.connectionType !== 'wifi') continue;
          if (t.reason === 'cellular_confirm' && !t.cellularApproved && st.connectionType === 'cellular' && s.confirmCellular) continue;
          this._setTaskState(t, 'idle', { reason: '' });
          resumed++;
        }
        if (resumed) {
          this.emit();
          this.pump();
        }
      } else {
        let paused = 0;
        for (const t of this.tasks) {
          if (t.state === 'idle' || t.state === 'ready_with_info') {
            this._setTaskState(t, 'waiting_for_network', { reason: 'network_lost' });
            paused++;
          }
        }
        if (paused) this.emit();
      }
    });

    if (!this._stallTimer && typeof setInterval === 'function') {
      this._stallTimer = setInterval(() => this._checkStalls(), 4000);
      if (typeof this._stallTimer.unref === 'function') this._stallTimer.unref();
    }
  }

  _checkStalls() {
    const now = Date.now();
    for (const t of this.tasks) {
      if (t.state !== 'running') continue;
      if (t.phase && t.phase !== 'downloading') continue;
      if (t.planKind === 'engine') continue;
      const last = t.lastProgressAt || t.startedAt || now;
      if (now - last > 25000) {
        t.lastProgressAt = now;
        t.stallCount = (t.stallCount || 0) + 1;
        if (t.stallCount <= 1 && isRetryableReason('stall')) {
          cancelDownload(t.id);
          this._setTaskState(t, 'idle', { reason: 'stall', error: 'Stalled; retrying once' });
          this.emit();
          this.pump();
        } else {
          cancelDownload(t.id);
          this._setTaskState(t, 'error', { reason: 'stall', error: 'Transfer stalled (no byte progress)' });
          this.emitEvent('error', t);
          this.emit();
        }
      }
    }
  }

  async reconcileBootJobs() {
    this._ensureBridgeListeners();
    this._bootReconciled = true;
    let nativeJobs = [];
    try {
      nativeJobs = await listJobs();
    } catch {
      nativeJobs = [];
    }
    const byId = new Map((nativeJobs || []).map((j) => [j.taskId, j]));
    let changed = false;

    for (const t of this.tasks) {
      const nj = byId.get(t.id);
      if (nj) {
        if (nj.state === 'completed' && t.state !== 'completed') {
          this._setTaskState(t, 'completed', {
            uri: nj.uri || t.uri,
            displayPath: nj.displayPath || t.displayPath || `${t.subdir}/${nj.filename || t.filename}`,
            filename: nj.filename || t.filename,
            mime: nj.mime || t.mime,
            total: nj.bytes || t.total,
            reason: '',
            interrupted: false
          });
          if (!t.recordedInLibrary) {
            this._recordLibraryAssets(t);
          }
          changed = true;
        } else if (nj.state === 'canceled' || nj.state === 'error') {
          this._setTaskState(t, nj.state, {
            reason: nj.reason || t.reason || (nj.state === 'canceled' ? 'interrupted' : ''),
            diag: nj.diag || t.diag,
            interrupted: nj.reason === 'interrupted'
          });
          changed = true;
        } else if (RUNNING_TRANSFER_STATES.has(nj.state)) {
          this._setTaskState(t, nj.state, { phase: nj.state });
          changed = true;
        }
      } else if (RUNNING_TRANSFER_STATES.has(t.state) || t.state === 'fetching_info') {
        this._setTaskState(t, 'canceled', {
          reason: 'interrupted',
          interrupted: true,
          error: 'Transfer interrupted before completion'
        });
        changed = true;
      }
    }

    for (const nj of nativeJobs || []) {
      if (!nj.taskId || this.tasks.some((t) => t.id === nj.taskId)) continue;
      if (RUNNING_TRANSFER_STATES.has(nj.state) || nj.state === 'completed') {
        this.tasks.unshift({
          id: nj.taskId,
          title: nj.filename || nj.taskId,
          filename: nj.filename || `${nj.taskId}.mp4`,
          url: '',
          sourceUrl: '',
          platform: 'Native',
          platformKey: 'generic',
          category: nj.mime?.startsWith('audio/') ? 'audio' : (nj.mime?.startsWith('image/') ? 'image' : 'video'),
          subdir: 'Download/Vexzha',
          displayPath: nj.displayPath || '',
          uri: nj.uri || '',
          mime: nj.mime || '',
          state: nj.state,
          status: nj.state,
          reason: nj.reason || '',
          percent: nj.state === 'completed' ? 100 : 0,
          loaded: nj.bytes || 0,
          total: nj.bytes || 0,
          speedBps: 0,
          diag: nj.diag || '',
          recordedInLibrary: nj.state === 'completed'
        });
        changed = true;
      }
    }

    if (changed) {
      this._persistQueue();
      this.emit();
    }
    return this.tasks;
  }

  subscribe(fn) {
    this._ensureBridgeListeners();
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onEvent(fn) {
    this._ensureBridgeListeners();
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  emitEvent(type, task) {
    for (const fn of this.eventListeners) fn({ type, task });
  }

  emit() {
    if (this._emitPending) return;
    this._emitPending = true;
    scheduleFrame(() => {
      this._emitPending = false;
      const snap = this.getSnapshot();
      for (const fn of this.listeners) fn(snap);
    });
  }

  getSnapshot() {
    const active = this.tasks.filter((t) => ACTIVE_STATES.has(t.state));
    const avgPct = active.length
      ? active.reduce((s, t) => s + (t.percent || 0), 0) / active.length
      : 100;
    return { tasks: [...this.tasks], activeCount: active.length, avgPct };
  }

  getTaskByUrl(url) {
    if (!url) return null;
    return this.tasks.find((t) => t.url === url) || null;
  }

  _reservationKey(subdir, filename) {
    return `${String(subdir || 'Download/Vexzha').toLowerCase()}::${String(filename || '').toLowerCase()}`;
  }

  _reserveUniqueFilename(subdir, desired) {
    const clean = desired || `vexzha_${Date.now()}.mp4`;
    const dot = clean.lastIndexOf('.');
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';
    let candidate = clean;
    let idx = 2;
    while (this._reservedKeys.has(this._reservationKey(subdir, candidate))) {
      candidate = `${stem} (${idx})${ext}`;
      idx++;
    }
    const key = this._reservationKey(subdir, candidate);
    this._reservedKeys.add(key);
    return { filename: candidate, reservationKey: key };
  }

  _releaseFilename(task) {
    if (task?._reservationKey) {
      this._reservedKeys.delete(task._reservationKey);
      task._reservationKey = '';
    }
  }

  async checkDuplicate(meta = {}, format = {}) {
    const url = format.url || meta.sourceUrl || '';
    const formatId = format.formatId || format.id || '';
    const match = this.tasks.find((t) =>
      t.state !== 'canceled' &&
      t.state !== 'error' &&
      (t.url === url || (meta.sourceUrl && t.sourceUrl === meta.sourceUrl)) &&
      (t.formatId || '') === formatId
    );
    if (match) {
      if (match.state === 'completed' && match.uri) {
        const exists = await fileExists({ uri: match.uri, filename: match.filename, subdir: match.subdir });
        if (exists) return { duplicate: true, reason: 'disk_and_history', existing: match };
      } else if (ACTIVE_STATES.has(match.state)) {
        return { duplicate: true, reason: 'already_queued', existing: match };
      }
    }
    const galMatch = getGalleryItems().find((g) => g.url === url || (meta.sourceUrl && g.sourceUrl === meta.sourceUrl));
    if (galMatch) {
      const exists = await fileExists({ uri: galMatch.uri || '', filename: galMatch.filename, subdir: 'Download/Vexzha' });
      if (exists) return { duplicate: true, reason: 'disk', existing: galMatch };
    }
    return { duplicate: false };
  }

  async enqueueChecked(meta, format, opts = {}) {
    if (!opts.forceDuplicate) {
      const dup = await this.checkDuplicate(meta, format);
      if (dup.duplicate) return dup;
    }
    const task = this.enqueue(meta, format, opts);
    return { duplicate: false, task };
  }

  enqueue(meta = {}, format = {}, opts = {}) {
    this._ensureBridgeListeners();
    const settings = getSettings();
    const counter = nextPlatformCounter(meta.platformKey || 'web');
    const desiredName = opts.customFilename || formatFilename(settings.filenameTemplate, {
      platformKey: meta.platformKey,
      platform: meta.platform,
      author: meta.author,
      authorHandle: meta.authorHandle,
      title: meta.title,
      quality: format.quality || format.label,
      ext: format.ext || 'mp4'
    }, counter);

    const category = format.hasVideo ? 'video' : (format.hasAudio ? 'audio' : 'image');
    const defaultSubdir = category === 'audio' ? 'Music/Vexzha' : (settings.storageSubdir || settings.storageFolder || 'Download/Vexzha');
    const subdir = opts.subdir || defaultSubdir;
    const { filename, reservationKey } = this._reserveUniqueFilename(subdir, desiredName);

    const planKind = format.planKind || meta.planKind || ((format.needsMux && format.audioUrl) ? 'split' : (format.engineOnly ? 'engine' : 'direct'));

    const task = {
      id: opts.taskId || `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      parentId: opts.parentId || '',
      childrenIds: [],
      isPlaylistParent: false,
      _reservationKey: reservationKey,
      title: meta.title || filename,
      filename,
      url: format.url || meta.sourceUrl || '',
      audioUrl: format.audioUrl || '',
      formatId: format.formatId || format.id || '',
      formatSpec: format.formatSpec || '',
      planKind,
      needsMux: Boolean(format.needsMux && format.audioUrl),
      thumbnail: meta.thumbnail || '',
      sourceUrl: meta.sourceUrl || format.url || '',
      platform: meta.platform || 'Web',
      platformKey: meta.platformKey || 'generic',
      category,
      isAdult: Boolean(meta.isAdult),
      headers: format.headers || meta.headers || {},
      subdir,
      storageTreeUri: settings.storageTreeUri || '',
      useCookies: opts.useCookies !== undefined ? Boolean(opts.useCookies) : Boolean(format.cookies || meta.cookies),
      cookies: opts.cookies || format.cookies || meta.cookies || '',
      embedSubs: Boolean(opts.embedSubs),
      embedThumb: opts.embedThumb !== undefined ? Boolean(opts.embedThumb) : Boolean(settings.defaultEmbedThumb),
      useAria2: opts.useAria2 !== undefined ? Boolean(opts.useAria2) : Boolean(settings.defaultUseAria2),
      displayPath: '',
      uri: '',
      thumbUri: '',
      mime: format.mime || '',
      state: 'idle',
      status: 'idle',
      reason: '',
      interrupted: false,
      phase: 'idle',
      engine: '',
      percent: 0,
      loaded: 0,
      total: format.filesize || 0,
      speedBps: 0,
      eta: 0,
      error: '',
      diag: '',
      reResolvedOnce: false,
      cellularApproved: Boolean(opts.cellularApproved),
      recordedInLibrary: false,
      createdAt: Date.now()
    };

    this.tasks.unshift(task);
    this._persistQueue();
    this.emit();
    this.pump();
    return task;
  }

  enqueuePlaylist(meta = {}, entries = [], opts = {}) {
    this._ensureBridgeListeners();
    const settings = getSettings();
    const parentId = `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const parent = {
      id: parentId,
      parentId: '',
      childrenIds: [],
      isPlaylistParent: true,
      title: meta.title || 'Playlist',
      filename: `${meta.title || 'Playlist'} (${entries.length} items)`,
      url: meta.sourceUrl || '',
      sourceUrl: meta.sourceUrl || '',
      platform: meta.platform || 'Playlist',
      platformKey: meta.platformKey || 'youtube',
      category: 'video',
      isAdult: Boolean(meta.isAdult),
      subdir: opts.subdir || settings.storageSubdir || 'Download/Vexzha',
      state: 'running',
      status: 'running',
      reason: '',
      percent: 0,
      loaded: 0,
      total: entries.reduce((s, e) => s + (e.filesize || 0), 0),
      speedBps: 0,
      error: '',
      diag: '',
      createdAt: Date.now()
    };
    this.tasks.unshift(parent);
    const children = [];
    entries.forEach((entry, idx) => {
      const child = this.enqueue(
        {
          ...meta,
          title: entry.title || `${meta.title || 'Playlist'} #${idx + 1}`,
          sourceUrl: entry.url || meta.sourceUrl
        },
        {
          id: `pl-${idx + 1}`,
          formatId: `pl-${idx + 1}`,
          label: entry.quality || '1080p',
          quality: entry.quality || '1080p',
          ext: entry.ext || 'mp4',
          url: entry.url,
          filesize: entry.filesize || 0,
          hasVideo: true,
          hasAudio: true,
          planKind: 'engine'
        },
        { ...opts, parentId }
      );
      parent.childrenIds.push(child.id);
      children.push(child);
    });
    this._persistQueue();
    this.emit();
    return { parent, children };
  }

  async exportCarouselPdf(meta, preset = 'fit') {
    const imgs = (meta.items || []).filter((i) => i.type === 'image' && i.url);
    if (!imgs.length) throw new Error('No images in this post to export.');

    const frames = [];
    const reqHeaders = { ...(meta.headers || {}) };
    if (!reqHeaders.Referer && !reqHeaders.referer && meta.sourceUrl) {
      reqHeaders.Referer = meta.sourceUrl;
    }
    for (const item of imgs) {
      const bytes = await fetchMediaBytes(item.url, reqHeaders);
      if (bytes && bytes.length) frames.push({ bytes });
    }
    if (!frames.length) throw new Error('Could not fetch images for PDF.');
    const pdfBytes = await buildPdfFromImages(frames, { preset });
    const settings = getSettings();
    const filename = formatFilename(settings.filenameTemplate, {
      ...meta,
      quality: `${frames.length}p`,
      ext: 'pdf'
    }, nextPlatformCounter(meta.platformKey || 'web'));
    const saved = await saveBytesToDevice(pdfBytes, filename, 'application/pdf', settings.storageSubdir || settings.storageFolder, {
      saveToPhotos: false,
      notify: true
    });
    const displayPath = saved?.displayPath || `Download/Vexzha/${filename}`;
    const uri = saved?.uri || '';
    addHistoryEntry({
      title: meta.title,
      url: meta.sourceUrl,
      platform: meta.platform,
      platformKey: meta.platformKey,
      filename,
      displayPath,
      uri,
      mime: 'application/pdf',
      filesize: pdfBytes.length,
      category: 'pdf',
      isAdult: Boolean(meta.isAdult),
      status: 'completed'
    });
    addGalleryItem({
      title: `${meta.title} (${frames.length}p PDF)`,
      filename,
      displayPath,
      uri,
      mime: 'application/pdf',
      platform: meta.platform,
      category: 'pdf',
      url: meta.thumbnail || imgs[0].url,
      filesize: pdfBytes.length,
      pages: frames.length,
      isAdult: Boolean(meta.isAdult)
    });
    this.emitEvent('done', {
      id: `pdf_${Date.now()}`,
      title: meta.title,
      filename,
      displayPath,
      uri,
      mime: 'application/pdf',
      total: pdfBytes.length,
      sourceUrl: meta.sourceUrl || '',
      platform: meta.platform || 'Web',
      category: 'pdf',
      state: 'completed',
      status: 'completed'
    });
    return { filename, displayPath, uri, bytes: pdfBytes.length, pages: frames.length };
  }

  pump() {
    if (this._pumping) return;
    this._pumping = true;
    try {
      const maxWorkers = Math.max(1, Math.min(8, Number(getSettings().maxWorkers) || 3));
      while (this.runningCount < maxWorkers) {
        const next = this.tasks.find((t) => !t.isPlaylistParent && (t.state === 'idle' || t.state === 'ready_with_info'));
        if (!next) break;
        this.runTask(next);
      }
    } finally {
      this._pumping = false;
    }
  }

  async _enforceNetworkGuard(task) {
    const settings = getSettings();
    const st = await getNetworkStatus();
    if (!st.connected) {
      this._setTaskState(task, 'waiting_for_network', {
        reason: 'network_lost',
        error: 'Waiting for network connection'
      });
      this.emit();
      return false;
    }
    if (st.connectionType === 'cellular') {
      if (settings.wifiOnly) {
        this._setTaskState(task, 'waiting_for_network', {
          reason: 'wifi_only',
          error: 'Waiting for Wi-Fi'
        });
        this.emit();
        return false;
      }
      if (settings.confirmCellular && !task.cellularApproved) {
        this._setTaskState(task, 'waiting_for_network', {
          reason: 'cellular_confirm',
          error: 'Waiting for cellular download approval'
        });
        this.emitEvent('cellular_confirm', task);
        this.emit();
        return false;
      }
    }
    return true;
  }

  approveCellular(taskId) {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) return false;
    t.cellularApproved = true;
    if (t.state === 'waiting_for_network') {
      this._setTaskState(t, 'idle', { reason: '', error: '' });
      this.emit();
      this.pump();
    }
    return true;
  }

  _recordLibraryAssets(task) {
    if (task.recordedInLibrary) return;
    task.recordedInLibrary = true;
    addHistoryEntry({
      title: task.title,
      url: task.sourceUrl,
      platform: task.platform,
      platformKey: task.platformKey,
      filename: task.filename,
      displayPath: task.displayPath,
      uri: task.uri,
      mime: task.mime,
      filesize: task.total,
      category: task.category,
      isAdult: task.isAdult,
      status: 'completed'
    });

    addGalleryItem({
      title: task.title,
      filename: task.filename,
      displayPath: task.displayPath,
      uri: task.uri,
      thumbUri: task.thumbUri || '',
      mime: task.mime,
      platform: task.platform,
      category: task.category,
      url: task.url,
      thumbnail: task.category === 'image' ? task.url : (task.thumbnail || ''),
      sourceUrl: task.sourceUrl,
      filesize: task.total,
      isAdult: task.isAdult
    });
  }

  async runTask(task) {
    if (!task || task.state === 'canceled' || RUNNING_TRANSFER_STATES.has(task.state)) return;
    this.runningCount++;
    task.startedAt = Date.now();
    task.lastProgressAt = Date.now();
    this._setTaskState(task, 'running', { phase: 'preparing', reason: '', error: '' });
    this.emit();

    const onProg = (prog) => {
      if (task.state === 'canceled') return;
      task.lastProgressAt = Date.now();
      task.loaded = prog.bytes ?? prog.loaded ?? 0;
      task.total = prog.total || task.total;
      task.speedBps = prog.speed ?? prog.speedBps ?? 0;
      task.eta = prog.eta || 0;
      task.phase = prog.phase || task.phase;
      task.engine = prog.engine || task.engine;
      task.percent = Math.min(99, Math.round(prog.percent || 0));
      if (task.parentId) this._syncPlaylistParent(task.parentId);
      this.emit();
    };

    try {
      const netOk = await this._enforceNetworkGuard(task);
      if (!netOk || task.state === 'canceled') return;
      task.phase = 'downloading';
      const settings = getSettings();
      let res = null;
      if (task.planKind === 'engine' || task.planKind === 'manifest') {
        res = await downloadWithYtDlp(task.sourceUrl || task.url, {
          taskId: task.id,
          filename: task.filename,
          formatId: task.formatSpec || task.formatId,
          subdir: task.subdir,
          storageTreeUri: task.storageTreeUri,
          headers: task.headers,
          cookies: task.useCookies ? task.cookies : '',
          embedSubs: task.embedSubs,
          embedThumb: task.embedThumb,
          useAria2: task.useAria2,
          needsMux: task.needsMux,
          mime: task.mime,
          saveToPhotos: Boolean(settings.saveToPhotos),
          onProgress: onProg
        });
      } else if (task.planKind === 'split' || (task.needsMux && task.audioUrl)) {
        const muxRes = await muxVideoAudio({
          taskId: task.id,
          videoUrl: task.url,
          audioUrl: task.audioUrl,
          filename: task.filename,
          subdir: task.subdir,
          storageTreeUri: task.storageTreeUri,
          headers: task.headers,
          onProgress: onProg
        });
        if (muxRes?.ok) res = muxRes;
        else if (muxRes?.reason === 'mux_incompatible') {
          throw Object.assign(new Error(muxRes.error || 'Incompatible video/audio streams'), {
            reason: 'mux_incompatible',
            diag: muxRes.diag || ''
          });
        }
      }

      if (!res || res.unsupported) {
        res = await nativeDownloadUrl(
          task.url,
          task.filename,
          task.headers,
          task.subdir,
          onProg,
          {
            taskId: task.id,
            storageTreeUri: task.storageTreeUri,
            mime: task.mime,
            needsMux: task.needsMux,
            saveToPhotos: Boolean(settings.saveToPhotos)
          }
        );
      }

      if (task.state === 'canceled') return;
      if (res && res.ok === false) {
        throw Object.assign(new Error(res.error || 'Download failed'), {
          reason: res.reason || '',
          diag: res.diag || ''
        });
      }

      const finalSubdir = res?.displayPath ? '' : `${task.subdir}/`;
      this._setTaskState(task, 'completed', {
        percent: 100,
        total: res?.bytes || task.loaded || task.total,
        filename: res?.filename || task.filename,
        displayPath: res?.displayPath || `${finalSubdir}${res?.filename || task.filename}`,
        uri: res?.uri || res?.path || '',
        mime: res?.mime || task.mime,
        reason: '',
        interrupted: false
      });

      if (task.category === 'video' && task.uri) {
        const th = await generateVideoThumbnail(task.uri);
        if (th?.ok && th.thumbPath) {
          task.thumbUri = th.thumbPath;
          this._persistQueue();
        }
      }

      this._recordLibraryAssets(task);
      this.emitEvent('done', task);
    } catch (err) {
      if (task.state === 'canceled') return;
      const reason = err?.reason || (/403/.test(err?.message || '') ? 'http_403' : (/40[0-9]|41[0-9]|42[0-9]/.test(err?.message || '') ? 'http_4xx' : ''));
      const diag = err?.diag || err?.stack || err?.message || '';

      if (reason === 'notif_cancel' || reason === 'user_cancel') {
        this._setTaskState(task, 'canceled', { reason, diag, error: err?.message || 'Canceled' });
        this.emitEvent('canceled', task);
        return;
      }

      if (reason === 'network_lost') {
        this._setTaskState(task, 'waiting_for_network', { reason: 'network_lost', diag, error: 'Waiting for network' });
        return;
      }

      if (reason === 'http_403' && !task.reResolvedOnce && task.sourceUrl && globalThis.VexzhaScrapers?.extract) {
        task.reResolvedOnce = true;
        this._setTaskState(task, 'fetching_info', { reason: 'http_403', error: 'Refreshing expired link (1/1)...', diag });
        this.emit();
        try {
          const fresh = await globalThis.VexzhaScrapers.extract(task.sourceUrl, {});
          const nextFmt = fresh?.ok && (fresh.formats?.find((f) => (f.formatId || f.id) === task.formatId) || fresh.formats?.[0]);
          if (nextFmt?.url && nextFmt.url !== task.url) {
            task.url = nextFmt.url;
            task.headers = nextFmt.headers || fresh.headers || task.headers;
            this._setTaskState(task, 'idle', { reason: '', error: '' });
            this.emit();
            return;
          }
        } catch {}
      }

      this._setTaskState(task, 'error', {
        reason,
        diag,
        error: err?.message || 'Download failed'
      });

      addHistoryEntry({
        title: task.title,
        url: task.sourceUrl,
        platform: task.platform,
        platformKey: task.platformKey,
        filename: task.filename,
        category: task.category,
        isAdult: task.isAdult,
        status: 'error',
        error: redactSecrets(task.error)
      });
      this.emitEvent('error', task);
    } finally {
      this.runningCount = Math.max(0, this.runningCount - 1);
      this.emit();
      this.pump();
    }
  }

  cancelTask(id, reason = 'user_cancel') {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    if (t.isPlaylistParent && t.childrenIds?.length) {
      for (const cid of t.childrenIds) {
        this.cancelTask(cid, reason);
      }
      this._setTaskState(t, 'canceled', { reason, error: 'Playlist canceled' });
      this.emitEvent('canceled', t);
      this.emit();
      return;
    }
    if (ACTIVE_STATES.has(t.state)) {
      this._setTaskState(t, 'canceled', { reason, error: reason === 'notif_cancel' ? 'Canceled from notification' : 'Canceled' });
      cancelDownload(id);
      this.emitEvent('canceled', t);
      this.emit();
    }
  }

  retryTask(id, { manual = true } = {}) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return false;
    if (!manual && !isRetryableReason(t.reason)) {
      return false;
    }
    if (t.state === 'error' || t.state === 'canceled' || t.state === 'waiting_for_network') {
      const { filename, reservationKey } = this._reserveUniqueFilename(t.subdir, t.filename);
      t.filename = filename;
      t._reservationKey = reservationKey;
      this._setTaskState(t, 'idle', { reason: '', error: '', percent: 0, interrupted: false });
      this.emit();
      this.pump();
      return true;
    }
    return false;
  }

  retryAllFailed() {
    let count = 0;
    for (const t of this.tasks) {
      if (t.isPlaylistParent) continue;
      if ((t.state === 'error' || t.state === 'canceled') && isRetryableReason(t.reason)) {
        this._setTaskState(t, 'idle', { reason: '', error: '', percent: 0, interrupted: false });
        count++;
      }
    }
    if (count) {
      this.emit();
      this.pump();
    }
    return count;
  }

  removeTask(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (t && ACTIVE_STATES.has(t.state)) {
      cancelDownload(id);
    }
    this._releaseFilename(t);
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this._persistQueue();
    this.emit();
  }

  clearCompleted() {
    this.tasks = this.tasks.filter((t) => ACTIVE_STATES.has(t.state));
    this._persistQueue();
    this.emit();
  }

  formatTaskLine(t) {
    const size = t.total ? formatBytes(t.total) : (t.loaded ? formatBytes(t.loaded) : '?');
    const speed = t.speedBps ? `${formatBytes(t.speedBps)}/s` : '';
    return `${size}${speed ? ` · ${speed}` : ''}`;
  }
}

export const downloadManager = new DownloadManager();
