// Interactive Native Simulator for Browser Preview (strictly inactive inside Capacitor Android/iOS runtime)

const SIM_JOBS_KEY = 'vexzha_sim_jobs_v1';

function svgThumb(title, accent = '#6750A4', bg = '#1E1C24', sub = '4K') {
  const safeT = String(title || 'Media').replace(/[<>&"]/g, '').trim();
  const shortT = safeT.length > 20 ? `${safeT.slice(0, 19).trim()}…` : safeT;
  const safeS = String(sub || '').replace(/[<>&"]/g, '').trim().slice(0, 22);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg}"/><stop offset="100%" stop-color="${accent}"/></linearGradient></defs><rect width="480" height="480" fill="url(#g)"/><circle cx="370" cy="110" r="88" fill="#fff" fill-opacity="0.08"/><circle cx="110" cy="370" r="104" fill="#fff" fill-opacity="0.06"/><rect x="188" y="138" width="104" height="68" rx="20" fill="#fff" fill-opacity="0.14"/><polygon points="228,156 228,188 258,172" fill="#fff" fill-opacity="0.9"/><text x="240" y="256" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif" font-size="24" font-weight="700">${shortT}</text><text x="240" y="290" text-anchor="middle" fill="#fff" fill-opacity="0.78" font-family="monospace" font-size="16">${safeS}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const SIM_PRESETS = [
  {
    id: 'yt-4k',
    label: 'YouTube 4K Mux',
    badge: 'VP9+Opus',
    url: 'sim://youtube/4k-mux'
  },
  {
    id: 'tt-profile',
    label: 'TikTok Profil',
    badge: 'Batch Grid',
    url: 'sim://tiktok/@lilystation'
  },
  {
    id: 'ig-carousel',
    label: 'IG / Pixiv Set',
    badge: '4 Photos',
    url: 'sim://instagram/carousel-art'
  },
  {
    id: 'spotify-lossless',
    label: 'Music Lossless',
    badge: 'FLAC',
    url: 'sim://spotify/lossless-track'
  },
  {
    id: 'playlist-cascade',
    label: 'Playlist',
    badge: 'Configure',
    url: 'sim://youtube/playlist-mix'
  },
  {
    id: 'http-403',
    label: '403 Expired',
    badge: 'Redact Test',
    url: 'sim://error/http-403'
  }
];

const simState = {
  network: 'wifi', // wifi | cellular | offline
  duplicateOnDisk: false,
  notifBanner: null,
  activeTimers: new Map(),
  pendingRejectors: new Map(),
  jobs: new Map(),
  reResolveAttempts: 0
};

const listeners = {
  progress: new Set(),
  state: new Set(),
  network: new Set(),
  sim: new Set()
};

function loadPersistedSimJobs() {
  try {
    const raw = globalThis.localStorage?.getItem(SIM_JOBS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function savePersistedSimJobs() {
  try {
    const list = [...simState.jobs.values()].slice(0, 60);
    globalThis.localStorage?.setItem(SIM_JOBS_KEY, JSON.stringify(list));
  } catch {}
}

function emitProgress(ev) {
  for (const fn of listeners.progress) fn(ev);
}

function emitState(ev) {
  if (ev?.taskId) {
    const prev = simState.jobs.get(ev.taskId) || {};
    simState.jobs.set(ev.taskId, { ...prev, ...ev, updatedAt: Date.now() });
    savePersistedSimJobs();
  }
  for (const fn of listeners.state) fn(ev);
}

function emitSimChange() {
  const snap = getSimulatorState();
  for (const fn of listeners.sim) fn(snap);
}

export function onSimProgress(fn) {
  listeners.progress.add(fn);
  return () => listeners.progress.delete(fn);
}

export function onSimState(fn) {
  listeners.state.add(fn);
  return () => listeners.state.delete(fn);
}

export function onSimNetworkChange(fn) {
  listeners.network.add(fn);
  return () => listeners.network.delete(fn);
}

export function onSimChange(fn) {
  listeners.sim.add(fn);
  return () => listeners.sim.delete(fn);
}

export function getSimulatorState() {
  return {
    network: simState.network,
    duplicateOnDisk: simState.duplicateOnDisk,
    notifBanner: simState.notifBanner,
    activeCount: [...simState.jobs.values()].filter((j) => ['running', 'merging', 'verifying', 'publishing'].includes(j.state)).length,
    jobs: [...simState.jobs.values()]
  };
}

export function setSimulatedNetwork(mode) {
  const next = ['wifi', 'cellular', 'offline'].includes(mode) ? mode : 'wifi';
  simState.network = next;
  const status = {
    connected: next !== 'offline',
    connectionType: next === 'offline' ? 'none' : next
  };
  for (const fn of listeners.network) fn(status);
  emitSimChange();
  return status;
}

export function getSimulatedNetworkStatus() {
  return {
    connected: simState.network !== 'offline',
    connectionType: simState.network === 'offline' ? 'none' : simState.network
  };
}

export function setSimulatedDuplicateOnDisk(flag) {
  simState.duplicateOnDisk = Boolean(flag);
  emitSimChange();
  return simState.duplicateOnDisk;
}

export function isSimUrl(url) {
  return /^sim:\/\//i.test(String(url || '').trim());
}

export function resolveSimExtract(url) {
  const u = String(url || '').trim();
  if (u.startsWith('sim://youtube/4k-mux')) {
    return {
      ok: true,
      engine: 'sim-yt-dlp',
      platform: 'YouTube',
      platformKey: 'youtube',
      title: 'Kyoto Rain Walk 4K HDR',
      author: 'Studio Lens',
      authorHandle: '@studiolens',
      duration: 214,
      sourceUrl: u,
      thumbnail: svgThumb('Kyoto Rain Walk 4K HDR', '#214EC4', '#111419', '2160p VP9 + Opus'),
      planKind: 'split',
      formats: [
        {
          id: 'vp9-2160p+opus',
          formatId: '313+251',
          label: '4K VP9 + Opus (FFmpeg Mux)',
          ext: 'mp4',
          quality: '2160p',
          filesize: 48_200_000,
          url: 'sim://cdn/kyoto-4k-vp9.webm',
          audioUrl: 'sim://cdn/kyoto-opus.webm',
          needsMux: true,
          hasVideo: true,
          hasAudio: true,
          planKind: 'split'
        },
        {
          id: 'avc-1080p',
          formatId: '137+140',
          label: '1080p MP4 + M4A',
          ext: 'mp4',
          quality: '1080p',
          filesize: 21_400_000,
          url: 'sim://cdn/kyoto-1080p.mp4',
          audioUrl: 'sim://cdn/kyoto-aac.m4a',
          needsMux: true,
          hasVideo: true,
          hasAudio: true,
          planKind: 'split'
        },
        {
          id: 'm4a-256',
          formatId: '140',
          label: 'Audio Only (AAC 256k)',
          ext: 'm4a',
          quality: '256kbps',
          filesize: 6_800_000,
          url: 'sim://cdn/kyoto-aac.m4a',
          hasVideo: false,
          hasAudio: true,
          planKind: 'direct'
        }
      ]
    };
  }

  if (u.startsWith('sim://tiktok/@')) {
    const items = Array.from({ length: 8 }, (_, idx) => ({
      index: idx,
      type: 'video',
      mediaType: 'video',
      hasVideo: true,
      hasAudio: true,
      title: `Tokyo Night Clip #${idx + 1}`,
      ext: 'mp4',
      quality: '1080p',
      filesize: 6_200_000 + idx * 750_000,
      thumbnail: svgThumb(`TikTok #${idx + 1}`, idx % 2 ? '#B04968' : '#2F5D43', '#141412', `1080p · 0:2${idx}`),
      url: `sim://tiktok/video/${idx + 1}`,
      downloadUrl: `sim://cdn/tiktok-clip-${idx + 1}.mp4`
    }));
    return {
      ok: true,
      engine: 'sim-tiktok-profile',
      contentType: 'profile_feed',
      platform: 'TikTok',
      platformKey: 'tiktok',
      author: 'Lily Station',
      authorHandle: '@lilystation',
      title: 'Lily Station (@lilystation)',
      sourceUrl: u,
      thumbnail: svgThumb('@lilystation', '#6750A4', '#141318', 'TikTok Creator'),
      profile: {
        displayName: 'Lily Station',
        username: 'lilystation',
        verified: true,
        avatarUrl: svgThumb('LS', '#6750A4', '#1D1B23', 'Verified'),
        bio: 'Visual audio loops, urban night walks & lossless stems.\nSimulator batch grid test profile.'
      },
      stats: { followers: 142800, following: 88, likes: 3920000, videos: 24 },
      page: 1,
      hasMore: true,
      nextCursor: 'page_2',
      items,
      formats: [
        { id: 'avatar', label: 'HD Avatar', ext: 'png', quality: 'HD', url: 'sim://cdn/avatar.png', hasVideo: false, hasAudio: false }
      ]
    };
  }

  if (u.startsWith('sim://instagram/carousel-art')) {
    const slides = [
      { title: 'Mono Architecture 01', color: '#214EC4' },
      { title: 'Glass Atrium 02', color: '#6750A4' },
      { title: 'Paper & Ink 03', color: '#A64D32' },
      { title: 'Subway Rain 04', color: '#2F5D43' }
    ].map((s, idx) => ({
      type: 'image',
      title: s.title,
      ext: 'jpg',
      url: `sim://cdn/ig-slide-${idx + 1}.jpg`,
      thumbnail: svgThumb(s.title, s.color, '#171614', `Slide ${idx + 1} · 2048px`)
    }));
    return {
      ok: true,
      engine: 'sim-gallery',
      platform: 'Instagram',
      platformKey: 'instagram',
      title: 'Neo-Swiss Gallery Set',
      author: 'Minimal Archive',
      authorHandle: '@minimal.archive',
      caption: '4-frame editorial architecture study.',
      sourceUrl: u,
      thumbnail: slides[0].thumbnail,
      items: slides,
      formats: slides.map((s, idx) => ({
        id: `img-${idx + 1}`,
        formatId: `img-${idx + 1}`,
        label: `Photo ${idx + 1} (Original)`,
        ext: 'jpg',
        quality: '2048px',
        filesize: 2_450_000,
        url: s.url,
        hasVideo: false,
        hasAudio: false,
        planKind: 'direct'
      }))
    };
  }

  if (u.startsWith('sim://spotify/lossless-track')) {
    return {
      ok: true,
      engine: 'sim-music',
      platform: 'Spotify',
      platformKey: 'spotify',
      title: 'Midnight Echoes (Lossless Master)',
      author: 'Aoi Ensemble',
      authorHandle: '@aoi.ensemble',
      duration: 248,
      sourceUrl: u,
      thumbnail: svgThumb('Midnight Echoes', '#2F5D43', '#0D2618', '24-bit FLAC'),
      planKind: 'direct',
      formats: [
        {
          id: 'flac-lossless',
          formatId: 'flac',
          label: 'Lossless FLAC (Music/Vexzha)',
          ext: 'flac',
          mime: 'audio/flac',
          quality: '24-bit/96kHz',
          filesize: 34_800_000,
          url: 'sim://cdn/midnight-echoes.flac',
          hasVideo: false,
          hasAudio: true,
          planKind: 'direct'
        },
        {
          id: 'm4a-320',
          formatId: 'm4a',
          label: 'AAC 320kbps',
          ext: 'm4a',
          mime: 'audio/mp4',
          quality: '320kbps',
          filesize: 9_600_000,
          url: 'sim://cdn/midnight-echoes.m4a',
          hasVideo: false,
          hasAudio: true,
          planKind: 'direct'
        }
      ]
    };
  }

  if (u.startsWith('sim://youtube/playlist-mix')) {
    const entries = [
      { title: '01 · Ambient Drift', url: 'sim://cdn/pl-01.mp4', quality: '1080p', filesize: 14_000_000 },
      { title: '02 · Rainy Tramway', url: 'sim://cdn/pl-02.mp4', quality: '1080p', filesize: 16_500_000 },
      { title: '03 · Neon Overpass', url: 'sim://cdn/pl-03.mp4', quality: '1080p', filesize: 18_200_000 },
      { title: '04 · Dawn Harbor', url: 'sim://cdn/pl-04.mp4', quality: '1080p', filesize: 12_900_000 }
    ];
    return {
      ok: true,
      engine: 'sim-yt-dlp',
      isPlaylist: true,
      contentType: 'playlist',
      platform: 'YouTube Playlist',
      platformKey: 'youtube',
      title: 'City Nightscapes Mix (4 Videos)',
      author: 'Vexzha Curated',
      sourceUrl: u,
      thumbnail: svgThumb('City Nightscapes Mix', '#A64D32', '#141412', 'Playlist · 4 items'),
      planKind: 'engine',
      playlistEntries: entries,
      formats: [
        {
          id: 'pl-best',
          formatId: 'bestvideo+bestaudio',
          label: 'Playlist 1080p + Audio (aria2c)',
          ext: 'mp4',
          quality: '1080p',
          filesize: 61_600_000,
          url: 'sim://youtube/playlist-mix',
          engineOnly: true,
          hasVideo: true,
          hasAudio: true,
          planKind: 'engine'
        }
      ]
    };
  }

  if (u.startsWith('sim://error/http-403')) {
    simState.reResolveAttempts = 0;
    return {
      ok: true,
      engine: 'sim-extractor',
      platform: 'Protected CDN',
      platformKey: 'generic',
      title: 'Signed Stream Expiry Simulation',
      author: 'Edge Gateway',
      sourceUrl: `${u}?signature=SECRET_SIG_999&token=TOPSECRET_TOK`,
      thumbnail: svgThumb('HTTP 403 Signed URL', '#C23622', '#1D1414', 'Escalation Test'),
      headers: {
        Cookie: 'session_id=SUPER_SECRET_COOKIE_VAL; auth=ABC123',
        Authorization: 'Bearer SECRET_BEARER_TOKEN'
      },
      formats: [
        {
          id: 'signed-1080p',
          formatId: 'signed-1080',
          label: 'Signed 1080p MP4 (Expires)',
          ext: 'mp4',
          quality: '1080p',
          filesize: 12_000_000,
          url: 'sim://cdn/expired-403.mp4?signature=EXPIRED_SIG_VALUE&Expires=1700000000&Key-Pair-Id=APKASECRET',
          headers: {
            Cookie: 'cf_clearance=SECRET_CF_COOKIE',
            Authorization: 'Bearer SECRET_JWT_999'
          },
          hasVideo: true,
          hasAudio: true,
          planKind: 'direct'
        }
      ]
    };
  }

  return null;
}

export function fetchSimProfilePage(url, { page = 1 } = {}) {
  const base = resolveSimExtract(url);
  if (!base || base.contentType !== 'profile_feed') return null;
  const p = Math.max(1, Number(page) || 1);
  const offset = (p - 1) * 8;
  const items = Array.from({ length: 8 }, (_, idx) => ({
    index: offset + idx,
    type: 'video',
    mediaType: 'video',
    hasVideo: true,
    hasAudio: true,
    title: `Tokyo Night Clip #${offset + idx + 1}`,
    ext: 'mp4',
    quality: '1080p',
    filesize: 6_200_000 + idx * 650_000,
    thumbnail: svgThumb(`TikTok #${offset + idx + 1}`, idx % 2 ? '#B04968' : '#2F5D43', '#141412', `Page ${p} · 1080p`),
    url: `sim://tiktok/video/${offset + idx + 1}`,
    downloadUrl: `sim://cdn/tiktok-clip-${offset + idx + 1}.mp4`
  }));
  return {
    ...base,
    page: p,
    hasMore: p < 3,
    nextCursor: p < 3 ? `page_${p + 1}` : '',
    items
  };
}

export function simRunTransfer({ taskId, url, filename, subdir = 'Download/Vexzha', mime = 'video/mp4', needsMux = false, engine = 'sim-http', onProgress }) {
  return new Promise((resolve, reject) => {
    const is403 = String(url || '').includes('expired-403');
    const isAudio = mime.startsWith('audio/') || /\.(flac|m4a|mp3|opus|ogg)$/i.test(filename || '');
    const resolvedSubdir = isAudio ? 'Music/Vexzha' : (subdir || 'Download/Vexzha');
    const total = isAudio ? 9_600_000 : 18_400_000;
    let step = 0;

    if (simState.network === 'offline') {
      emitState({
        taskId,
        state: 'waiting_for_network',
        reason: 'network_lost',
        diag: 'Simulated network offline'
      });
      reject(Object.assign(new Error('Network offline'), { reason: 'network_lost' }));
      return;
    }

    const steps = needsMux
      ? ['fetching', 'downloading', 'downloading', 'downloading', 'merging', 'verifying', 'publishing']
      : ['fetching', 'downloading', 'downloading', 'downloading', 'verifying', 'publishing'];

    emitState({
      taskId,
      state: 'running',
      phase: 'fetching',
      filename,
      subdir: resolvedSubdir,
      engine
    });

    const tick = () => {
      if (!simState.activeTimers.has(taskId)) return;

      if (simState.network === 'offline') {
        simState.activeTimers.delete(taskId);
        simState.pendingRejectors.delete(taskId);
        emitState({ taskId, state: 'waiting_for_network', reason: 'network_lost', diag: 'Connection dropped mid-transfer' });
        reject(Object.assign(new Error('Network lost mid-transfer'), { reason: 'network_lost' }));
        return;
      }

      if (is403 && step >= 1) {
        simState.activeTimers.delete(taskId);
        simState.pendingRejectors.delete(taskId);
        const diag = `HTTP 403 Forbidden on ${url} | Cookie: session_id=SECRET_COOKIE_123 | Authorization: Bearer SECRET_TOKEN`;
        emitState({ taskId, state: 'error', reason: 'http_403', diag });
        reject(Object.assign(new Error('HTTP 403 Forbidden (signed link expired)'), { reason: 'http_403', diag }));
        return;
      }

      if (step >= steps.length) {
        simState.activeTimers.delete(taskId);
        simState.pendingRejectors.delete(taskId);
        const displayPath = `${resolvedSubdir}/${filename}`;
        const uri = `sim://saved/${encodeURIComponent(displayPath)}`;
        const donePayload = {
          ok: true,
          taskId,
          state: 'completed',
          filename,
          displayPath,
          uri,
          mime: isAudio ? (filename.endsWith('.flac') ? 'audio/flac' : 'audio/mp4') : mime,
          bytes: total
        };
        simState.notifBanner = { type: 'done', title: `Saved ${filename}`, subtitle: displayPath, at: Date.now() };
        emitState(donePayload);
        emitSimChange();
        resolve(donePayload);
        return;
      }

      const phase = steps[step];
      const dlSteps = steps.filter((s) => s === 'downloading').length;
      const dlIdx = steps.slice(0, step + 1).filter((s) => s === 'downloading').length;
      const pct = phase === 'fetching' ? 5
        : phase === 'downloading' ? Math.round((dlIdx / Math.max(1, dlSteps)) * 78)
          : phase === 'merging' ? 88
            : phase === 'verifying' ? 94 : 98;
      const bytes = Math.round((pct / 100) * total);
      const speed = phase === 'downloading' ? (simState.network === 'cellular' ? 1_450_000 : 4_820_000) : 0;
      const eta = speed ? Math.max(1, Math.round((total - bytes) / speed)) : 0;

      if (phase === 'merging' || phase === 'verifying' || phase === 'publishing') {
        emitState({ taskId, state: phase, phase, filename, engine });
      }

      const prog = {
        taskId,
        phase,
        bytes,
        loaded: bytes,
        total,
        percent: pct,
        speed,
        speedBps: speed,
        eta,
        engine
      };
      emitProgress(prog);
      if (typeof onProgress === 'function') onProgress(prog);

      step++;
      const timer = setTimeout(tick, 320);
      simState.activeTimers.set(taskId, timer);
    };

    const timer = setTimeout(tick, 180);
    simState.activeTimers.set(taskId, timer);
    simState.pendingRejectors.set(taskId, reject);
    emitSimChange();
  });
}

export function simCancelDownload(taskId, reason = 'user_cancel') {
  const t = simState.activeTimers.get(taskId);
  if (t) {
    clearTimeout(t);
    simState.activeTimers.delete(taskId);
  }
  const rej = simState.pendingRejectors.get(taskId);
  if (rej) {
    simState.pendingRejectors.delete(taskId);
    rej(Object.assign(new Error(`Canceled (${reason})`), { reason }));
  }
  emitState({
    taskId,
    state: 'canceled',
    reason,
    diag: `Canceled via ${reason}`
  });
  emitSimChange();
  return { ok: true, taskId, reason };
}

export function simTriggerNotifCancelAll() {
  const ids = [...simState.activeTimers.keys()];
  for (const id of ids) {
    simCancelDownload(id, 'notif_cancel');
  }
  simState.notifBanner = {
    type: 'canceled',
    title: `Notification Cancel (${ids.length} stopped)`,
    subtitle: 'reason: notif_cancel · auto-retry blocked',
    at: Date.now()
  };
  emitSimChange();
  return ids.length;
}

export function simListJobs() {
  const fromStore = loadPersistedSimJobs();
  for (const j of fromStore) {
    if (j?.taskId && !simState.jobs.has(j.taskId)) {
      simState.jobs.set(j.taskId, j);
    }
  }
  return [...simState.jobs.values()];
}

export function simSimulateAppKill(activeTasks = []) {
  // Freeze timers to simulate OS killing WebView while native FGS finished 1 job and another was interrupted
  for (const [id, timer] of simState.activeTimers.entries()) {
    clearTimeout(timer);
    simState.activeTimers.delete(id);
  }
  for (const [id, rej] of simState.pendingRejectors.entries()) {
    simState.pendingRejectors.delete(id);
    rej(Object.assign(new Error('Process killed during transfer'), { reason: 'interrupted' }));
  }
  const jobs = [...simState.jobs.values()];
  activeTasks.forEach((tk, idx) => {
    const existing = simState.jobs.get(tk.id) || { taskId: tk.id, filename: tk.filename, subdir: tk.subdir };
    if (idx === 0) {
      // First active job finished in background FGS before app relaunched
      const displayPath = `${tk.subdir || 'Download/Vexzha'}/${tk.filename}`;
      simState.jobs.set(tk.id, {
        ...existing,
        taskId: tk.id,
        state: 'completed',
        filename: tk.filename,
        displayPath,
        uri: `sim://saved/${encodeURIComponent(displayPath)}`,
        mime: tk.mime || 'video/mp4',
        bytes: tk.total || 18_400_000
      });
    } else {
      // Secondary job interrupted
      simState.jobs.set(tk.id, {
        ...existing,
        taskId: tk.id,
        state: 'canceled',
        reason: 'interrupted',
        diag: 'Process killed during transfer'
      });
    }
  });
  if (!activeTasks.length && jobs.length) {
    savePersistedSimJobs();
  } else {
    savePersistedSimJobs();
  }
  emitSimChange();
  return simListJobs();
}

export function simFileExists(opts = {}) {
  const uri = typeof opts === 'string' ? opts : (opts.uri || '');
  if (simState.duplicateOnDisk) return true;
  if (uri && [...simState.jobs.values()].some((j) => j.state === 'completed' && j.uri === uri)) {
    return true;
  }
  return false;
}

export function simGetEngineStatus() {
  return {
    ok: true,
    webMode: true,
    simulator: true,
    engines: {
      vexzhaJs: true,
      ytDlp: true,
      galleryDl: true,
      ffmpeg: true,
      aria2c: true,
      curlCffi: true
    }
  };
}

export async function simMediaToolAction(kind, opts = {}) {
  await new Promise((r) => setTimeout(r, 420));
  const outName = opts.filename
    ? opts.filename.replace(/\.[^.]+$/, '') + (kind === 'extractAudio' ? `.${opts.format || 'm4a'}` : kind === 'pdfMerge' ? '_merged.pdf' : kind === 'pdfSplit' ? '_split.pdf' : '_processed.mp4')
    : `sim_${kind}_${Date.now()}.${kind.startsWith('pdf') || kind === 'imagesToPdf' ? 'pdf' : kind === 'extractAudio' ? (opts.format || 'm4a') : 'mp4'}`;
  const mime = outName.endsWith('.pdf') ? 'application/pdf' : outName.endsWith('.m4a') ? 'audio/mp4' : outName.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4';
  const displayPath = `${mime.startsWith('audio/') ? 'Music/Vexzha' : mime === 'application/pdf' ? 'Documents/Vexzha' : 'Download/Vexzha'}/${outName}`;
  return {
    ok: true,
    simulated: true,
    filename: outName,
    displayPath,
    uri: `sim://saved/${encodeURIComponent(displayPath)}`,
    mime,
    bytes: 4_250_000
  };
}
