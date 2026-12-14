import { escapeHtml, formatBytes } from '../utils/filename.js';
import { getCookiesForUrl, getSettings, isAgeConfirmed } from '../utils/storage.js';
import { readClipboardText, triggerHaptic } from '../bridge/nativeBridge.js';
import { downloadManager } from './downloadManager.js';
import { iconSvg } from '../utils/icons.js';
import { t } from '../i18n/index.js';

export function initHomeView(container, openDialog, toast) {
  let batchMode = false;
  let audioOnly = false;
  let lastResult = null;
  let batchFailures = [];

  function getApi() {
    return globalThis.VexzhaScrapers;
  }

  function render() {
    const api = getApi();
    const platforms = api?.PLATFORM_CATALOG || [];

    container.innerHTML = `
      <div class="stack-lg">
        <section class="stack-sm">
          <div class="split-head">
            <div class="stack-xs">
              <h1 tabindex="-1">${escapeHtml(t('heroTitle'))}</h1>
              <p class="lead">${escapeHtml(t('heroSub'))}</p>
            </div>
            <button type="button" class="key key--sm" id="btn-view-sites">${platforms.length}+ platforms</button>
          </div>

          <article class="cut cut-pad stack-md">
            <div class="intake-controls">
              <div class="tray" role="group" aria-label="Input mode">
                <button type="button" class="tray-btn" id="mode-single" aria-pressed="${!batchMode}">Single URL</button>
                <button type="button" class="tray-btn" id="mode-batch" aria-pressed="${batchMode}">${escapeHtml(t('batchMode'))}</button>
              </div>
              <label class="switch">
                <input class="switch-input visually-hidden" type="checkbox" id="chk-audio-only" ${audioOnly ? 'checked' : ''}>
                <span class="switch-track"><span class="switch-thumb"></span></span>
                <span class="field-label">${escapeHtml(t('audioOnly'))}</span>
              </label>
            </div>

            <form class="intake-form" id="home-extract-form" novalidate>
              ${batchMode ? `
                <div class="field">
                  <label class="field-label" for="batch-urls">Paste multiple URLs (one per line)</label>
                  <textarea class="textarea mono" id="batch-urls" placeholder="https://youtube.com/post/...\nhttps://www.tiktok.com/@...\nhttps://www.instagram.com/p/..."></textarea>
                </div>
              ` : `
                <div class="intake-bar">
                  <input class="input mono" id="single-url" type="url" placeholder="https://youtube.com/post/... or any media URL" aria-label="Media URL" required>
                  <div class="cluster">
                    <button type="button" class="key" id="btn-paste">${iconSvg('paste', 16)}<span>${escapeHtml(t('paste'))}</span></button>
                    <button type="submit" class="key key--primary" id="btn-analyze">${iconSvg('search', 16)}<span>${escapeHtml(t('analyze'))}</span></button>
                  </div>
                </div>
              `}
              ${batchMode ? `
                <div class="cluster">
                  <button type="submit" class="key key--primary" id="btn-batch-run">Analyze &amp; queue all</button>
                  <button type="button" class="key" id="btn-retry-failed" ${batchFailures.length ? '' : 'disabled'}>Retry failed (${batchFailures.length})</button>
                </div>
              ` : ''}
            </form>

            <div class="chip-row" aria-label="Quick sample URLs">
              <button type="button" class="chip" data-quick="https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4">YouTube Community Post</button>
              <button type="button" class="chip" data-quick="https://www.tiktok.com/@creator/photo/7390000000000000001">TikTok Slideshow</button>
              <button type="button" class="chip" data-quick="https://www.pinterest.com/pin/123456789/">Pinterest HD</button>
              <button type="button" class="chip" data-quick="https://t.me/s/durov">Telegram Channel</button>
            </div>
          </article>
        </section>

        <section id="extract-result-slot"></section>
      </div>
    `;

    container.querySelector('#mode-single').addEventListener('click', () => { batchMode = false; render(); });
    container.querySelector('#mode-batch').addEventListener('click', () => { batchMode = true; render(); });
    container.querySelector('#chk-audio-only').addEventListener('change', (e) => { audioOnly = e.target.checked; });

    container.querySelector('#btn-view-sites').addEventListener('click', () => {
      openDialog(`Supported Platforms (${platforms.length} direct + generic)`, (body) => {
        const allowAdult = getSettings().showAdult && isAgeConfirmed();
        const visible = platforms.filter((p) => !p.adult || allowAdult);
        body.innerHTML = `
          <div class="stack-sm">
            <p class="muted">Plus generic HTML5/HLS/OpenGraph extractor, Cloak-Waguri WAF bypass, and Companion yt-dlp/gallery-dl (1,800+ sites).</p>
            <div class="row-list">
              ${visible.map((p) => `<div class="row-item"><strong>${escapeHtml(p.name)}</strong><span class="muted">${escapeHtml(p.features)}</span></div>`).join('')}
            </div>
          </div>
        `;
      });
    });

    container.querySelectorAll('[data-quick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (batchMode) {
          const ta = container.querySelector('#batch-urls');
          ta.value = (ta.value ? ta.value + '\n' : '') + btn.dataset.quick;
        } else {
          container.querySelector('#single-url').value = btn.dataset.quick;
        }
      });
    });

    const pasteBtn = container.querySelector('#btn-paste');
    if (pasteBtn) {
      pasteBtn.addEventListener('click', async () => {
        const clip = await readClipboardText();
        if (clip) {
          container.querySelector('#single-url').value = clip.trim();
          toast('Pasted link from clipboard.');
        } else {
          toast('Clipboard empty or permission denied.', 'error');
        }
      });
    }

    container.querySelector('#home-extract-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (batchMode) {
        await runBatch();
      } else {
        const url = container.querySelector('#single-url').value.trim();
        await runSingle(url);
      }
    });

    const retryBtn = container.querySelector('#btn-retry-failed');
    if (retryBtn) {
      retryBtn.addEventListener('click', async () => {
        const ta = container.querySelector('#batch-urls');
        ta.value = batchFailures.join('\n');
        await runBatch();
      });
    }

    if (lastResult) renderResult(lastResult);
  }

  async function runSingle(url) {
    const api = getApi();
    const slot = container.querySelector('#extract-result-slot');
    const settings = getSettings();
    const btn = container.querySelector('#btn-analyze');
    if (!url) return toast('Enter a valid URL.', 'error');

    btn?.setAttribute('aria-busy', 'true');
    slot.innerHTML = '<div class="cut cut-pad muted">Resolving media and formats...</div>';

    try {
      const res = await api.extract(url, {
        allowAdult: settings.showAdult && isAgeConfirmed(),
        waguriEnabled: settings.waguriEnabled,
        waguriUrl: settings.waguriUrl,
        companionUrl: settings.companionUrl,
        cookies: getCookiesForUrl(url)
      });
      lastResult = res;
      renderResult(res);
      await triggerHaptic('light');
    } catch (err) {
      slot.innerHTML = `<div class="cut cut-pad field-error">${escapeHtml(err.message)}</div>`;
    } finally {
      btn?.removeAttribute('aria-busy');
    }
  }

  async function runBatch() {
    const api = getApi();
    const settings = getSettings();
    const lines = container.querySelector('#batch-urls').value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return toast('Paste at least one URL.', 'error');

    const slot = container.querySelector('#extract-result-slot');
    slot.innerHTML = `<div class="cut cut-pad">Analyzing ${lines.length} links...</div>`;
    batchFailures = [];
    let queued = 0;

    for (const url of lines) {
      try {
        const res = await api.extract(url, {
          allowAdult: settings.showAdult && isAgeConfirmed(),
          waguriEnabled: settings.waguriEnabled,
          waguriUrl: settings.waguriUrl,
          companionUrl: settings.companionUrl,
          cookies: getCookiesForUrl(url)
        });
        if (res.ok && res.formats?.length) {
          const picked = audioOnly
            ? (res.formats.find((f) => f.hasAudio && !f.hasVideo) || res.formats[0])
            : res.formats[0];
          downloadManager.enqueue(res, picked);
          queued++;
        } else {
          batchFailures.push(url);
        }
      } catch {
        batchFailures.push(url);
      }
    }

    toast(`Queued ${queued} download(s). Failed: ${batchFailures.length}.`, batchFailures.length ? 'error' : 'success');
    render();
  }

  function renderResult(res) {
    const slot = container.querySelector('#extract-result-slot');
    if (!res) return;
    if (!res.ok) {
      slot.innerHTML = `
        <article class="cut cut-pad stack-sm">
          <strong class="field-error">Extraction blocked (${escapeHtml(res.platform)})</strong>
          <p class="muted">${escapeHtml(res.error)}</p>
        </article>
      `;
      return;
    }

    const images = (res.items || []).filter((i) => i.type === 'image');
    const formats = audioOnly
      ? res.formats.filter((f) => f.hasAudio && !f.hasVideo).concat(res.formats.filter((f) => f.hasVideo))
      : res.formats;

    slot.innerHTML = `
      <article class="cut cut-pad stack-md">
        <div class="row-item">
          <div class="stack-xs">
            <strong>${escapeHtml(res.platform)}</strong>
            <span class="muted">${escapeHtml(res.authorHandle || res.author || res.engine)}</span>
          </div>
          <span class="status-inline status-inline--accent">${escapeHtml(res.contentType)}</span>
        </div>

        <div class="result-grid ${res.thumbnail ? 'result-grid--media' : ''}">
          ${res.thumbnail ? `<div class="thumb-frame"><img src="${escapeHtml(res.thumbnail)}" alt="Media preview"></div>` : ''}
          <div class="stack-sm">
            <label class="field">
              <span class="field-label">Filename title</span>
              <input class="input" id="res-title-edit" value="${escapeHtml(res.title)}">
            </label>
            ${res.caption ? `<p class="prose muted">${escapeHtml(res.caption.slice(0, 320))}</p>` : ''}
            ${res.warnings?.length ? `<p class="field-hint">${escapeHtml(res.warnings.join(' '))}</p>` : ''}
          </div>
        </div>

        ${res.poll ? `
          <div class="poll-list">
            <strong>Poll (${escapeHtml(res.poll.totalVotes || 'votes')})</strong>
            ${res.poll.choices.map((c) => `
              <div class="poll-option">
                <div class="poll-option-head"><span>${escapeHtml(c.text)}</span><span class="num">${escapeHtml(c.votes)}</span></div>
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${images.length > 1 ? `
          <div class="stack-sm">
            <div class="row-item">
              <strong>Carousel (${images.length} images)</strong>
              <button type="button" class="key key--sm" id="btn-export-pdf">${iconSvg('pdf', 15)}<span>Export all to PDF</span></button>
            </div>
            <div class="carousel-grid">
              ${images.slice(0, 12).map((img) => `<div class="carousel-tile"><img src="${escapeHtml(img.thumbnail || img.url)}" alt="${escapeHtml(img.title || 'Carousel frame')}"></div>`).join('')}
            </div>
          </div>
        ` : ''}

        <div class="stack-xs">
          <strong>Available streams (${formats.length})</strong>
          <table class="format-table">
            <thead>
              <tr><th>Format</th><th>Quality</th><th>Size</th><th>Action</th></tr>
            </thead>
            <tbody>
              ${formats.map((f, idx) => `
                <tr>
                  <td>${escapeHtml(f.label)}</td>
                  <td class="mono">${escapeHtml(f.ext.toUpperCase())}</td>
                  <td class="num">${f.filesize ? formatBytes(f.filesize) : 'Stream'}</td>
                  <td><button type="button" class="key key--sm ${idx === 0 ? 'key--primary' : ''}" data-dl-idx="${idx}">${iconSvg('download', 14)}<span>Download</span></button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </article>
    `;

    slot.querySelectorAll('[data-dl-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = formats[Number(btn.dataset.dlIdx)];
        const customTitle = slot.querySelector('#res-title-edit').value.trim() || res.title;
        downloadManager.enqueue({ ...res, title: customTitle }, fmt);
        toast(`Queued: ${fmt.label}`, 'success');
      });
    });

    const pdfBtn = slot.querySelector('#btn-export-pdf');
    if (pdfBtn) {
      pdfBtn.addEventListener('click', async () => {
        try {
          const customTitle = slot.querySelector('#res-title-edit').value.trim() || res.title;
          const out = await downloadManager.exportCarouselPdf({ ...res, title: customTitle }, 'fit');
          toast(`Exported ${out.pages}-page PDF (${formatBytes(out.bytes)})`, 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  }

  render();
  return {
    extractUrl: (u) => {
      batchMode = false;
      render();
      const input = container.querySelector('#single-url');
      if (input) input.value = u;
      return runSingle(u);
    }
  };
}
