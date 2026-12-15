import { escapeHtml } from '../utils/filename.js';
import { getCookiesForUrl, getSettings, isAgeConfirmed } from '../utils/storage.js';
import { attachImageFallback, readClipboardText, triggerHaptic, writeClipboardText } from '../bridge/nativeBridge.js';
import { downloadManager } from './downloadManager.js';
import { iconSvg } from '../utils/icons.js';

export function initHomeView(container, openSheet, toast, hooks = {}) {
  let lastResult = null;
  let clipboardCandidate = '';
  let activeSlide = 0;

  const getApi = () => globalThis.VexzhaScrapers;
  const thumbInput = document.getElementById('vx-thumb-url');
  const thumbForm = document.getElementById('vx-thumb-intake');
  const thumbPaste = document.getElementById('vx-thumb-paste');

  async function peekClipboard() {
    const settings = getSettings();
    if (!settings.autoClipboard) return;
    const text = (await readClipboardText()).trim();
    if (text && /^https?:\/\//i.test(text) && text !== thumbInput?.value?.trim()) {
      clipboardCandidate = text;
      render();
    }
  }

  async function runExtract(rawUrl) {
    const input = String(rawUrl || thumbInput?.value || '').trim();
    if (!input) {
      thumbInput?.setAttribute('aria-invalid', 'true');
      return toast('Paste a media URL or share link first.', 'error');
    }
    thumbInput?.removeAttribute('aria-invalid');
    const api = getApi();
    if (!api) return toast('Extractor bundle not loaded.', 'error');

    triggerHaptic('light');
    render(true, input);
    const settings = getSettings();
    const allowAdult = settings.showAdult && isAgeConfirmed();

    try {
      const res = await api.extract(input, {
        allowAdult,
        waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
        waguriUrl: settings.waguriUrl || '',
        companionUrl: settings.companionUrl || '',
        cookies: getCookiesForUrl(input)
      });
      lastResult = res;
      activeSlide = 0;
      render(false);
      if (!res.ok) toast(res.error || 'Extraction failed.', 'error');
    } catch (err) {
      lastResult = { ok: false, error: err?.message || 'Unexpected extractor error', sourceUrl: input, platform: 'Web' };
      render(false);
      toast(lastResult.error, 'error');
    }
  }

  function openBatchSheet() {
    openSheet('Batch Multi-URL Queue', (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <div>
            <label class="field-label" for="batch-urls">One link or cloud share per line</label>
            <textarea class="field-area mono" id="batch-urls" placeholder="https://youtube.com/post/...\nhttps://bsky.app/profile/...\nhttps://www.tiktok.com/@..."></textarea>
          </div>
          <button type="button" class="btn btn--primary" id="batch-scan">Scan Links</button>
          <div id="batch-preview" class="stack-sm"></div>
        </div>
      `;
      body.querySelector('#batch-scan').addEventListener('click', async () => {
        const lines = body.querySelector('#batch-urls').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 20);
        if (!lines.length) return toast('Add at least one URL.', 'error');
        const listEl = body.querySelector('#batch-preview');
        listEl.innerHTML = '<div class="tiny">Scanning links...</div>';
        const settings = getSettings();
        const allowAdult = settings.showAdult && isAgeConfirmed();
        const results = [];
        for (const u of lines) {
          try {
            const r = await getApi().extract(u, {
              allowAdult,
              waguriEnabled: Boolean(settings.waguriEnabled && settings.waguriUrl),
              waguriUrl: settings.waguriUrl,
              companionUrl: settings.companionUrl,
              cookies: getCookiesForUrl(u)
            });
            results.push(r);
          } catch (err) {
            results.push({ ok: false, sourceUrl: u, platform: 'Web', error: err?.message || 'Extract failed', formats: [] });
          }
        }
        listEl.innerHTML = `
          <div class="hairline-list">
            ${results.map((r, i) => `
              <label class="hairline-row">
                <span class="cluster" style="min-inline-size:0;flex:1 1 auto;">
                  <input type="checkbox" class="batch-cb" data-idx="${i}" ${r.ok && r.formats?.length ? 'checked' : 'disabled'}>
                  <span class="stack-xs" style="min-inline-size:0;">
                    <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(r.title || r.sourceUrl)}</strong>
                    <span class="tiny">${escapeHtml(r.platform)} ${r.ok ? 'Ready' : escapeHtml(r.error || 'Failed')}</span>
                  </span>
                </span>
              </label>
            `).join('')}
          </div>
          <button type="button" class="btn btn--primary" id="batch-start">Queue Selected</button>
        `;
        listEl.querySelector('#batch-start').addEventListener('click', () => {
          let q = 0;
          listEl.querySelectorAll('.batch-cb:checked').forEach((cb) => {
            const r = results[Number(cb.dataset.idx)];
            if (r?.formats?.[0]) {
              downloadManager.enqueue(r, r.formats[0]);
              q++;
            }
          });
          if (q > 0) hooks.closeSheet?.();
          toast(`Queued ${q} downloads.`);
        });
      });
    });
  }

  function render(loading = false, pendingUrl = '') {
    if (loading) {
      container.innerHTML = `
        <div class="home-hero">
          <div class="pill">Extracting on-device</div>
          <h1 class="hero-display">Resolving media</h1>
          <p class="section-sub mono" style="max-inline-size:100%;word-break:break-all;">${escapeHtml(pendingUrl)}</p>
        </div>
      `;
      return;
    }

    if (!lastResult) {
      container.innerHTML = `
        <div class="stack-lg">
          ${clipboardCandidate ? `
            <div class="clipboard-peek">
              <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                <span class="tiny">Clipboard detected</span>
                <span class="mono" style="font-size:0.8rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(clipboardCandidate)}</span>
              </div>
              <button type="button" class="btn btn--sm btn--primary" id="btn-clip-go">Extract</button>
            </div>
          ` : ''}

          <div class="home-hero">
            <h1 class="hero-display">Drop any link.</h1>
            <p class="section-sub">${getApi()?.PLATFORM_CATALOG?.length || 72}+ platforms on-device, zero ads, instant tools.</p>
            <div class="cluster" style="justify-content:center;">
              <button type="button" class="btn btn--sm" id="home-sc-lens">${iconSvg('lens', 15)} Origin Lens</button>
              <button type="button" class="btn btn--sm" id="home-sc-sniffer">${iconSvg('sniffer', 15)} Live Sniffer</button>
              <button type="button" class="btn btn--sm" id="home-sc-batch">${iconSvg('layers', 15)} Batch Queue</button>
            </div>
          </div>
        </div>
      `;
      container.querySelector('#btn-clip-go')?.addEventListener('click', () => {
        if (thumbInput) thumbInput.value = clipboardCandidate;
        const target = clipboardCandidate;
        clipboardCandidate = '';
        runExtract(target);
      });
      container.querySelector('#home-sc-lens')?.addEventListener('click', () => hooks.onOpenTool?.('origin-lens'));
      container.querySelector('#home-sc-sniffer')?.addEventListener('click', () => hooks.onOpenTool?.('media-sniffer'));
      container.querySelector('#home-sc-batch')?.addEventListener('click', openBatchSheet);
      return;
    }

    if (!lastResult.ok) {
      container.innerHTML = `
        <div class="stage-card">
          <div class="stage-meta">
            <div class="row-between">
              <span class="pill pill--err">${escapeHtml(lastResult.platform || 'Extraction Blocked')}</span>
              <button type="button" class="btn btn--sm" id="stage-reset">Clear</button>
            </div>
            <h2 class="stage-title">${escapeHtml(lastResult.error || 'Could not extract directly')}</h2>
            <p class="tiny mono" style="word-break:break-all;">${escapeHtml(lastResult.sourceUrl || '')}</p>
            <div class="cluster">
              <button type="button" class="btn btn--primary" id="stage-open-sniffer">${iconSvg('sniffer', 16)} Open Live Sniffer</button>
              <button type="button" class="btn" id="stage-open-batch">Batch</button>
            </div>
          </div>
        </div>
      `;
      container.querySelector('#stage-reset').addEventListener('click', () => { lastResult = null; render(); });
      container.querySelector('#stage-open-sniffer').addEventListener('click', () => hooks.onOpenTool?.('media-sniffer', lastResult.sourceUrl));
      container.querySelector('#stage-open-batch').addEventListener('click', openBatchSheet);
      return;
    }

    const r = lastResult;
    const imgs = (r.items || []).filter((i) => i.type === 'image' && i.url);
    const activePreviewUrl = imgs[activeSlide]?.url || r.thumbnail || '';
    const hasVideoPreview = r.formats?.[0]?.hasVideo && r.formats?.[0]?.url && !imgs.length;

    container.innerHTML = `
      <div class="stack-md">
        <div class="stage-card">
          <div class="stage-preview">
            ${hasVideoPreview
              ? `<video controls playsinline preload="metadata" poster="${escapeHtml(r.thumbnail || '')}" src="${escapeHtml(r.formats[0].url)}"></video>`
              : activePreviewUrl
                ? `<img id="vx-stage-hero-img" src="${escapeHtml(activePreviewUrl)}" alt="${escapeHtml(r.title)}" referrerpolicy="no-referrer" decoding="async">`
                : `<div style="display:flex;align-items:center;justify-content:center;block-size:100%;" class="tiny">No visual preview</div>`
            }
            <div class="stage-badge-row">
              <span class="stage-badge">${escapeHtml(r.platform)}</span>
              ${imgs.length > 1 ? `<span class="stage-badge mono">${activeSlide + 1} / ${imgs.length}</span>` : ''}
            </div>
          </div>

          <div class="stage-meta">
            <div class="row-between" style="align-items:flex-start;">
              <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
                <h2 class="stage-title" id="stage-title-text">${escapeHtml(r.title)}</h2>
                <span class="tiny">${escapeHtml(r.authorHandle || r.author || r.engine)}</span>
              </div>
              <div class="cluster" style="flex-shrink:0;">
                <button type="button" class="btn btn--square" id="btn-rename-stage" aria-label="Rename title">${iconSvg('edit', 16)}</button>
                <button type="button" class="btn btn--square" id="btn-copy-caption" aria-label="Copy caption">${iconSvg('copy', 16)}</button>
                <button type="button" class="btn btn--square" id="btn-stage-lens" aria-label="Find original source">${iconSvg('lens', 16)}</button>
              </div>
            </div>

            ${imgs.length > 1 ? `
              <div class="carousel-strip">
                ${imgs.map((it, idx) => `
                  <button type="button" class="carousel-thumb" data-slide="${idx}" aria-pressed="${idx === activeSlide}" aria-label="Preview image ${idx + 1}">
                    <img data-carousel-img="${idx}" src="${escapeHtml(it.thumbnail || it.url)}" alt="${escapeHtml(it.title || '')}" referrerpolicy="no-referrer" decoding="async">
                  </button>
                `).join('')}
              </div>
            ` : ''}

            ${r.poll?.choices?.length ? `
              <div class="stack-xs">
                <span class="group-label">Poll (${escapeHtml(r.poll.totalVotes || 'votes')})</span>
                ${r.poll.choices.map((c) => `
                  <div class="poll-bar row-between">
                    <span>${escapeHtml(c.text)}</span>
                    <span class="mono tiny">${escapeHtml(c.votes || '')}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        </div>

        <div class="hairline-list">
          ${imgs.length > 1 ? `
            <div class="hairline-row">
              <div class="stack-xs">
                <strong>Original Images (${imgs.length})</strong>
                <span class="tiny">Save every item in full resolution</span>
              </div>
              <button type="button" class="btn btn--sm btn--primary" id="btn-save-all">Save All</button>
            </div>
            <div class="hairline-row">
              <div class="stack-xs">
                <strong>Multi-Page Document</strong>
                <span class="tiny">Combine PNG/JPG/WebP into one PDF</span>
              </div>
              <button type="button" class="btn btn--sm" id="btn-build-pdf">Build PDF</button>
            </div>
          ` : ''}

          ${(r.formats || []).slice(0, 8).map((f, idx) => `
            <div class="hairline-row">
              <div class="stack-xs" style="min-inline-size:0;">
                <strong>${escapeHtml(f.label)}</strong>
                <span class="tiny mono">${escapeHtml((f.ext || '').toUpperCase())}${f.quality ? ` · ${escapeHtml(f.quality)}` : ''}</span>
              </div>
              <button type="button" class="btn btn--sm ${idx === 0 && imgs.length <= 1 ? 'btn--primary' : ''}" data-dl="${idx}">Save</button>
            </div>
          `).join('')}

          <div class="hairline-row hairline-row--wrap">
            <span class="tiny">Want clean slate or multi-URL batch?</span>
            <div class="cluster">
              <button type="button" class="btn btn--sm" id="btn-stage-batch">Batch</button>
              <button type="button" class="btn btn--sm" id="btn-stage-clear">Clear</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const imgReferer = r.headers?.Referer || r.headers?.referer || r.sourceUrl || '';
    const heroImg = container.querySelector('#vx-stage-hero-img');
    if (heroImg && activePreviewUrl) attachImageFallback(heroImg, activePreviewUrl, imgReferer);
    container.querySelectorAll('[data-carousel-img]').forEach((imgEl) => {
      const idx = Number(imgEl.dataset.carouselImg);
      const it = imgs[idx];
      if (it) attachImageFallback(imgEl, it.thumbnail || it.url, imgReferer);
    });

    container.querySelectorAll('[data-slide]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSlide = Number(btn.dataset.slide);
        render();
      });
    });

    container.querySelector('#btn-rename-stage').addEventListener('click', () => {
      openSheet('Edit Filename Title', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <input class="field-input" id="edit-title-inp" type="text" value="${escapeHtml(r.title)}">
            <button type="button" class="btn btn--primary" id="edit-title-save">Apply Title</button>
          </div>
        `;
        body.querySelector('#edit-title-save').addEventListener('click', () => {
          const val = body.querySelector('#edit-title-inp').value.trim();
          if (val) {
            lastResult.title = val;
            hooks.closeSheet?.();
            toast('Title updated for filename & PDF export.');
            render();
          }
        });
      });
    });

    container.querySelector('#btn-copy-caption').addEventListener('click', async () => {
      const ok = await writeClipboardText(r.caption || r.title);
      toast(ok ? 'Caption copied.' : 'Clipboard copy unavailable.', ok ? 'ok' : 'error');
    });

    container.querySelector('#btn-stage-lens').addEventListener('click', () => {
      hooks.onOpenTool?.('origin-lens', activePreviewUrl || r.sourceUrl);
    });

    container.querySelector('#btn-save-all')?.addEventListener('click', () => {
      imgs.forEach((it, idx) => {
        downloadManager.enqueue({ ...r, title: `${r.title}_${idx + 1}` }, {
          label: `Image ${idx + 1}`,
          ext: it.ext || 'png',
          quality: 'Original',
          url: it.url,
          headers: r.headers || {},
          hasVideo: false,
          hasAudio: false
        });
      });
      toast(`Queued ${imgs.length} images.`);
    });

    container.querySelector('#btn-build-pdf')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        toast('Building multi-page PDF...');
        const out = await downloadManager.exportCarouselPdf(r, 'fit');
        toast(`Saved ${out.filename} (${out.pages} pages).`);
      } catch (err) {
        toast(err.message || 'PDF export failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    container.querySelectorAll('[data-dl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = r.formats[Number(btn.dataset.dl)];
        if (fmt) {
          downloadManager.enqueue(r, fmt);
          toast(`Queued ${fmt.label}`);
        }
      });
    });

    container.querySelector('#btn-stage-batch')?.addEventListener('click', openBatchSheet);
    container.querySelector('#btn-stage-clear')?.addEventListener('click', () => { lastResult = null; render(); });
  }

  thumbForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    runExtract();
  });

  thumbPaste?.addEventListener('click', async () => {
    const clip = (await readClipboardText()).trim();
    if (!clip) return toast('Clipboard is empty.', 'error');
    if (thumbInput) thumbInput.value = clip;
    runExtract(clip);
  });

  render();
  peekClipboard();

  return {
    extractUrl: runExtract,
    peekClipboard,
    openBatch: openBatchSheet
  };
}
