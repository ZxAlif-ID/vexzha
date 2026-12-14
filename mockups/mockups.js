const root = document.documentElement;
const themeBtn = document.getElementById('btn-toggle-theme');
const rtlBtn = document.getElementById('btn-toggle-rtl');
const mockupFrame = document.getElementById('mockup-frame');
const screenBody = document.getElementById('mockup-screen-body');
const dialog = document.getElementById('demo-dialog');
const dialogTitle = document.getElementById('demo-dialog-title');
const dialogBody = document.getElementById('demo-dialog-body');
const toasts = document.getElementById('mockup-toasts');

const SCREENS = {
  home: `
    <div class="stack-md">
      <div class="stack-xs">
        <h3>Download Anything</h3>
        <p class="muted">Paste video, music, carousel, or community post links.</p>
      </div>
      <div class="intake-bar">
        <input class="input mono" type="url" value="https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4" aria-label="Media link">
        <button type="button" class="key key--primary">Analyze</button>
      </div>
      <div class="chip-row">
        <button type="button" class="chip" aria-pressed="true">Single</button>
        <button type="button" class="chip" aria-pressed="false">Batch</button>
        <button type="button" class="chip" aria-pressed="false">Audio Only</button>
        <button type="button" class="chip" aria-pressed="false">Waguri Auto</button>
      </div>
      <article class="cut cut-pad stack-sm">
        <strong>YouTube Community Post</strong>
        <p class="muted">4 carousel photos, 1 poll (2 choices), caption extracted.</p>
        <div class="cluster">
          <button type="button" class="key key--primary key--sm">Save 4 images</button>
          <button type="button" class="key key--sm">Export PDF</button>
        </div>
      </article>
    </div>
  `,
  tools: `
    <div class="stack-md">
      <h3>15 Offline &amp; Network Tools</h3>
      <div class="row-list">
        <div class="row-item"><span>Video Compressor</span><span class="status-inline status-inline--ok">Offline</span></div>
        <div class="row-item"><span>Media Sniffer (Ad-Block)</span><span class="status-inline status-inline--accent">HLS</span></div>
        <div class="row-item"><span>Audio Extractor (WAV/M4A)</span><span class="status-inline status-inline--ok">Offline</span></div>
        <div class="row-item"><span>Image Converter &amp; Scaler</span><span class="status-inline status-inline--ok">Offline</span></div>
        <div class="row-item"><span>PDF Compressor / Merge / Split</span><span class="status-inline status-inline--ok">Offline</span></div>
        <div class="row-item"><span>EXIF &amp; GPS Privacy Scrubber</span><span class="status-inline status-inline--accent">Exclusive</span></div>
        <div class="row-item"><span>HLS .m3u8 Segment Merger</span><span class="status-inline status-inline--accent">Exclusive</span></div>
        <div class="row-item"><span>Cloak-Waguri Diagnostics</span><span class="status-inline status-inline--warn">Sidecar</span></div>
      </div>
    </div>
  `,
  gallery: `
    <div class="stack-md">
      <div class="row-item">
        <h3>Local Vault Gallery</h3>
        <span class="status-inline status-inline--ok">18+ Hidden</span>
      </div>
      <div class="kpi-grid">
        <div class="kpi-cell"><div class="kpi-val">24</div><div class="muted">Videos</div></div>
        <div class="kpi-cell"><div class="kpi-val">68</div><div class="muted">Photos</div></div>
        <div class="kpi-cell"><div class="kpi-val">12</div><div class="muted">Audio</div></div>
        <div class="kpi-cell"><div class="kpi-val">5</div><div class="muted">PDFs</div></div>
      </div>
      <div class="empty-state">
        <strong>Saved files appear immediately in Android MediaStore</strong>
        <p>Swipe or tap any item to scrub playback, inspect metadata, or share EXIF-clean.</p>
      </div>
    </div>
  `,
  history: `
    <div class="stack-md">
      <h3>Download History</h3>
      <div class="row-list">
        <div class="row-item">
          <div class="stack-xs"><strong>Community Post Carousel</strong><span class="mono muted">youtube.com</span></div>
          <span class="status-inline status-inline--ok">Done</span>
        </div>
        <div class="row-item">
          <div class="stack-xs"><strong>TikTok Slideshow 6P</strong><span class="mono muted">tiktok.com</span></div>
          <span class="status-inline status-inline--ok">Done</span>
        </div>
        <div class="row-item">
          <div class="stack-xs"><strong>Protected Stream</strong><span class="mono muted">waguri bypass</span></div>
          <span class="status-inline status-inline--warn">Retry</span>
        </div>
      </div>
    </div>
  `,
  settings: `
    <div class="stack-md">
      <h3>Settings</h3>
      <div class="row-list">
        <div class="row-item"><span>Cloak-Waguri Sidecar</span><span class="mono muted">127.0.0.1:8877</span></div>
        <div class="row-item"><span>Companion Bridge</span><span class="mono muted">127.0.0.1:9090</span></div>
        <div class="row-item"><span>18+ Adult Mode Gate</span><span class="status-inline">Locked</span></div>
        <div class="row-item"><span>PIN / Biometric Scope</span><span class="status-inline status-inline--accent">Vault + History</span></div>
        <div class="row-item"><span>Language / RTL</span><span class="status-inline">11 locales</span></div>
      </div>
    </div>
  `,
  share: `
    <div class="stack-md">
      <div class="cut cut-pad stack-sm">
        <div class="row-item">
          <strong>Android Quick Save Overlay</strong>
          <span class="status-inline status-inline--accent">ShareActivity</span>
        </div>
        <p class="mono muted">Shared URL detected from YouTube</p>
        <p>Vexzha resolves the link directly over OkHttp without leaving your current app.</p>
        <div class="cluster">
          <button type="button" class="key key--primary key--sm">Best MP4</button>
          <button type="button" class="key key--sm">Audio M4A</button>
          <button type="button" class="key key--sm">PDF</button>
        </div>
      </div>
    </div>
  `
};

function showToast(msg, tone = 'success') {
  const el = document.createElement('div');
  el.className = `toast toast--${tone}`;
  el.textContent = msg;
  toasts.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function renderScreen(name) {
  screenBody.innerHTML = SCREENS[name] || SCREENS.home;
  document.querySelectorAll('[data-screen]').forEach((b) => {
    const active = b.dataset.screen === name;
    b.setAttribute('aria-selected', String(active));
    b.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('[data-screen-dock]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.screenDock === name));
  });
}

themeBtn.addEventListener('click', () => {
  const dark = root.getAttribute('data-theme') === 'dark';
  root.setAttribute('data-theme', dark ? 'light' : 'dark');
  themeBtn.setAttribute('aria-pressed', String(!dark));
  themeBtn.textContent = dark ? 'Dark mode' : 'Light mode';
});

rtlBtn.addEventListener('click', () => {
  const isRtl = root.getAttribute('dir') === 'rtl';
  root.setAttribute('dir', isRtl ? 'ltr' : 'rtl');
  rtlBtn.setAttribute('aria-pressed', String(!isRtl));
  rtlBtn.textContent = isRtl ? 'Switch to RTL' : 'Switch to LTR';
});

document.querySelectorAll('[data-pal]').forEach((btn) => {
  btn.addEventListener('click', () => {
    root.setAttribute('data-palette', btn.dataset.pal);
    document.querySelectorAll('[data-pal]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
  });
});

document.querySelectorAll('[data-vp]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const desktop = btn.dataset.vp === 'desktop';
    mockupFrame.classList.toggle('preview-stage--desktop', desktop);
    document.querySelectorAll('[data-vp]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
  });
});

document.querySelectorAll('[data-screen]').forEach((btn) => {
  btn.addEventListener('click', () => renderScreen(btn.dataset.screen));
});

document.querySelectorAll('[data-screen-dock]').forEach((btn) => {
  btn.addEventListener('click', () => renderScreen(btn.dataset.screenDock));
});

document.getElementById('btn-specimen-toast').addEventListener('click', () => {
  showToast('Carousel PDF built offline via pure-JS pdfWriter (4 pages)');
});

document.getElementById('btn-open-age-modal').addEventListener('click', () => {
  dialogTitle.textContent = '18+ Adult Content Gate';
  dialogBody.innerHTML = '<div class="stack-sm"><p>Adult platforms remain hidden from Gallery and History until confirmed on this device (<code>vexzha_age_ok = "1"</code>).</p><div class="cluster"><button type="button" class="key key--primary key--sm" id="dlg-ok">Confirm 18+</button></div></div>';
  dialog.showModal();
  dialog.querySelector('#dlg-ok').addEventListener('click', () => {
    showToast('Age gate unlocked locally');
    dialog.close();
  });
});

document.getElementById('btn-open-pin-modal').addEventListener('click', () => {
  dialogTitle.textContent = 'Vault PIN Keypad Specimen';
  dialogBody.innerHTML = '<div class="stack-sm"><div class="pin-dots"><span class="pin-slot pin-slot--filled"></span><span class="pin-slot pin-slot--filled"></span><span class="pin-slot"></span><span class="pin-slot"></span></div><div class="pin-pad"><button type="button" class="key">1</button><button type="button" class="key">2</button><button type="button" class="key">3</button><button type="button" class="key">4</button><button type="button" class="key">5</button><button type="button" class="key">6</button><button type="button" class="key">7</button><button type="button" class="key">8</button><button type="button" class="key">9</button><button type="button" class="key">Bio</button><button type="button" class="key">0</button><button type="button" class="key">Del</button></div></div>';
  dialog.showModal();
});

document.getElementById('btn-close-dialog').addEventListener('click', () => dialog.close());
renderScreen('home');
