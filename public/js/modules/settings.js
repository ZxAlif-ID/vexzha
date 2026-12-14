import { escapeHtml, formatFilename } from '../utils/filename.js';
import { getSettings, isAgeConfirmed, saveNetscapeCookies, saveSettings, setAgeConfirmed } from '../utils/storage.js';
import { clearPinCode, hasPinConfigured, setPinCode } from '../utils/pinLock.js';
import { getLocaleList, setLanguage } from '../i18n/index.js';

const PALETTES = ['cobalt', 'crimson', 'forest', 'amber', 'rose', 'slate', 'mono'];

export function initSettingsView(container, openDialog, toast, onThemeChange) {
  function render() {
    const s = getSettings();
    const ageOk = isAgeConfirmed();
    const pinSet = hasPinConfigured();
    const locales = getLocaleList();
    const previewName = formatFilename(s.filenameTemplate, { platformKey: 'youtube', title: 'Community Post', quality: '1080p', ext: 'mp4' }, 7);

    container.innerHTML = `
      <div class="stack-lg">
        <div class="split-head">
          <div class="stack-xs">
            <h1>Settings</h1>
            <p class="lead">Appearance tokens, filename templates, Cloak-Waguri sidecar, 18+ Vault, and languages.</p>
          </div>
        </div>

        <article class="cut cut-pad stack-md">
          <strong>Appearance &amp; Language</strong>
          <div class="cluster">
            <button type="button" class="key key--sm" id="set-theme-mode">${s.theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}</button>
            <label class="field" style="min-inline-size:180px">
              <span class="field-label">Language (LTR / RTL)</span>
              <select class="select" id="set-lang">
                ${locales.map((l) => `<option value="${l.code}" ${s.lang === l.code ? 'selected' : ''}>${escapeHtml(l.name)} (${l.dir.toUpperCase()})</option>`).join('')}
              </select>
            </label>
          </div>
          <div class="palette-grid">
            ${PALETTES.map((p) => `
              <button type="button" class="palette-btn" data-set-pal="${p}" aria-pressed="${s.palette === p}">
                <span>${p.charAt(0).toUpperCase() + p.slice(1)}</span>
                <span class="mono">${s.palette === p ? 'Active' : ''}</span>
              </button>
            `).join('')}
          </div>
        </article>

        <article class="cut cut-pad stack-md">
          <strong>Filename &amp; Storage</strong>
          <label class="field">
            <span class="field-label">Template ({platform}, {creator}, {title}, {quality}, {date}, {time}, {num})</span>
            <input class="input mono" id="set-tpl" value="${escapeHtml(s.filenameTemplate)}">
            <span class="field-hint mono" id="set-tpl-preview">Preview: ${escapeHtml(previewName)}</span>
          </label>
          <div class="cluster">
            <label class="field" style="flex:1">
              <span class="field-label">Download folder</span>
              <input class="input mono" id="set-dir" value="${escapeHtml(s.storageFolder)}">
            </label>
            <label class="field" style="width:140px">
              <span class="field-label">Parallel workers (1–20)</span>
              <input class="input num" id="set-workers" type="number" min="1" max="20" value="${s.maxWorkers}">
            </label>
          </div>
        </article>

        <article class="cut cut-pad stack-md">
          <strong>Cloak-Waguri &amp; Companion Bridge</strong>
          <label class="switch">
            <input class="switch-input visually-hidden" type="checkbox" id="set-waguri-en" ${s.waguriEnabled ? 'checked' : ''}>
            <span class="switch-track"><span class="switch-thumb"></span></span>
            <span class="field-label">Auto-escalate WAF / Cloudflare challenges to Cloak-Waguri</span>
          </label>
          <div class="cluster">
            <label class="field" style="flex:1">
              <span class="field-label">Cloak-Waguri URL</span>
              <input class="input mono" id="set-waguri-url" value="${escapeHtml(s.waguriUrl)}">
            </label>
            <label class="field" style="flex:1">
              <span class="field-label">Companion Server URL (yt-dlp / gallery-dl)</span>
              <input class="input mono" id="set-comp-url" value="${escapeHtml(s.companionUrl)}">
            </label>
          </div>
          <label class="field">
            <span class="field-label">Import cookies.txt (Netscape format, stored locally only)</span>
            <input class="input" id="set-cookies-file" type="file" accept=".txt">
          </label>
        </article>

        <article class="cut cut-pad stack-md">
          <strong>Privacy, 18+ Adult Gate &amp; PIN Vault</strong>
          <div class="row-item">
            <div class="stack-xs">
              <strong>Show 18+ Adult Platforms</strong>
              <span class="muted">Requires local Age Gate confirmation (vexzha_age_ok = "1").</span>
            </div>
            <button type="button" class="key key--sm" id="set-adult-toggle">${s.showAdult && ageOk ? 'Disable 18+' : 'Enable 18+'}</button>
          </div>
          <div class="row-item">
            <div class="stack-xs">
              <strong>App Lock PIN (${pinSet ? 'Configured' : 'Not set'})</strong>
              <span class="muted">Salted SHA-256 hash with lockout protection.</span>
            </div>
            <div class="cluster">
              <button type="button" class="key key--sm" id="set-pin-btn">${pinSet ? 'Change PIN' : 'Set PIN'}</button>
              ${pinSet ? '<button type="button" class="key key--sm" id="clr-pin-btn">Remove</button>' : ''}
            </div>
          </div>
        </article>

        <article class="cut cut-pad stack-xs">
          <strong>About Vexzha v0.1.0-alpha.1</strong>
          <p class="muted">Apache-2.0 clean-room build. Zero ads, zero tracking, zero external runtime CDNs.</p>
        </article>
      </div>
    `;

    container.querySelector('#set-theme-mode').addEventListener('click', () => {
      const next = getSettings().theme === 'dark' ? 'light' : 'dark';
      saveSettings({ theme: next });
      onThemeChange();
      render();
    });

    container.querySelector('#set-lang').addEventListener('change', (e) => {
      saveSettings({ lang: e.target.value });
      setLanguage(e.target.value);
      onThemeChange();
      render();
    });

    container.querySelectorAll('[data-set-pal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        saveSettings({ palette: btn.dataset.setPal });
        onThemeChange();
        render();
      });
    });

    container.querySelector('#set-tpl').addEventListener('input', (e) => {
      saveSettings({ filenameTemplate: e.target.value });
      container.querySelector('#set-tpl-preview').textContent = `Preview: ${formatFilename(e.target.value, { platformKey: 'youtube', title: 'Community Post', quality: '1080p', ext: 'mp4' }, 7)}`;
    });
    container.querySelector('#set-dir').addEventListener('change', (e) => saveSettings({ storageFolder: e.target.value }));
    container.querySelector('#set-workers').addEventListener('change', (e) => saveSettings({ maxWorkers: Math.max(1, Math.min(20, Number(e.target.value) || 4)) }));
    container.querySelector('#set-waguri-en').addEventListener('change', (e) => saveSettings({ waguriEnabled: e.target.checked }));
    container.querySelector('#set-waguri-url').addEventListener('change', (e) => saveSettings({ waguriUrl: e.target.value.trim() }));
    container.querySelector('#set-comp-url').addEventListener('change', (e) => saveSettings({ companionUrl: e.target.value.trim() }));

    container.querySelector('#set-cookies-file').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const count = saveNetscapeCookies(await f.text());
      toast(`Imported ${count} cookie entries locally.`, 'success');
    });

    container.querySelector('#set-adult-toggle').addEventListener('click', () => {
      const cur = getSettings().showAdult && isAgeConfirmed();
      if (cur) {
        saveSettings({ showAdult: false });
        setAgeConfirmed(false);
        toast('18+ platforms hidden.');
        render();
        return;
      }
      openDialog('Confirm 18+ Age Gate', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <p>Confirm you are at least 18 years old to unlock adult domain extractors on this device.</p>
            <button type="button" class="key key--primary" id="confirm-18-btn">I confirm I am 18+</button>
          </div>
        `;
        body.querySelector('#confirm-18-btn').addEventListener('click', () => {
          setAgeConfirmed(true);
          saveSettings({ showAdult: true });
          toast('18+ mode unlocked on this device.', 'success');
          body.closest('dialog').close();
          render();
        });
      });
    });

    container.querySelector('#set-pin-btn').addEventListener('click', () => {
      openDialog('Configure Vault PIN', (body) => {
        body.innerHTML = `
          <div class="stack-md">
            <input class="input mono" id="new-pin-inp" type="password" inputmode="numeric" maxlength="8" placeholder="Enter 4 to 8 digits">
            <button type="button" class="key key--primary" id="save-pin-btn">Save PIN hash</button>
          </div>
        `;
        body.querySelector('#save-pin-btn').addEventListener('click', async () => {
          try {
            await setPinCode(body.querySelector('#new-pin-inp').value.trim());
            saveSettings({ lockScope: 'all' });
            toast('PIN lock saved (SHA-256).', 'success');
            body.closest('dialog').close();
            render();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    });

    const clr = container.querySelector('#clr-pin-btn');
    if (clr) {
      clr.addEventListener('click', () => {
        clearPinCode();
        saveSettings({ lockScope: 'none' });
        toast('PIN lock removed.');
        render();
      });
    }
  }

  render();
}
