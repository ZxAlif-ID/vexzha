#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  PLATFORM_CATALOG,
  CloakWaguriClient,
  CompanionClient,
  extract,
  inspectMediaOrigin,
  resolveLink,
  sniffMediaType
} from '../src-scrapers/index.js';
import { formatBytes, formatFilename } from '../public/js/utils/filename.js';
import { buildPdfFromJpegs } from '../public/js/utils/pdfWriter.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');

function getPackageVersion() {
  try {
    const raw = readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8');
    return JSON.parse(raw).version || '0.3.0';
  } catch {
    return '0.3.0';
  }
}
const CLI_VERSION = getPackageVersion();

export function parseCliArgs(argv) {
  const opts = {
    command: 'auto',
    url: '',
    audioOnly: false,
    pdf: false,
    batchFile: '',
    waguri: false,
    waguriUrl: process.env.VEXZHA_WAGURI_URL || 'http://127.0.0.1:8877',
    companionUrl: process.env.VEXZHA_COMPANION_URL || '',
    adult: false,
    json: false,
    help: false,
    outDir: resolve(process.cwd(), 'downloads')
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '-a' || a === '--audio') {
      opts.audioOnly = true;
    } else if (a === '-p' || a === '--pdf') {
      opts.pdf = true;
    } else if (a === '--waguri') {
      opts.waguri = true;
    } else if (a === '--adult') {
      opts.adult = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--batch' && argv[i + 1]) {
      opts.batchFile = argv[++i];
    } else if (a === '--companion' && argv[i + 1]) {
      opts.companionUrl = argv[++i];
    } else if (a === '--waguri-url' && argv[i + 1]) {
      opts.waguriUrl = argv[++i];
    } else if ((a === '-o' || a === '--out') && argv[i + 1]) {
      opts.outDir = resolve(process.cwd(), argv[++i]);
    } else if (a === 'doctor' && !opts.url) {
      opts.command = 'doctor';
    } else if (a === 'lens' && !opts.url) {
      opts.command = 'lens';
    } else if (a === 'resolve' && !opts.url) {
      opts.command = 'resolve';
    } else if (!a.startsWith('-') && !opts.url) {
      opts.url = a;
    }
  }
  if (opts.command === 'auto' && !opts.url && !opts.batchFile && !opts.help) {
    opts.command = 'repl';
  }
  return opts;
}

function whichTool(bin) {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/)[0].trim();
  } catch {
    return '';
  }
}

function transcodeImageToJpegViaPython(bytes) {
  try {
    const py = spawnSync('python', [
      '-c',
      'import sys,io;from PIL import Image;im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB");o=io.BytesIO();im.save(o,"JPEG",quality=90);sys.stdout.buffer.write(o.getvalue())'
    ], { input: Buffer.from(bytes), maxBuffer: 32 * 1024 * 1024 });
    if (py.status === 0 && py.stdout?.length > 4) return new Uint8Array(py.stdout);
  } catch { /* ignore */ }
  return null;
}

export async function runDoctor(opts) {
  const bundlePath = resolve(ROOT_DIR, 'public/js/scrapers/bundle.js');
  const versionPath = resolve(ROOT_DIR, 'public/scrapers-version.json');
  let bundleInfo = { exists: false, bytes: 0, sha256: '' };
  if (existsSync(bundlePath)) {
    const buf = readFileSync(bundlePath);
    bundleInfo = {
      exists: true,
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex').slice(0, 12)
    };
  }
  const waguriHealth = await new CloakWaguriClient({ baseUrl: opts.waguriUrl }).health();
  const compHealth = await new CompanionClient({ baseUrl: opts.companionUrl || 'http://127.0.0.1:9090' }).health();

  return {
    node: process.version,
    platforms: PLATFORM_CATALOG.length,
    scraperBundle: bundleInfo,
    manifestVersion: existsSync(versionPath) ? JSON.parse(readFileSync(versionPath, 'utf8')).version : 'unknown',
    bins: {
      ffmpeg: whichTool('ffmpeg') || null,
      yt_dlp: whichTool('yt-dlp') || null,
      gallery_dl: whichTool('gallery-dl') || null,
      cloak_waguri: whichTool('cloak-waguri') || null
    },
    sidecars: {
      waguri: { url: opts.waguriUrl, ok: waguriHealth.ok },
      companion: { url: opts.companionUrl || 'http://127.0.0.1:9090', ok: compHealth.ok }
    }
  };
}

async function downloadFileBuffer(url, headers = {}) {
  const resp = await fetch(url, { headers });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  const sniff = sniffMediaType(bytes, resp.headers.get('content-type') || '');
  return { bytes, sniff };
}

export async function processUrl(url, opts) {
  let companionUrl = opts.companionUrl;
  if (!companionUrl) {
    const probe = await new CompanionClient({ baseUrl: 'http://127.0.0.1:9090' }).health();
    if (probe.ok) companionUrl = 'http://127.0.0.1:9090';
  }

  const res = await extract(url, {
    allowAdult: opts.adult,
    waguriEnabled: Boolean(opts.waguri),
    waguriUrl: opts.waguriUrl,
    companionUrl
  });

  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }

  if (!res.ok) {
    console.error(`[FAIL] ${res.platform}: ${res.error}`);
    return 1;
  }

  console.log(`[OK] ${res.platform} (${res.engine}) -> ${res.title}`);
  if (res.poll) {
    console.log(`  Poll: ${res.poll.choices.map((c) => `${c.text} (${c.votes || '?'})`).join(' | ')}`);
  }

  mkdirSync(opts.outDir, { recursive: true });

  if (opts.pdf) {
    const imgs = (res.items || []).filter((i) => i.type === 'image' && i.url);
    if (!imgs.length) {
      console.error('[FAIL] No images available to export as PDF.');
      return 1;
    }
    const frames = [];
    for (const img of imgs) {
      const r = await fetch(img.url, { headers: res.headers || {} });
      if (!r.ok) continue;
      let bytes = new Uint8Array(await r.arrayBuffer());
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
        const converted = transcodeImageToJpegViaPython(bytes);
        if (converted) bytes = converted;
      }
      if (bytes[0] === 0xff && bytes[1] === 0xd8) frames.push({ bytes });
    }
    if (!frames.length) {
      console.error('[FAIL] No convertible image frames fetched for PDF export.');
      return 1;
    }
    const pdfBytes = buildPdfFromJpegs(frames, { preset: 'fit' });
    const pdfName = formatFilename('{platform}_{title}_{quality}_{num}', { ...res, quality: `${frames.length}p`, ext: 'pdf' }, 1);
    const outPath = join(opts.outDir, pdfName);
    writeFileSync(outPath, pdfBytes);
    console.log(`  Saved PDF: ${outPath} (${formatBytes(pdfBytes.length)}, ${frames.length} pages)`);
    return 0;
  }

  if (!res.formats?.length) {
    console.log('  Metadata extracted; no direct media stream URL returned.');
    return 0;
  }

  // Multi-image carousel / gallery: download all items by default unless --audio
  const imageItems = (res.items || []).filter((i) => i.type === 'image' && i.url);
  if (!opts.audioOnly && imageItems.length > 1) {
    let saved = 0;
    for (let idx = 0; idx < imageItems.length; idx++) {
      const it = imageItems[idx];
      const { bytes, sniff } = await downloadFileBuffer(it.url, res.headers || {});
      const ext = sniff?.ext || it.ext || 'jpg';
      const name = formatFilename('{platform}_{title}_{quality}_{num}', { ...res, quality: 'orig', ext }, idx + 1);
      const outPath = join(opts.outDir, name);
      writeFileSync(outPath, bytes);
      saved++;
      console.log(`  [${saved}/${imageItems.length}] Saved: ${outPath} (${formatBytes(bytes.length)})`);
    }
    return 0;
  }

  const picked = opts.audioOnly
    ? (res.formats.find((f) => f.hasAudio && !f.hasVideo) || res.formats[0])
    : res.formats[0];
  const reqHeaders = picked.headers || res.headers || {};

  if (!opts.audioOnly && picked.needsMux && picked.audioUrl) {
    const ffmpegBin = whichTool('ffmpeg');
    const { bytes: vidBytes } = await downloadFileBuffer(picked.url, reqHeaders);
    const { bytes: audBytes } = await downloadFileBuffer(picked.audioUrl, reqHeaders);
    const ext = picked.ext || 'mp4';
    const name = formatFilename('{platform}_{title}_{quality}_{num}', { ...res, quality: picked.quality, ext }, 1);
    const outPath = join(opts.outDir, name);
    if (ffmpegBin) {
      const tmpV = `${outPath}.vid.tmp`;
      const tmpA = `${outPath}.aud.tmp`;
      writeFileSync(tmpV, vidBytes);
      writeFileSync(tmpA, audBytes);
      try {
        const muxRes = spawnSync(ffmpegBin, [
          '-y', '-i', tmpV, '-i', tmpA,
          '-c:v', 'copy', '-c:a', ext === 'mp4' ? 'aac' : 'copy',
          ...(ext === 'mp4' ? ['-movflags', '+faststart'] : []), outPath
        ], { stdio: 'pipe' });
        if (muxRes.status === 0 && existsSync(outPath)) {
          console.log(`  Muxed & Saved: ${outPath}`);
          return 0;
        }
      } finally {
        try { if (existsSync(tmpV)) unlinkSync(tmpV); } catch {}
        try { if (existsSync(tmpA)) unlinkSync(tmpA); } catch {}
      }
    }
    console.warn('  [WARN] ffmpeg unavailable or mux failed; saving video stream only.');
    writeFileSync(outPath, vidBytes);
    console.log(`  Saved: ${outPath} (${formatBytes(vidBytes.length)})`);
    return 0;
  }

  const { bytes, sniff } = await downloadFileBuffer(picked.url, reqHeaders);
  const ext = (picked.sniffType && sniff?.ext) ? sniff.ext : (picked.ext || sniff?.ext || 'mp4');
  const name = formatFilename('{platform}_{title}_{quality}_{num}', { ...res, quality: picked.quality, ext }, 1);
  const outPath = join(opts.outDir, name);
  writeFileSync(outPath, bytes);
  console.log(`  Saved: ${outPath} (${formatBytes(bytes.length)})`);
  return 0;
}

function printHelp() {
  console.log(`Vexzha CLI v${CLI_VERSION}

Usage:
  vexzha <URL> [options]
  vexzha --batch <urls.txt> [options]
  vexzha lens <file-or-url> [--json]
  vexzha resolve <short-url> [--json]
  vexzha doctor [--json]
  vexzha                      Start interactive REPL

Options:
  -a, --audio                 Prefer audio-only stream
  -p, --pdf                   Export carousel / community post images to PDF
  --batch <file>              Process newline-separated URLs
  --waguri                    Enable Cloak-Waguri WAF sidecar escalation
  --waguri-url <url>          Override Cloak-Waguri URL (default http://127.0.0.1:8877)
  --companion <url>           Use Companion yt-dlp/gallery-dl server (default auto :9090)
  --adult                     Allow 18+ age-gated domains
  -o, --out <dir>             Output directory (default ./downloads)
  --json                      Print JSON metadata without downloading
  -h, --help                  Show this help`);
}

async function runRepl(opts) {
  console.log('Vexzha Interactive CLI. Paste a URL or type /help, /sites, /doctor, /exit.');
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'vexzha> ' });
  rl.prompt();
  for await (const line of rl) {
    const cmd = line.trim();
    if (!cmd) {
      rl.prompt();
      continue;
    }
    if (cmd === '/exit' || cmd === '/quit') break;
    if (cmd === '/help') {
      printHelp();
    } else if (cmd === '/sites') {
      console.log(PLATFORM_CATALOG.map((p) => `${p.name} (${p.hosts[0]})`).join(', '));
    } else if (cmd === '/doctor') {
      console.log(JSON.stringify(await runDoctor(opts), null, 2));
    } else {
      await processUrl(cmd, opts);
    }
    rl.prompt();
  }
  rl.close();
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    printHelp();
    return 0;
  }
  if (opts.command === 'doctor') {
    const report = await runDoctor(opts);
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  if (opts.command === 'resolve') {
    const res = await resolveLink(opts.url);
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (opts.command === 'lens') {
    const isUrl = /^https?:\/\//i.test(opts.url);
    const bytes = !isUrl && existsSync(opts.url) ? new Uint8Array(readFileSync(opts.url)) : new Uint8Array(0);
    const res = await inspectMediaOrigin({
      bytes,
      filename: isUrl ? '' : opts.url,
      imageUrl: isUrl ? opts.url : ''
    });
    console.log(JSON.stringify(res, null, 2));
    return 0;
  }
  if (opts.batchFile) {
    const lines = readFileSync(resolve(process.cwd(), opts.batchFile), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    let failures = 0;
    for (const u of lines) {
      const code = await processUrl(u, opts);
      if (code !== 0) failures++;
    }
    console.log(`Batch finished: ${lines.length - failures}/${lines.length} succeeded.`);
    return failures > 0 ? 1 : 0;
  }
  if (opts.command === 'repl') {
    await runRepl(opts);
    return 0;
  }
  return processUrl(opts.url, opts);
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntry) {
  main().then((code) => process.exit(code));
}
