import { escapeHtml } from '../utils/filename.js';
import { getLocaleList, setLanguage } from '../i18n/index.js';
import { MINERAL_PALETTES, getSettings, isAgeConfirmed, saveNetscapeCookies, saveSettings, setAgeConfirmed } from '../utils/storage.js';
import { clearPinCode, hasPinConfigured, setPinCode } from '../utils/pinLock.js';
import { dumpDeviceDiagnostics, pickSaveFolder, saveBytesToDevice, setRecentsPrivacyHidden } from '../bridge/nativeBridge.js';
import { iconSvg } from '../utils/icons.js';

export function initSettingsView(container, openSheet, toast, hooks = {}) {
  function applyAppearance(s = getSettings()) {
    const root = document.documentElement;
    root.setAttribute('data-theme', s.theme || 'system');
    root.setAttribute('data-palette', s.palette || 'monolith');
    root.setAttribute('data-oled', String(Boolean(s.oled)));
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', s.theme === 'system' ? 'light dark' : (s.theme || 'system'));
    setLanguage(s.lang || 'en');
  }

  function openThemeStudio() {
    const orig = getSettings();
    let draft = { theme: orig.theme, oled: orig.oled, palette: orig.palette };

    openSheet('Theme Studio', (body) => {
      function renderStudio() {
        applyAppearance({ ...orig, ...draft });
        body.innerHTML = `
          <div class="stack-md">
            <div class="row-between">
              <button type="button" class="btn btn--sm" id="ts-discard">Discard</button>
              <span class="tiny">Live staged preview</span>
              <button type="button" class="btn btn--sm btn--primary" id="ts-apply">Apply</button>
            </div>

            <div class="theme-stage-preview">
              <div class="row-between">
                <strong style="font-size:0.9rem;">Vexzha Preview</strong>
                <span class="pill">${escapeHtml(draft.palette)}</span>
              </div>
              <span class="tiny">2 active transfers · 68%</span>
              <div class="queue-track"><div class="queue-fill" style="transform:scaleX(0.68);"></div></div>
            </div>

            <div class="stack-xs">
              <span class="group-label">Theme Mode</span>
              <div class="mode-pills">
                ${['system', 'light', 'dark'].map((m) => `
                  <button type="button" class="seg-btn" data-ts-theme="${m}" aria-selected="${draft.theme === m}">${m.charAt(0).toUpperCase() + m.slice(1)}</button>
                `).join('')}
              </div>
            </div>

            <div class="hairline-list">
              <div class="hairline-row">
                <div class="stack-xs">
                  <strong>Pure OLED Black</strong>
                  <span class="tiny">Pitch #000000 canvas in Dark mode</span>
                </div>
                <button type="button" class="switch-track" id="ts-oled" role="switch" aria-checked="${Boolean(draft.oled)}" aria-label="Toggle Pure OLED Black">
                  <span class="switch-knob"></span>
                </button>
              </div>
            </div>

            <div class="stack-xs">
              <span class="group-label">8 Mineral Skins</span>
              <div class="swatch-grid">
                ${MINERAL_PALETTES.map((p) => `
                  <button type="button" class="swatch-item" data-ts-pal="${p.id}" aria-pressed="${draft.palette === p.id}">
                    <span class="swatch-circle swatch-circle--${p.id}"></span>
                    <span>${escapeHtml(p.name)}</span>
                  </button>
                `).join('')}
              </div>
            </div>
          </div>
        `;

        body.querySelectorAll('[data-ts-theme]').forEach((b) => {
          b.addEventListener('click', () => { draft.theme = b.dataset.tsTheme; renderStudio(); });
        });
        body.querySelector('#ts-oled').addEventListener('click', () => { draft.oled = !draft.oled; renderStudio(); });
        body.querySelectorAll('[data-ts-pal]').forEach((b) => {
          b.addEventListener('click', () => { draft.palette = b.dataset.tsPal; renderStudio(); });
        });
        body.querySelector('#ts-discard').addEventListener('click', () => {
          applyAppearance(orig);
          hooks.closeSheet?.();
          toast('Discarded preview.');
        });
        body.querySelector('#ts-apply').addEventListener('click', () => {
          const next = saveSettings(draft);
          applyAppearance(next);
          hooks.closeSheet?.();
          render();
          toast(`Applied ${next.palette} (${next.theme}).`);
        });
      }
      renderStudio();
    });
  }

  function openDomainsCatalog() {
    const catalog = globalThis.VexzhaScrapers?.PLATFORM_CATALOG || [];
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
              <strong>${escapeHtml(p.name)}${p.adult ? ' (18+)' : ''}</strong>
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

  function render() {
    const s = getSettings();
    const locales = getLocaleList();
    const adultActive = s.showAdult && isAgeConfirmed();
    const catalogLen = globalThis.VexzhaScrapers?.PLATFORM_CATALOG?.length || 72;

    container.innerHTML = `
      <div class="stack-lg">
        <div class="stack-xs">
          <h1 class="section-heading">Settings</h1>
          <p class="section-sub">On-device behavior, skins, vault, and optional engines</p>
        </div>

        <div class="stack-sm">
          <h2 class="group-label">Appearance</h2>
          <div class="hairline-list">
            <button type="button" class="hairline-row" id="set-open-studio">
              <div class="stack-xs">
                <strong>Theme Studio</strong>
                <span class="tiny">${escapeHtml(s.palette)} · ${escapeHtml(s.theme)}${s.oled ? ' · Pure OLED' : ''}</span>
              </div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <div class="hairline-row">
              <label for="set-lang"><strong>Language</strong></label>
              <select class="field-select" id="set-lang" style="max-inline-size:170px;">
                ${locales.map((l) => `<option value="${escapeHtml(l.code)}" ${s.lang === l.code ? 'selected' : ''}>${escapeHtml(l.name)}</option>`).join('')}
              </select>
            </div>
          </div>
        </div>

        <div class="stack-sm">
          <h2 class="group-label">Downloads &amp; Storage</h2>
          <div class="hairline-list">
            <button type="button" class="hairline-row" id="set-pick-dir">
              <div class="stack-xs">
                <strong>Save Folder</strong>
                <span class="tiny mono">${escapeHtml(s.storageFolder)}</span>
              </div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <div class="hairline-row">
              <div class="stack-xs"><strong>Auto-Read Clipboard</strong><span class="tiny">Peek media links on launch/resume</span></div>
              <button type="button" class="switch-track" id="sw-clip" role="switch" aria-checked="${Boolean(s.autoClipboard)}" aria-label="Auto read clipboard"><span class="switch-knob"></span></button>
            </div>
            <div class="hairline-row">
              <div class="stack-xs"><strong>Save to Photos / Gallery</strong><span class="tiny">MediaStore Android &amp; iOS Camera Roll</span></div>
              <button type="button" class="switch-track" id="sw-photos" role="switch" aria-checked="${Boolean(s.saveToPhotos)}" aria-label="Save to Photos"><span class="switch-knob"></span></button>
            </div>
            <div class="hairline-row">
              <div class="stack-xs"><strong>Concurrent Transfers</strong><span class="tiny">Parallel mobile worker cap</span></div>
              <input class="field-input mono" id="set-workers" type="number" min="1" max="8" value="${s.maxWorkers}" style="max-inline-size:74px;">
            </div>
          </div>
        </div>

        <div class="stack-sm">
          <h2 class="group-label">Privacy &amp; Vault</h2>
          <div class="hairline-list">
            <div class="hairline-row">
              <div class="stack-xs"><strong>Blur in App Switcher</strong><span class="tiny">Hide thumbnails in Android Recents / iOS</span></div>
              <button type="button" class="switch-track" id="sw-recents" role="switch" aria-checked="${Boolean(s.recentsPrivacy)}" aria-label="Blur in app switcher"><span class="switch-knob"></span></button>
            </div>
            <div class="hairline-row">
              <div class="stack-xs"><strong>Vault PIN Lock</strong><span class="tiny">${hasPinConfigured() ? 'Configured (SHA-256)' : 'Off'}</span></div>
              <button type="button" class="btn btn--sm" id="set-pin-btn">${hasPinConfigured() ? 'Reset' : 'Set PIN'}</button>
            </div>
            <div class="hairline-row">
              <div class="stack-xs"><strong>18+ Adult Platforms</strong><span class="tiny">${adultActive ? 'Unlocked inside Vault' : 'Hidden'}</span></div>
              <button type="button" class="switch-track" id="sw-adult" role="switch" aria-checked="${adultActive}" aria-label="Toggle 18+ platforms"><span class="switch-knob"></span></button>
            </div>
          </div>
        </div>

        <div class="stack-sm">
          <h2 class="group-label">Engines &amp; Optional Helpers</h2>
          <div class="hairline-list">
            <button type="button" class="hairline-row" id="set-domains">
              <div class="stack-xs"><strong>Supported Domains</strong><span class="tiny">Direct API &amp; Sniffer matrix</span></div>
              <span class="pill mono">${catalogLen}+ Native</span>
            </button>
            <button type="button" class="hairline-row" id="set-cookies">
              <div class="stack-xs"><strong>Session Cookies</strong><span class="tiny">Import Netscape cookies.txt for gated sites</span></div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <button type="button" class="hairline-row" id="set-sidecar">
              <div class="stack-xs"><strong>Optional Sidecar (Waguri / Companion)</strong><span class="tiny">${s.companionUrl || s.waguriEnabled ? 'Configured' : 'Off (Standalone mode)'}</span></div>
              <span class="muted">${iconSvg('chevron', 16)}</span>
            </button>
            <button type="button" class="hairline-row" id="set-diag">
              <div class="stack-xs"><strong>Dump Diagnostic Log</strong><span class="tiny">Device info + crash ring-buffer</span></div>
              <span class="pill pill--ok">Apache-2.0</span>
            </button>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#set-open-studio').addEventListener('click', openThemeStudio);
    container.querySelector('#set-domains').addEventListener('click', openDomainsCatalog);

    container.querySelector('#set-lang').addEventListener('change', (e) => {
      const next = saveSettings({ lang: e.target.value });
      applyAppearance(next);
      hooks.onLocaleChanged?.();
      toast('Language updated.');
    });

    container.querySelector('#set-pick-dir').addEventListener('click', async () => {
      const saf = await pickSaveFolder();
      if (saf?.uri) {
        saveSettings({ storageFolder: saf.uri });
        render();
        toast('Updated folder via Android SAF.');
      } else {
        openSheet('Download Subfolder', (body) => {
          body.innerHTML = `<div class="stack-md"><input class="field-input mono" id="sf-in" value="${escapeHtml(s.storageFolder)}"><button type="button" class="btn btn--primary" id="sf-ok">Save Path</button></div>`;
          body.querySelector('#sf-ok').addEventListener('click', () => {
            saveSettings({ storageFolder: body.querySelector('#sf-in').value.trim() || 'Download/Vexzha' });
            hooks.closeSheet?.();
            render();
          });
        });
      }
    });

    container.querySelector('#sw-clip').addEventListener('click', () => { saveSettings({ autoClipboard: !s.autoClipboard }); render(); });
    container.querySelector('#sw-photos').addEventListener('click', () => { saveSettings({ saveToPhotos: !s.saveToPhotos }); render(); });
    container.querySelector('#set-workers').addEventListener('change', (e) => {
      saveSettings({ maxWorkers: Math.max(1, Math.min(8, Number(e.target.value) || 3)) });
    });

    container.querySelector('#sw-recents').addEventListener('click', async () => {
      const nextVal = !s.recentsPrivacy;
      saveSettings({ recentsPrivacy: nextVal });
      await setRecentsPrivacyHidden(nextVal);
      render();
    });

    container.querySelector('#set-pin-btn').addEventListener('click', () => {
      if (hasPinConfigured()) {
        clearPinCode();
        saveSettings({ lockScope: 'none' });
        toast('PIN cleared.');
        render();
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

    container.querySelector('#sw-adult').addEventListener('click', () => {
      if (adultActive) {
        setAgeConfirmed(false);
        saveSettings({ showAdult: false });
        render();
        return toast('18+ platforms disabled.');
      }
      openSheet('Confirm 18+ Vault Access', (body) => {
        body.innerHTML = `<div class="stack-md"><p class="section-sub">Only unlock if you are 18+ and legally permitted. Adult items stay isolated inside Locked Vault.</p><button type="button" class="btn btn--primary" id="age-ok">Confirm 18+</button></div>`;
        body.querySelector('#age-ok').addEventListener('click', () => {
          setAgeConfirmed(true);
          saveSettings({ showAdult: true });
          hooks.closeSheet?.();
          render();
        });
      });
    });

    container.querySelector('#set-cookies').addEventListener('click', () => {
      openSheet('Session Cookies (Netscape)', (body) => {
        body.innerHTML = `<div class="stack-md"><textarea class="field-area mono" id="ck-raw" placeholder="# Netscape HTTP Cookie File..."></textarea><button type="button" class="btn btn--primary" id="ck-save">Import Cookies</button></div>`;
        body.querySelector('#ck-save').addEventListener('click', () => {
          const n = saveNetscapeCookies(body.querySelector('#ck-raw').value);
          hooks.closeSheet?.();
          toast(`Imported ${n} cookie(s) cleanly.`);
        });
      });
    });

    container.querySelector('#set-sidecar').addEventListener('click', () => {
      openSheet('Optional PC Helpers', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <p class="tiny">Vexzha runs 100% standalone on-device. Optionally link a local Companion or Cloak-Waguri endpoint for heavy CF/ffmpeg power-ups.</p>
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
      const d = await dumpDeviceDiagnostics();
      if (d?.ok) return toast(`Saved log: ${d.path}`);
      const payload = JSON.stringify({
        version: '0.2.0-alpha.2',
        ua: navigator.userAgent,
        time: new Date().toISOString(),
        platforms: globalThis.VexzhaScrapers?.PLATFORM_CATALOG?.length || 72
      }, null, 2);
      await saveBytesToDevice(new TextEncoder().encode(payload), `vexzha-diag-${Date.now()}.txt`, 'text/plain');
      toast('Exported diagnostic log.');
    });
  }

  applyAppearance();
  render();
  return { refresh: render, applyAppearance, openDomainsCatalog };
}
