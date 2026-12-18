import { escapeHtml } from '../utils/filename.js';
import { getLocaleList, setLanguage, t } from '../i18n/index.js';
import {
  ACCENT_INTENSITIES,
  APP_VERSION,
  CORNER_STYLES,
  DEFAULT_SETTINGS,
  MINERAL_PALETTES,
  NAV_LABEL_MODES,
  getSettings,
  saveNetscapeCookies,
  saveSettings
} from '../utils/storage.js';
import { clearPinCode, hasPinConfigured, setPinCode, verifyPinCode } from '../utils/pinLock.js';
import {
  clearSavedCookies,
  dumpDeviceDiagnostics,
  getEngineStatus,
  listCookieDomains,
  openCookieLogin,
  pickSaveFolder,
  saveBytesToDevice,
  setRecentsPrivacyHidden,
  setSystemBarAppearance,
  updateExtractors
} from '../bridge/nativeBridge.js';
import { iconSvg } from '../utils/icons.js';

const PALETTE_RGB = {
  monolith: { light: [23, 22, 20], dark: [242, 239, 233] },
  'pure-ink': { light: [17, 17, 17], dark: [255, 255, 255] },
  matcha: { light: [47, 93, 67], dark: [143, 209, 169] },
  'lily-dusk': { light: [103, 80, 164], dark: [208, 188, 255] },
  clay: { light: [166, 77, 50], dark: [224, 146, 117] },
  cobalt: { light: [33, 78, 196], dark: [127, 168, 255] },
  sakura: { light: [176, 73, 104], dark: [242, 184, 198] },
  amber: { light: [166, 107, 20], dark: [240, 188, 94] }
};

export function resolveThemeMode(themePref = 'system') {
  if (themePref === 'dark' || themePref === 'light') return themePref;
  const sysDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  return sysDark ? 'dark' : 'light';
}

export function applyResolvedAppearance(s = getSettings()) {
  const root = document.documentElement;
  root.classList.add('theme-switching');

  const theme = s.theme || 'system';
  const resolved = resolveThemeMode(theme);
  const palette = s.palette || 'monolith';
  const oled = Boolean(s.oled);
  const corner = s.cornerStyle || 'rounded';
  const navScale = Math.max(0.78, Math.min(1.05, Number(s.navScale) || 1.0));
  const navLabels = s.navLabelMode || 'always';
  const reducedTr = Boolean(s.reducedTransparency);
  const intensity = Number(s.accentIntensity) || 1.0;

  root.setAttribute('data-theme', theme);
  root.setAttribute('data-resolved-theme', resolved);
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-oled', String(oled));
  root.setAttribute('data-corner-style', corner);
  root.setAttribute('data-nav-labels', navLabels);
  root.setAttribute('data-reduced-transparency', String(reducedTr));
  root.style.setProperty('--vx-nav-scale', String(navScale));
  root.style.setProperty('--vx-accent-intensity', String(intensity));

  // JS fallback for older WebViews (pre-Chrome 111 without color-mix)
  const rgbPair = PALETTE_RGB[palette] || PALETTE_RGB.monolith;
  const [r, g, b] = resolved === 'dark' ? rgbPair.dark : rgbPair.light;
  const isDark = resolved === 'dark';
  const softAlpha = Math.min(0.28, (isDark ? 0.14 : 0.10) * intensity).toFixed(3);
  const capFillAlpha = Math.min(0.36, (isDark ? 0.22 : 0.14) * intensity).toFixed(3);
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, ${softAlpha})`);
  root.style.setProperty('--nav-capsule-bg', `rgba(${r}, ${g}, ${b}, ${capFillAlpha})`);
  root.style.setProperty('--nav-capsule-rim-bot', `rgba(${r}, ${g}, ${b}, 0.22)`);

  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', resolved);

  const canvasHex = resolved === 'dark'
    ? (oled ? '#000000' : (palette === 'pure-ink' ? '#0E0E0E' : (palette === 'lily-dusk' ? '#141318' : '#141412')))
    : (palette === 'pure-ink' ? '#FFFFFF' : '#FAF8F3');

  setSystemBarAppearance({ isDark: resolved === 'dark', canvasHex });
  setLanguage(s.lang || 'en');

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  } else {
    root.classList.remove('theme-switching');
  }
}

export function initSettingsView(container, openSheet, toast, hooks = {}) {
  let engineState = null;
  let committed = getSettings();
  let draft = null;
  let studioOpen = false;
  let studioRenderFn = null;

  const themeBarEl = typeof document !== 'undefined' ? document.getElementById('vx-theme-change-bar') : null;
  const themeBarDiscard = typeof document !== 'undefined' ? document.getElementById('vx-tcb-discard') : null;
  const themeBarSave = typeof document !== 'undefined' ? document.getElementById('vx-tcb-save') : null;
  const appliedOverlay = typeof document !== 'undefined' ? document.getElementById('vx-theme-applied-overlay') : null;

  function applyAppearance(s = getSettings()) {
    applyResolvedAppearance(s);
  }

  function hasDraftChanges() {
    if (!draft) return false;
    const keys = ['theme', 'oled', 'palette', 'cornerStyle', 'accentIntensity', 'navScale', 'navLabelMode', 'reducedTransparency'];
    return keys.some((k) => draft[k] !== committed[k]);
  }

  function syncThemeChangeBar() {
    const dirty = hasDraftChanges();
    if (themeBarEl) themeBarEl.hidden = !dirty;
    hooks.onDraftChange?.(dirty);
  }

  function showAppliedConfirmation() {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!appliedOverlay || reduced) return;
    appliedOverlay.hidden = false;
    setTimeout(() => {
      appliedOverlay.hidden = true;
    }, 520);
  }

  function updateDraft(partial) {
    committed = getSettings();
    draft = { ...(draft || committed), ...partial };
    applyAppearance(draft);
    syncThemeChangeBar();
    hooks.onAppearanceUpdated?.(draft);
  }

  function commitDraft() {
    if (!draft) return;
    const next = saveSettings(draft);
    committed = next;
    draft = null;
    applyAppearance(next);
    syncThemeChangeBar();
    hooks.onAppearanceUpdated?.(next);
    showAppliedConfirmation();
    if (studioOpen) {
      studioOpen = false;
      studioRenderFn = null;
      hooks.closeSheet?.();
    }
    render();
    toast(`Saved ${next.palette} (${next.theme}).`);
  }

  function discardDraft({ silent = false } = {}) {
    if (!draft && !studioOpen) return false;
    const hadChanges = hasDraftChanges();
    draft = null;
    committed = getSettings();
    applyAppearance(committed);
    syncThemeChangeBar();
    hooks.onAppearanceUpdated?.(committed);
    if (studioOpen) {
      studioOpen = false;
      studioRenderFn = null;
    }
    if (hadChanges && !silent) {
      toast('Discarded theme draft.');
    }
    return hadChanges;
  }

  themeBarDiscard?.addEventListener('click', () => {
    discardDraft();
    if (hooks.isSheetOpen?.()) hooks.closeSheet?.();
  });
  themeBarSave?.addEventListener('click', commitDraft);

  function openThemeStudio() {
    committed = getSettings();
    draft = { ...committed };
    studioOpen = true;

    openSheet('Theme Studio', (body) => {
      function renderStudio() {
        const cur = draft || committed;
        const dirty = hasDraftChanges();
        applyAppearance(cur);
        syncThemeChangeBar();
        hooks.onAppearanceUpdated?.(cur);

        body.innerHTML = `
          <div class="stack-md">
            <div class="row-between">
              <button type="button" class="btn btn--sm" id="ts-reset">Reset</button>
              <span class="tiny">${dirty ? 'Live preview · unsaved' : 'Live Theme Studio'}</span>
              <div class="cluster">
                <button type="button" class="btn btn--sm" id="ts-discard">Discard</button>
                <button type="button" class="btn btn--sm btn--primary" id="ts-apply">Save</button>
              </div>
            </div>

            <div class="theme-stage-preview">
              <div class="row-between">
                <strong style="font-size:0.9rem;">Vexzha Canvas</strong>
                <span class="pill">${escapeHtml(cur.palette)} · ${escapeHtml(cur.cornerStyle)}</span>
              </div>
              <span class="tiny">Corner radius, accent intensity &amp; liquid glass nav scale live</span>
            </div>

            <div class="stack-xs">
              <span class="group-label">Theme Mode</span>
              <div class="mode-pills">
                ${['system', 'light', 'dark'].map((m) => `
                  <button type="button" class="seg-btn" data-ts-theme="${m}" aria-selected="${cur.theme === m}">${m.charAt(0).toUpperCase() + m.slice(1)}</button>
                `).join('')}
              </div>
            </div>

            <div class="hairline-list">
              <div class="hairline-row">
                <div class="stack-xs">
                  <strong>Pure OLED Black</strong>
                  <span class="tiny">Pitch #000000 canvas in Dark mode</span>
                </div>
                <button type="button" class="switch-track" id="ts-oled" role="switch" aria-checked="${Boolean(cur.oled)}" aria-label="Toggle Pure OLED Black">
                  <span class="switch-knob"></span>
                </button>
              </div>
              <div class="hairline-row">
                <div class="stack-xs">
                  <strong>Reduced Transparency</strong>
                  <span class="tiny">Solid surface fallback on low-end GPUs</span>
                </div>
                <button type="button" class="switch-track" id="ts-redtr" role="switch" aria-checked="${Boolean(cur.reducedTransparency)}" aria-label="Toggle Reduced Transparency">
                  <span class="switch-knob"></span>
                </button>
              </div>
            </div>

            <div class="stack-xs">
              <span class="group-label">8 Mineral Skins</span>
              <div class="swatch-grid">
                ${MINERAL_PALETTES.map((p) => `
                  <button type="button" class="swatch-item" data-ts-pal="${p.id}" aria-pressed="${cur.palette === p.id}">
                    <span class="swatch-circle swatch-circle--${p.id}"></span>
                    <span>${escapeHtml(p.name)}</span>
                  </button>
                `).join('')}
              </div>
            </div>

            <div class="stack-xs">
              <span class="group-label">Corner Style</span>
              <div class="mode-pills">
                ${CORNER_STYLES.map((c) => `
                  <button type="button" class="seg-btn" data-ts-corner="${c.id}" aria-selected="${cur.cornerStyle === c.id}">${escapeHtml(c.label)} (${c.radiusPx}px)</button>
                `).join('')}
              </div>
            </div>

            <div class="stack-xs">
              <span class="group-label">Accent Intensity</span>
              <div class="chip-grid chip-grid--4">
                ${ACCENT_INTENSITIES.map((a) => `
                  <button type="button" class="chip" data-ts-int="${a.value}" aria-pressed="${Number(cur.accentIntensity) === a.value}">${escapeHtml(a.label.split(' ')[0])}</button>
                `).join('')}
              </div>
            </div>

            <div class="stack-xs">
              <div class="row-between">
                <span class="group-label">Nav Bar Scale</span>
                <span class="mono tiny" id="ts-scale-val">${Number(cur.navScale).toFixed(2)}x</span>
              </div>
              <input type="range" id="ts-nav-scale" min="0.78" max="1.05" step="0.01" value="${Number(cur.navScale).toFixed(2)}" style="inline-size:100%;accent-color:var(--accent-primary);">
            </div>

            <div class="stack-xs">
              <span class="group-label">Nav Label Mode</span>
              <div class="mode-pills">
                ${NAV_LABEL_MODES.map((m) => `
                  <button type="button" class="seg-btn" data-ts-navlbl="${m.id}" aria-selected="${cur.navLabelMode === m.id}">${escapeHtml(m.label)}</button>
                `).join('')}
              </div>
            </div>
          </div>
        `;

        body.querySelectorAll('[data-ts-theme]').forEach((b) => {
          b.addEventListener('click', () => { updateDraft({ theme: b.dataset.tsTheme }); renderStudio(); });
        });
        body.querySelector('#ts-oled').addEventListener('click', () => { updateDraft({ oled: !cur.oled }); renderStudio(); });
        body.querySelector('#ts-redtr').addEventListener('click', () => { updateDraft({ reducedTransparency: !cur.reducedTransparency }); renderStudio(); });
        body.querySelectorAll('[data-ts-pal]').forEach((b) => {
          b.addEventListener('click', () => { updateDraft({ palette: b.dataset.tsPal }); renderStudio(); });
        });
        body.querySelectorAll('[data-ts-corner]').forEach((b) => {
          b.addEventListener('click', () => { updateDraft({ cornerStyle: b.dataset.tsCorner }); renderStudio(); });
        });
        body.querySelectorAll('[data-ts-int]').forEach((b) => {
          b.addEventListener('click', () => { updateDraft({ accentIntensity: Number(b.dataset.tsInt) }); renderStudio(); });
        });
        body.querySelector('#ts-nav-scale').addEventListener('input', (e) => {
          const val = Number(e.target.value) || 1.0;
          updateDraft({ navScale: val });
          const lbl = body.querySelector('#ts-scale-val');
          if (lbl) lbl.textContent = `${val.toFixed(2)}x`;
        });
        body.querySelectorAll('[data-ts-navlbl]').forEach((b) => {
          b.addEventListener('click', () => { updateDraft({ navLabelMode: b.dataset.tsNavlbl }); renderStudio(); });
        });
        body.querySelector('#ts-reset').addEventListener('click', () => {
          updateDraft({
            theme: DEFAULT_SETTINGS.theme,
            oled: DEFAULT_SETTINGS.oled,
            palette: DEFAULT_SETTINGS.palette,
            cornerStyle: DEFAULT_SETTINGS.cornerStyle,
            accentIntensity: DEFAULT_SETTINGS.accentIntensity,
            navScale: DEFAULT_SETTINGS.navScale,
            navLabelMode: DEFAULT_SETTINGS.navLabelMode,
            reducedTransparency: DEFAULT_SETTINGS.reducedTransparency
          });
          renderStudio();
        });
        body.querySelector('#ts-discard').addEventListener('click', () => {
          discardDraft();
          hooks.closeSheet?.();
        });
        body.querySelector('#ts-apply').addEventListener('click', commitDraft);
      }
      studioRenderFn = renderStudio;
      renderStudio();
    }, {
      onClose: () => {
        if (studioOpen && draft) {
          discardDraft();
        }
        studioOpen = false;
      }
    });
  }

  function openDomainsCatalog() {
    const catalog = (globalThis.VexzhaScrapers?.PLATFORM_CATALOG || []).filter((p) => !p.adult);
    openSheet(`Supported Platforms (${catalog.length}+)`, (body) => {
      body.innerHTML = `
        <div class="stack-md">
          <input class="field-input" id="cat-search" type="search" placeholder="Search domain or feature...">
          <div class="hairline-list" id="cat-list"></div>
        </div>
      `;
      const list = body.querySelector('#cat-list');
      const paint = (q = '') => {
        const lower = q.toLowerCase();
        const rows = catalog.filter((p) => !lower || `${p.name} ${p.hosts.join(' ')} ${p.features}`.toLowerCase().includes(lower));
        list.innerHTML = rows.map((p) => `
          <div class="hairline-row">
            <div class="stack-xs" style="min-inline-size:0;flex:1 1 auto;">
              <strong>${escapeHtml(p.name)}</strong>
              <span class="tiny">${escapeHtml(p.features)}</span>
            </div>
            <span class="pill mono">${escapeHtml(p.tier === 'direct' ? 'Direct' : 'Sniffer+')}</span>
          </div>
        `).join('');
      };
      paint();
      body.querySelector('#cat-search').addEventListener('input', (e) => paint(e.target.value));
    });
  }

  async function openCookiesManager() {
    openSheet(t('cookieProfiles') || 'Cookie Profiles', async (body) => {
      async function paintCookies() {
        const domains = await listCookieDomains();
        body.innerHTML = `
          <div class="stack-md">
            <div class="stack-xs">
              <label class="field-label" for="ck-login-dom">WebView Sign-In (Android / iOS)</label>
              <div class="input-with-btn">
                <input class="field-input mono" id="ck-login-dom" type="text" placeholder="instagram.com or x.com">
                <button type="button" class="btn btn--sm btn--primary" id="ck-login-go">Sign in</button>
              </div>
            </div>

            <div class="stack-xs">
              <span class="group-label">Saved Domains (${domains.length})</span>
              <div class="hairline-list">
                ${domains.length ? domains.map((d) => `
                  <div class="hairline-row">
                    <span class="mono tiny">${escapeHtml(d)}</span>
                    <button type="button" class="btn btn--sm" data-ck-clear="${escapeHtml(d)}">Clear</button>
                  </div>
                `).join('') : '<div class="hairline-row tiny">No saved cookie profiles yet.</div>'}
              </div>
            </div>

            <div class="stack-xs">
              <label class="field-label" for="ck-raw">Import Netscape cookies.txt</label>
              <textarea class="field-area mono" id="ck-raw" placeholder="# Netscape HTTP Cookie File..."></textarea>
              <button type="button" class="btn" id="ck-save">Import Cookies</button>
            </div>
          </div>
        `;
        body.querySelector('#ck-login-go')?.addEventListener('click', async () => {
          const dom = body.querySelector('#ck-login-dom').value.trim();
          if (!dom) return toast('Enter a domain first.', 'error');
          const res = await openCookieLogin(dom);
          if (res?.ok) {
            toast(`Saved cookies for ${res.domain || dom}.`);
            paintCookies();
          } else {
            toast('WebView login requires native Android/iOS APK, or paste cookies.txt below.', 'error');
          }
        });
        body.querySelectorAll('[data-ck-clear]').forEach((b) => {
          b.addEventListener('click', async () => {
            await clearSavedCookies(b.dataset.ckClear);
            toast(`Cleared cookies for ${b.dataset.ckClear}.`);
            paintCookies();
          });
        });
        body.querySelector('#ck-save')?.addEventListener('click', () => {
          const n = saveNetscapeCookies(body.querySelector('#ck-raw').value);
          toast(`Imported ${n} cookie(s) cleanly.`);
          paintCookies();
        });
      }
      await paintCookies();
    });
  }

  function formatEngineSummary(state) {
    if (!state) return 'Checking native runtime...';
    const e = state.engines || {};
    const activeList = [
      e.vexzhaJs !== false ? 'JS' : '',
      e.ytDlp ? 'yt-dlp' : '',
      e.galleryDl ? 'gallery-dl' : '',
      e.ffmpeg ? 'FFmpeg' : '',
      e.aria2c ? 'aria2c' : ''
    ].filter(Boolean);
    return (state.simulator ? 'Simulator · ' : '') + (activeList.length > 1 ? activeList.join(' · ') : 'JS Fast-Path Active');
  }

  let engineStatusPromise = null;
  async function refreshEngineStatus() {
    if (engineStatusPromise) return engineStatusPromise;
    engineStatusPromise = (async () => {
      try {
        engineState = await getEngineStatus();
      } catch {
        engineState = engineState || { ok: false, engines: { vexzhaJs: true } };
      } finally {
        engineStatusPromise = null;
      }
      const el = container.querySelector('#set-engine-summary');
      if (el) el.textContent = formatEngineSummary(engineState);
      return engineState;
    })();
    return engineStatusPromise;
  }

  function render() {
    const s = getSettings();
    const locales = getLocaleList();
    const catalogLen = (globalThis.VexzhaScrapers?.PLATFORM_CATALOG || []).filter((p) => !p.adult).length || 60;

    container.innerHTML = `
      <div class="stack-lg">
        <h1 class="section-heading">${escapeHtml(t('navSettings'))}</h1>

        <section class="exp-group">
          <div class="exp-group-head">${iconSvg('palette', 16)} <span>Appearance</span></div>
          <div class="exp-group-list">
            <button type="button" class="exp-row" id="set-open-studio">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('palette', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Theme Studio</strong>
                  <span class="exp-row-sub">${escapeHtml(s.palette)} · ${escapeHtml(s.theme)}${s.oled ? ' · OLED' : ''} · ${escapeHtml(s.cornerStyle)}</span>
                </div>
              </div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('language', 18)}</span>
                <div class="exp-row-text">
                  <label class="exp-row-title" for="set-lang">Language</label>
                </div>
              </div>
              <select class="field-select" id="set-lang" style="max-inline-size:150px;">
                ${locales.map((l) => `<option value="${escapeHtml(l.code)}" ${s.lang === l.code ? 'selected' : ''}>${escapeHtml(l.name)}</option>`).join('')}
              </select>
            </div>
          </div>
        </section>

        <section class="exp-group">
          <div class="exp-group-head">${iconSvg('download', 16)} <span>Downloads &amp; Network</span></div>
          <div class="exp-group-list">
            <button type="button" class="exp-row" id="set-pick-dir">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('folder', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Save Folder</strong>
                  <span class="exp-row-sub mono">${escapeHtml(s.storageSubdir || s.storageFolder)}${s.storageTreeUri ? ' (SAF linked)' : ''}</span>
                </div>
              </div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('globe', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Wi-Fi Only</strong>
                  <span class="exp-row-sub">Pause transfers when on cellular data</span>
                </div>
              </div>
              <button type="button" class="switch-track" id="sw-wifi" role="switch" aria-checked="${Boolean(s.wifiOnly)}" aria-label="Wi-Fi only downloads"><span class="switch-knob"></span></button>
            </div>
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('shield', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Confirm Cellular</strong>
                  <span class="tiny exp-row-sub">Prompt before downloading over mobile data</span>
                </div>
              </div>
              <button type="button" class="switch-track" id="sw-cell" role="switch" aria-checked="${Boolean(s.confirmCellular)}" aria-label="Confirm cellular downloads"><span class="switch-knob"></span></button>
            </div>
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('clipboard', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Auto-Read Clipboard</strong>
                  <span class="exp-row-sub">Detect links on resume</span>
                </div>
              </div>
              <button type="button" class="switch-track" id="sw-clip" role="switch" aria-checked="${Boolean(s.autoClipboard)}" aria-label="Auto read clipboard"><span class="switch-knob"></span></button>
            </div>
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('image', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Save to Gallery</strong>
                  <span class="exp-row-sub">MediaStore &amp; Photos sync</span>
                </div>
              </div>
              <button type="button" class="switch-track" id="sw-photos" role="switch" aria-checked="${Boolean(s.saveToPhotos)}" aria-label="Save to Photos"><span class="switch-knob"></span></button>
            </div>
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('bolt', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Parallel Workers</strong>
                  <span class="exp-row-sub">Max queue threads (1-8)</span>
                </div>
              </div>
              <div class="stepper" role="group" aria-label="Concurrent transfers stepper">
                <button type="button" class="stepper-btn" id="set-workers-dec" aria-label="Decrease workers">&minus;</button>
                <span class="stepper-val mono" id="set-workers-val">${s.maxWorkers}</span>
                <button type="button" class="stepper-btn" id="set-workers-inc" aria-label="Increase workers">+</button>
              </div>
            </div>
          </div>
        </section>

        <section class="exp-group">
          <div class="exp-group-head">${iconSvg('shield', 16)} <span>Privacy &amp; Vault</span></div>
          <div class="exp-group-list">
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('eyeOff', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Blur Switcher</strong>
                  <span class="exp-row-sub">Hide preview in Recents</span>
                </div>
              </div>
              <button type="button" class="switch-track" id="sw-recents" role="switch" aria-checked="${Boolean(s.recentsPrivacy)}" aria-label="Blur in app switcher"><span class="switch-knob"></span></button>
            </div>
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('lock', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Vault PIN</strong>
                  <span class="exp-row-sub">${hasPinConfigured() ? 'Protected (SHA-256)' : 'Off'}</span>
                </div>
              </div>
              <button type="button" class="btn btn--sm" id="set-pin-btn">${hasPinConfigured() ? 'Reset' : 'Set PIN'}</button>
            </div>
          </div>
        </section>

        <section class="exp-group">
          <div class="exp-group-head">${iconSvg('cpu', 16)} <span>${escapeHtml(t('engineStatus') || 'Engines & Profiles')}</span></div>
          <div class="exp-group-list">
            <div class="exp-row">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('cpu', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Engine Status</strong>
                  <span class="exp-row-sub mono" id="set-engine-summary">${escapeHtml(formatEngineSummary(engineState))}</span>
                </div>
              </div>
              <button type="button" class="btn btn--sm" id="set-update-ext">Update</button>
            </div>
            <button type="button" class="exp-row" id="set-domains">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('globe', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Supported Domains</strong>
                  <span class="exp-row-sub">Direct API &amp; Sniffer matrix</span>
                </div>
              </div>
              <span class="platform-count-pill mono">${catalogLen}+</span>
            </button>
            <button type="button" class="exp-row" id="set-cookies">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('cookie', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">${escapeHtml(t('cookieProfiles') || 'Cookie Profiles')}</strong>
                  <span class="exp-row-sub">WebView login &amp; cookies.txt</span>
                </div>
              </div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <button type="button" class="exp-row" id="set-sidecar">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('server', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">PC Sidecar</strong>
                  <span class="exp-row-sub">${s.companionUrl || s.waguriEnabled ? 'Connected' : 'Standalone mode'}</span>
                </div>
              </div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <button type="button" class="exp-row" id="set-diag">
              <div class="exp-row-lead">
                <span class="exp-icon-badge">${iconSvg('bug', 18)}</span>
                <div class="exp-row-text">
                  <strong class="exp-row-title">Diagnostic Log</strong>
                  <span class="exp-row-sub">Device info &amp; crash report</span>
                </div>
              </div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
          </div>
        </section>

        <div class="settings-footer-meta mono">Vexzha v${escapeHtml(APP_VERSION)}</div>
      </div>
    `;

    container.querySelector('#set-open-studio').addEventListener('click', openThemeStudio);
    container.querySelector('#set-domains').addEventListener('click', openDomainsCatalog);
    container.querySelector('#set-cookies').addEventListener('click', openCookiesManager);

    container.querySelector('#set-update-ext').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      try {
        const res = await updateExtractors();
        toast(res?.ok ? 'Extractors updated cleanly.' : 'Extractor updates apply inside native Android Overpower APK.', res?.ok ? 'info' : 'error');
        refreshEngineStatus();
      } catch (err) {
        toast(err?.message || 'Extractor update failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    container.querySelector('#set-lang').addEventListener('change', (e) => {
      const next = saveSettings({ lang: e.target.value });
      committed = next;
      applyAppearance(next);
      hooks.onLocaleChanged?.();
      toast('Language updated.');
    });

    container.querySelector('#set-pick-dir').addEventListener('click', async () => {
      let saf = null;
      try {
        saf = await pickSaveFolder();
      } catch {
        saf = null;
      }
      if (saf?.uri) {
        saveSettings({ storageTreeUri: saf.uri });
        render();
        toast('Linked Android SAF directory (subdir preserved).');
      } else {
        openSheet('Download Subfolder', (body) => {
          body.innerHTML = `
            <div class="stack-md">
              <div>
                <label class="field-label" for="sf-in">Relative Subfolder (Download/Vexzha, Music/Vexzha, Documents/Vexzha)</label>
                <input class="field-input mono" id="sf-in" value="${escapeHtml(s.storageSubdir || 'Download/Vexzha')}">
              </div>
              ${s.storageTreeUri ? `<div class="tiny mono">SAF Tree URI: ${escapeHtml(s.storageTreeUri)}</div><button type="button" class="btn btn--sm" id="sf-clear-saf">Unlink SAF Folder</button>` : ''}
              <button type="button" class="btn btn--primary" id="sf-ok">Save Path</button>
            </div>
          `;
          body.querySelector('#sf-clear-saf')?.addEventListener('click', () => {
            saveSettings({ storageTreeUri: '' });
            hooks.closeSheet?.();
            render();
            toast('Unlinked SAF folder.');
          });
          body.querySelector('#sf-ok').addEventListener('click', () => {
            const val = body.querySelector('#sf-in').value.trim() || 'Download/Vexzha';
            saveSettings({ storageSubdir: val, storageFolder: val });
            hooks.closeSheet?.();
            render();
          });
        });
      }
    });

    container.querySelector('#sw-wifi').addEventListener('click', () => { saveSettings({ wifiOnly: !s.wifiOnly }); render(); });
    container.querySelector('#sw-cell').addEventListener('click', () => { saveSettings({ confirmCellular: !s.confirmCellular }); render(); });
    container.querySelector('#sw-clip').addEventListener('click', () => { saveSettings({ autoClipboard: !s.autoClipboard }); render(); });
    container.querySelector('#sw-photos').addEventListener('click', () => { saveSettings({ saveToPhotos: !s.saveToPhotos }); render(); });

    const setWorkers = (val) => {
      const clamped = Math.max(1, Math.min(8, val));
      saveSettings({ maxWorkers: clamped });
      const valEl = container.querySelector('#set-workers-val');
      if (valEl) valEl.textContent = String(clamped);
    };
    container.querySelector('#set-workers-dec').addEventListener('click', () => setWorkers(getSettings().maxWorkers - 1));
    container.querySelector('#set-workers-inc').addEventListener('click', () => setWorkers(getSettings().maxWorkers + 1));

    container.querySelector('#sw-recents').addEventListener('click', async () => {
      const nextVal = !s.recentsPrivacy;
      saveSettings({ recentsPrivacy: nextVal });
      await setRecentsPrivacyHidden(nextVal);
      render();
    });

    container.querySelector('#set-pin-btn').addEventListener('click', () => {
      if (hasPinConfigured()) {
        openSheet('Verify Current PIN', (body) => {
          body.innerHTML = `
            <div class="stack-md">
              <p class="section-sub">Enter your current Vault PIN to clear or reset it.</p>
              <input class="field-input mono" id="p-cur" type="password" inputmode="numeric" maxlength="10" placeholder="Current PIN">
              <button type="button" class="btn btn--primary" id="p-cur-go">Verify &amp; Clear PIN</button>
            </div>
          `;
          body.querySelector('#p-cur-go').addEventListener('click', async () => {
            const res = await verifyPinCode(body.querySelector('#p-cur').value);
            if (res.ok) {
              clearPinCode();
              saveSettings({ lockScope: 'none' });
              hooks.closeSheet?.();
              toast('Vault PIN cleared.');
              render();
            } else {
              toast(res.locked ? 'Too many attempts. Locked briefly.' : 'Incorrect current PIN.', 'error');
            }
          });
        });
        return;
      }
      openSheet('Configure Vault PIN', (body) => {
        body.innerHTML = `<div class="stack-md"><input class="field-input mono" id="p-new" type="password" inputmode="numeric" minlength="4" maxlength="8" placeholder="4-8 digits"><button type="button" class="btn btn--primary" id="p-save">Save SHA-256 PIN</button></div>`;
        body.querySelector('#p-save').addEventListener('click', async () => {
          try {
            await setPinCode(body.querySelector('#p-new').value);
            saveSettings({ lockScope: 'vault' });
            hooks.closeSheet?.();
            render();
            toast('Vault PIN enabled.');
          } catch (err) { toast(err.message, 'error'); }
        });
      });
    });

    container.querySelector('#set-sidecar').addEventListener('click', () => {
      openSheet('Optional PC Helpers', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <p class="tiny">Vexzha runs standalone on-device. Optionally link a local Companion or Cloak-Waguri endpoint for desktop power-ups.</p>
            <div><label class="field-label" for="sc-comp">Companion URL</label><input class="field-input mono" id="sc-comp" value="${escapeHtml(s.companionUrl || '')}" placeholder="http://192.168.1.x:9090"></div>
            <div><label class="field-label" for="sc-pin">Companion Access PIN</label><input class="field-input mono" id="sc-pin" type="password" value="${escapeHtml(s.companionPin || '')}"></div>
            <div><label class="field-label" for="sc-wag">Cloak-Waguri URL</label><input class="field-input mono" id="sc-wag" value="${escapeHtml(s.waguriUrl || '')}" placeholder="http://127.0.0.1:8877"></div>
            <label class="cluster"><input type="checkbox" id="sc-wen" ${s.waguriEnabled ? 'checked' : ''}> <span>Auto-escalate 403 challenges to Cloak-Waguri</span></label>
            <button type="button" class="btn btn--primary" id="sc-save">Save Helpers</button>
          </div>
        `;
        body.querySelector('#sc-save').addEventListener('click', () => {
          saveSettings({
            companionUrl: body.querySelector('#sc-comp').value.trim(),
            companionPin: body.querySelector('#sc-pin').value.trim(),
            waguriUrl: body.querySelector('#sc-wag').value.trim() || 'http://127.0.0.1:8877',
            waguriEnabled: body.querySelector('#sc-wen').checked
          });
          hooks.closeSheet?.();
          render();
          toast('Helper endpoints updated.');
        });
      });
    });

    container.querySelector('#set-diag').addEventListener('click', async () => {
      try {
        const d = await dumpDeviceDiagnostics();
        if (d?.ok) return toast(`Saved log: ${d.path}`);
      } catch {}
      try {
        const payload = JSON.stringify({
          version: APP_VERSION,
          ua: navigator.userAgent,
          time: new Date().toISOString(),
          platforms: (globalThis.VexzhaScrapers?.PLATFORM_CATALOG || []).filter((p) => !p.adult).length || 60
        }, null, 2);
        await saveBytesToDevice(new TextEncoder().encode(payload), `vexzha-diag-${Date.now()}.txt`, 'text/plain');
        toast('Exported diagnostic log.');
      } catch (err) {
        toast(err?.message || 'Failed to export diagnostic log.', 'error');
      }
    });
  }

  applyAppearance();
  render();
  return {
    refresh: render,
    refreshEngineStatus,
    applyAppearance,
    openDomainsCatalog,
    openCookiesManager,
    openThemeStudio,
    hasDraftChanges,
    discardDraft,
    commitDraft
  };
}
