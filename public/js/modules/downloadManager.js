import { formatBytes, formatFilename } from '../utils/filename.js';
import { addGalleryItem, addHistoryEntry, getSettings, nextPlatformCounter } from '../utils/storage.js';
import { fetchMediaBytes, nativeDownloadUrl, saveBytesToDevice } from '../bridge/nativeBridge.js';
import { buildPdfFromImages } from '../utils/pdfWriter.js';

class DownloadManager {
  constructor() {
    this.tasks = [];
    this.listeners = new Set();
    this.eventListeners = new Set();
    this.runningCount = 0;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onEvent(fn) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  emitEvent(type, task) {
    for (const fn of this.eventListeners) fn({ type, task });
  }

  emit() {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
  }

  getSnapshot() {
    const active = this.tasks.filter((t) => t.status === 'downloading' || t.status === 'queued');
    const avgPct = active.length
      ? active.reduce((s, t) => s + t.percent, 0) / active.length
      : 100;
    return { tasks: [...this.tasks], activeCount: active.length, avgPct };
  }

  getTaskByUrl(url) {
    if (!url) return null;
    return this.tasks.find((t) => t.url === url) || null;
  }

  enqueue(meta, format) {
    const settings = getSettings();
    const counter = nextPlatformCounter(meta.platformKey || 'web');
    const filename = formatFilename(settings.filenameTemplate, {
      platformKey: meta.platformKey,
      platform: meta.platform,
      author: meta.author,
      authorHandle: meta.authorHandle,
      title: meta.title,
      quality: format.quality || format.label,
      ext: format.ext || 'mp4'
    }, counter);

    const task = {
      id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: meta.title || filename,
      filename,
      url: format.url,
      thumbnail: meta.thumbnail || '',
      sourceUrl: meta.sourceUrl || format.url,
      platform: meta.platform || 'Web',
      platformKey: meta.platformKey || 'generic',
      category: format.hasVideo ? 'video' : (format.hasAudio ? 'audio' : 'image'),
      isAdult: Boolean(meta.isAdult),
      headers: format.headers || meta.headers || {},
      subdir: settings.storageFolder || 'Download/Vexzha',
      displayPath: '',
      uri: '',
      mime: format.mime || '',
      status: 'queued',
      percent: 0,
      loaded: 0,
      total: format.filesize || 0,
      speedBps: 0,
      error: ''
    };

    this.tasks.unshift(task);
    this.emit();
    this.pump();
    return task;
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
    const saved = await saveBytesToDevice(pdfBytes, filename, 'application/pdf', settings.storageFolder, {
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
      status: 'done'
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
      status: 'done'
    });
    return { filename, displayPath, uri, bytes: pdfBytes.length, pages: frames.length };
  }

  pump() {
    const maxWorkers = Math.max(1, Math.min(20, Number(getSettings().maxWorkers) || 3));
    while (this.runningCount < maxWorkers) {
      const next = this.tasks.find((t) => t.status === 'queued');
      if (!next) break;
      this.runTask(next);
    }
  }

  async runTask(task) {
    this.runningCount++;
    task.status = 'downloading';
    this.emit();

    try {
      const settings = getSettings();
      const res = await nativeDownloadUrl(
        task.url,
        task.filename,
        task.headers,
        task.subdir,
        (prog) => {
          task.loaded = prog.loaded || 0;
          task.total = prog.total || task.total;
          task.speedBps = prog.speedBps || 0;
          task.percent = Math.min(99, Math.round(prog.percent || 0));
          this.emit();
        },
        { taskId: task.id, saveToPhotos: Boolean(settings.saveToPhotos) }
      );

      task.status = 'done';
      task.percent = 100;
      task.total = res?.bytes || task.loaded || task.total;
      task.filename = res?.filename || task.filename;
      task.displayPath = res?.displayPath || `${task.subdir}/${task.filename}`;
      task.uri = res?.uri || res?.path || '';
      task.mime = res?.mime || task.mime;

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
        status: 'done'
      });

      addGalleryItem({
        title: task.title,
        filename: task.filename,
        displayPath: task.displayPath,
        uri: task.uri,
        mime: task.mime,
        platform: task.platform,
        category: task.category,
        url: task.url,
        thumbnail: task.category === 'image' ? task.url : (task.thumbnail || ''),
        sourceUrl: task.sourceUrl,
        filesize: task.total,
        isAdult: task.isAdult
      });

      this.emitEvent('done', task);
    } catch (err) {
      task.status = 'error';
      task.error = err?.message || 'Download failed';
      addHistoryEntry({
        title: task.title,
        url: task.sourceUrl,
        platform: task.platform,
        platformKey: task.platformKey,
        filename: task.filename,
        category: task.category,
        isAdult: task.isAdult,
        status: 'error',
        error: task.error
      });
      this.emitEvent('error', task);
    } finally {
      this.runningCount--;
      this.emit();
      this.pump();
    }
  }

  cancelTask(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (t && (t.status === 'queued' || t.status === 'downloading')) {
      t.status = 'cancelled';
      this.emit();
    }
  }

  retryTask(id) {
    const t = this.tasks.find((x) => x.id === id);
    if (t && (t.status === 'error' || t.status === 'cancelled')) {
      t.status = 'queued';
      t.error = '';
      t.percent = 0;
      this.emit();
      this.pump();
    }
  }

  retryAllFailed() {
    let count = 0;
    for (const t of this.tasks) {
      if (t.status === 'error' || t.status === 'cancelled') {
        t.status = 'queued';
        t.error = '';
        t.percent = 0;
        count++;
      }
    }
    if (count) {
      this.emit();
      this.pump();
    }
    return count;
  }

  clearCompleted() {
    this.tasks = this.tasks.filter((t) => t.status === 'queued' || t.status === 'downloading');
    this.emit();
  }

  formatTaskLine(t) {
    const size = t.total ? formatBytes(t.total) : (t.loaded ? formatBytes(t.loaded) : '?');
    const speed = t.speedBps ? `${formatBytes(t.speedBps)}/s` : '';
    return `${size}${speed ? ` · ${speed}` : ''}`;
  }
}

export const downloadManager = new DownloadManager();
