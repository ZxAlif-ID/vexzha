import { formatBytes, formatFilename } from '../utils/filename.js';
import { addGalleryItem, addHistoryEntry, getSettings, nextPlatformCounter } from '../utils/storage.js';
import { nativeDownloadUrl, saveBytesToDevice } from '../bridge/nativeBridge.js';
import { buildPdfFromJpegs } from '../utils/pdfWriter.js';

class DownloadManager {
  constructor() {
    this.tasks = [];
    this.listeners = new Set();
    this.runningCount = 0;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this.getSnapshot());
  }

  getSnapshot() {
    const active = this.tasks.filter((t) => t.status === 'downloading' || t.status === 'queued');
    const avgPct = active.length
      ? active.reduce((s, t) => s + t.percent, 0) / active.length
      : 100;
    return { tasks: [...this.tasks], activeCount: active.length, avgPct };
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
      sourceUrl: meta.sourceUrl || format.url,
      platform: meta.platform || 'Web',
      platformKey: meta.platformKey || 'generic',
      category: format.hasVideo ? 'video' : (format.hasAudio ? 'audio' : 'image'),
      isAdult: Boolean(meta.isAdult),
      headers: format.headers || {},
      subdir: settings.storageFolder || 'Download/Vexzha',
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
    for (const item of imgs) {
      const resp = await fetch(item.url);
      if (!resp.ok) continue;
      const buf = new Uint8Array(await resp.arrayBuffer());
      // Convert non-JPEG images via canvas if in browser
      if (buf[0] === 0xff && buf[1] === 0xd8) {
        frames.push({ bytes: buf });
      } else if (typeof document !== 'undefined') {
        const blob = new Blob([buf]);
        const bmp = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        canvas.getContext('2d').drawImage(bmp, 0, 0);
        const jpgBlob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
        frames.push({ bytes: new Uint8Array(await jpgBlob.arrayBuffer()), width: bmp.width, height: bmp.height });
      }
    }
    if (!frames.length) throw new Error('Could not decode JPEG image frames for PDF.');
    const pdfBytes = buildPdfFromJpegs(frames, { preset });
    const settings = getSettings();
    const filename = formatFilename(settings.filenameTemplate, {
      ...meta,
      quality: `${frames.length}p`,
      ext: 'pdf'
    }, nextPlatformCounter(meta.platformKey || 'web'));
    await saveBytesToDevice(pdfBytes, filename, 'application/pdf', settings.storageFolder);
    addHistoryEntry({
      title: meta.title,
      url: meta.sourceUrl,
      platform: meta.platform,
      platformKey: meta.platformKey,
      filename,
      filesize: pdfBytes.length,
      category: 'pdf',
      isAdult: Boolean(meta.isAdult),
      status: 'done'
    });
    return { filename, bytes: pdfBytes.length, pages: frames.length };
  }

  pump() {
    const maxWorkers = Math.max(1, Math.min(20, Number(getSettings().maxWorkers) || 4));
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
      const res = await nativeDownloadUrl(task.url, task.filename, task.headers, task.subdir, (prog) => {
        task.loaded = prog.loaded || 0;
        task.total = prog.total || task.total;
        task.speedBps = prog.speedBps || 0;
        task.percent = Math.min(99, Math.round(prog.percent || 0));
        this.emit();
      });

      task.status = 'done';
      task.percent = 100;
      task.total = res?.bytes || task.loaded || task.total;

      addHistoryEntry({
        title: task.title,
        url: task.sourceUrl,
        platform: task.platform,
        platformKey: task.platformKey,
        filename: task.filename,
        filesize: task.total,
        category: task.category,
        isAdult: task.isAdult,
        status: 'done'
      });

      addGalleryItem({
        title: task.title,
        filename: task.filename,
        platform: task.platform,
        category: task.category,
        url: task.url,
        filesize: task.total,
        isAdult: task.isAdult
      });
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

  formatTaskLine(t) {
    const size = t.total ? formatBytes(t.total) : (t.loaded ? formatBytes(t.loaded) : '?');
    const speed = t.speedBps ? `${formatBytes(t.speedBps)}/s` : '';
    return `${size}${speed ? ` (${speed})` : ''}`;
  }
}

export const downloadManager = new DownloadManager();
