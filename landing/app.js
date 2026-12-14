const SAMPLES = {
  'yt-post': {
    url: 'https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4',
    engine: 'youtube_community',
    title: 'YouTube Community Post Extractor',
    detail: 'Parses ytInitialData backstagePostRenderer: caption text, multi-image carousel, poll choices, and PDF export.',
    cli: 'node cli/index.js "https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4" -p'
  },
  'tt-photo': {
    url: 'https://www.tiktok.com/@creator/photo/7390000000000000001',
    engine: 'tiktok_slideshow',
    title: 'TikTok Photo Carousel & Audio',
    detail: 'Extracts all watermark-free slide images alongside the original background audio track.',
    cli: 'node cli/index.js "https://www.tiktok.com/@creator/photo/7390000000000000001"'
  },
  'ig-carousel': {
    url: 'https://www.instagram.com/p/C_example/',
    engine: 'instagram_carousel',
    title: 'Instagram Multi-Media Post',
    detail: 'Collects every photo and video slide at original CDN resolution via native OkHttp.',
    cli: 'node cli/index.js "https://www.instagram.com/p/C_example/" -p'
  },
  'pin-board': {
    url: 'https://www.pinterest.com/pin/123456789/',
    engine: 'pinterest_hd',
    title: 'Pinterest HD Pin & Idea Slides',
    detail: 'Resolves pin.it shortlinks and extracts original i.pinimg.com media or MP4 streams.',
    cli: 'node cli/index.js "https://www.pinterest.com/pin/123456789/"'
  },
  'adult-gated': {
    url: 'https://www.pornhub.com/view_video.php?viewkey=ph_example',
    engine: 'adult_age_gated',
    title: '18+ Adult Vault Extractor',
    detail: 'Requires local Age Gate (vexzha_age_ok = 1) and keeps history isolated from standard feeds.',
    cli: 'node cli/index.js --adult "https://www.pornhub.com/view_video.php?viewkey=ph_example"'
  }
};

const TOOL_GROUPS = {
  offline: [
    ['Video Compressor', 'Hardware MediaCodec / Canvas bitrate & resolution presets'],
    ['Video to Audio Extractor', 'Pure Web Audio WAV decoder & Android MediaExtractor M4A'],
    ['Image Converter & Scaler', 'WebP, JPG, and PNG conversion with aspect-locked resizing'],
    ['Video FPS Converter', 'Resample clips to 15, 24, 30, or 60 FPS locally'],
    ['EXIF & GPS Scrubber', 'Inspect and strip location and camera metadata before sharing']
  ],
  pdf: [
    ['Images to PDF', 'Combine ordered photos into Fit, A4, or Letter PDF 1.4 offline'],
    ['PDF to Images', 'Render PDF pages into JPG/PNG via native PdfRenderer'],
    ['PDF Document Compressor', 'Optimize PDF streams under Low, Balanced, or Extreme presets']
  ],
  network: [
    ['Media Sniffer', 'Live page & stream interceptor with ad/tracker filtering'],
    ['HLS .m3u8 Merger', 'Parse playlists, fetch segments concurrently, export single file'],
    ['Link Resolver', 'Unwrap shortlinks and strip tracking parameters'],
    ['Username Checker', 'Check handle availability across 25+ platforms concurrently'],
    ['Anime Scene Search', 'Reverse search screenshots via trace.moe'],
    ['TikTok Profile Lookup', 'Inspect public follower counts, stats, and avatar'],
    ['Waguri & Companion Diagnostics', 'Live probe 127.0.0.1:8877 & 9090 with JSON export']
  ]
};

const urlInput = document.getElementById('sim-url-input');
const badgeEl = document.getElementById('sim-engine-badge');
const titleEl = document.getElementById('sim-title');
const detailEl = document.getElementById('sim-detail');
const cliEl = document.getElementById('cli-snippet');
const toolPanel = document.getElementById('tool-moment-panel');

function selectSample(key) {
  const s = SAMPLES[key] || SAMPLES['yt-post'];
  urlInput.value = s.url;
  badgeEl.textContent = s.engine;
  titleEl.textContent = s.title;
  detailEl.textContent = s.detail;
  cliEl.textContent = s.cli;
  document.querySelectorAll('[data-sample]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.sample === key));
  });
}

function renderToolGroup(cat) {
  const rows = TOOL_GROUPS[cat] || TOOL_GROUPS.offline;
  toolPanel.innerHTML = `<div class="row-list">${rows.map(([name, desc]) => `<div class="row-item"><strong>${name}</strong><span class="muted">${desc}</span></div>`).join('')}</div>`;
  document.querySelectorAll('[data-tool-cat]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.toolCat === cat));
  });
}

document.querySelectorAll('[data-sample]').forEach((b) => b.addEventListener('click', () => selectSample(b.dataset.sample)));
document.querySelectorAll('[data-tool-cat]').forEach((b) => b.addEventListener('click', () => renderToolGroup(b.dataset.toolCat)));

document.getElementById('btn-theme-toggle').addEventListener('click', (e) => {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  document.documentElement.setAttribute('data-theme', dark ? 'light' : 'dark');
  e.currentTarget.setAttribute('aria-pressed', String(!dark));
  e.currentTarget.textContent = dark ? 'Dark' : 'Light';
});

document.getElementById('btn-copy-cli').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(cliEl.textContent);
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  } catch {
    btn.textContent = 'Ready';
  }
});

/* Hallmark Cobalt 8x16 Generated ASCII Flow Field (<= 24fps, IO paused, reduced-motion static) */
const canvas = document.getElementById('cobalt-field');
const fieldToggle = document.getElementById('btn-field-toggle');
const ctx = canvas.getContext('2d');
const RAMP = ' .:-=+*#%@';
let running = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let visible = true;
let phase = 0;
let lastFrame = 0;

function drawField(ts = 0) {
  if (!ctx) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  const cs = getComputedStyle(document.documentElement);
  const c1 = cs.getPropertyValue('--color-glyph-1').trim() || '#cbd5e1';
  const c2 = cs.getPropertyValue('--color-glyph-2').trim() || '#94a3b8';
  const c3 = cs.getPropertyValue('--color-glyph-3').trim() || '#60a5fa';
  const c4 = cs.getPropertyValue('--color-glyph-4').trim() || '#2563eb';

  ctx.clearRect(0, 0, w, h);
  ctx.font = '12px monospace';
  const cols = Math.ceil(w / 10);
  const rows = Math.ceil(h / 18);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const n = Math.sin(c * 0.22 - phase + r * 0.14) * Math.cos(r * 0.28 + phase * 0.6);
      const v = (n + 1) * 0.5;
      if (v < 0.36) continue;
      const idx = Math.min(RAMP.length - 1, Math.floor(v * RAMP.length));
      ctx.fillStyle = v > 0.84 ? c4 : v > 0.7 ? c3 : v > 0.52 ? c2 : c1;
      ctx.fillText(RAMP[idx], c * 10, r * 18 + 12);
    }
  }
}

function tick(ts) {
  if (running && visible && ts - lastFrame >= 42) {
    lastFrame = ts;
    phase += 0.04;
    drawField(ts);
  }
  if (running) requestAnimationFrame(tick);
}

const io = new IntersectionObserver((entries) => {
  visible = entries[0]?.isIntersecting ?? true;
});
io.observe(canvas);

fieldToggle.addEventListener('click', () => {
  running = !running;
  fieldToggle.setAttribute('aria-pressed', String(running));
  fieldToggle.textContent = running ? 'Pause field' : 'Resume field';
  if (running) requestAnimationFrame(tick);
  else drawField(0);
});

drawField(0);
if (running) requestAnimationFrame(tick);
renderToolGroup('offline');
