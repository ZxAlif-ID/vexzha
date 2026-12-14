# Vexzha — Architecture & Design Specification (`v0.1.0-alpha.1`)

> **Sub-5 MB Universal Media Downloader, 15-Tool Offline Suite, Cross-Platform CLI, and Cloak-Waguri + Companion Bridge**

---

## 1. Intent, Prior Art Synthesis & Why Vexzha Exists

Vexzha unifies three proven threads into one clean-room, modular, sub-5 MB codebase:

1. **Benchmarking `coflyn/Mori` (`v4.8.0`, GPL-3.0):**
   - Mori proves that a **Capacitor 7 + Vanilla ES6/CSS3 + Native Android `OkHttp` bridge + R8 ABI splits** delivers a full multi-platform downloader, CLI, and 12 built-in utilities inside **`3.56 MB`** (`3,728,503 B` APK) / **`2.18 MB`** (unsigned IPA).
   - **Verified Gaps in Mori:** Only 18 platforms, no YouTube Community Post (`/post/Ugkx...`) extractor, no multi-image/poll extraction on community posts, no Bluesky/Telegram/imageboard/manga/18+ domain coverage, no anti-bot WAF solver (`Cloak-Waguri`), no EXIF/GPS privacy scrubber, no standalone HLS `.m3u8` merger, and no `yt-dlp`/`gallery-dl` companion escalation for 1,800+ long-tail sites.
2. **Synthesizing Vexzha Core & Verzha Vision Archives:**
   - Core goals: single-input universal extraction ("Download Anything"), batch queue, 1-tap audio-only, multi-image carousel & PDF export, 18+ adult domain support safely gated behind an Age Gate (`vexzha_age_ok === '1'`) + PIN/Biometric Vault, zero ads/trackers, zero runtime CDN dependencies, mobile-first ergonomics, and optional self-hosted Python Companion (`yt-dlp` + `gallery-dl` + SSE progress).
   - **Historical Lesson Learned:** Attempting to regex-split a 4,000-line monolithic HTML mockup into Jinja2 multi-page templates causes unmaintainable DOM reference errors. Vexzha uses a single modular ES module architecture shared across Android APK, Browser/PWA, and Node CLI.
3. **Integrating `ZxAlif-ID/lily-station` Engineering Standards:**
   - `Apache-2.0` licensing with `LICENSE`, `NOTICE.md`, `CITATION.cff`, SemVer `vX.Y.Z[-alpha.N]`, R8 ABI-split APK releases with `SHA256SUMS.txt` + `MD5SUMS.txt`, EXIF/GPS scrubbing, Android native `PdfRenderer`, and structured diagnostics export.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Hard APK Size Ceiling:** Every R8 split APK (`arm64-v8a`, `armeabi-v7a`, `universal`) must remain strictly **`< 5.0 MB` (`5,242,880 B`)**, enforced locally by `scripts/check-size-budget.mjs` and in GitHub Actions CI.
- **100% Mori Feature & Tool Parity + Vexzha Exclusives:** All 12 Mori offline/lookup tools plus 3 Vexzha exclusives (**15 total**), Android Quick Save `ShareActivity`, Background `DownloadForegroundService`, 11 languages + RTL (`ar`, `ckb`), PIN/Biometric Vault, and interactive Node CLI.
- **Universal "Download Anything" Extraction:**
  - **50+ named domain families** including YouTube Videos/Shorts/Playlists/**Community Posts (`/post/Ugkx...`)**, TikTok Videos/**Photo Carousels (`/photo/`)**, Instagram Reels/Carousels/Stories, Pinterest Pins/Idea Pins/Boards, Twitter/X, Threads, Reddit Galleries/DASH, Facebook, Spotify, Apple Music, SoundCloud, Bandcamp, Bilibili, Pixiv, Douyin, RedNote, Weibo, TeraBox, Telegram (`t.me/s/`), Bluesky (`bsky.app`), Vimeo, Dailymotion, Twitch, Rumble, Odysee, Streamable, Wallhaven, Danbooru, Gelbooru, Konachan, Yande.re, e621, Rule34, Imgur, DeviantArt, ArtStation, MangaDex, Kemono/Coomer, and **18+ Adult Domains** (PornHub, XVideos, XHamster, RedTube, SpankBang, XNXX, Eporner, ThisVid, nHentai).
  - **Generic Universal Extractor:** Any arbitrary URL (`mp4`/`webm`/`m3u8`/`mpd`, `<video>`/`<audio>`, OpenGraph, JSON-LD, high-res gallery images).
  - **Tier 3 Escalation:** Automatic **Cloak-Waguri** (`http://127.0.0.1:8877`, `/pipeline/run`, 120s Cloudflare floor) WAF bypass + optional **Vexzha Companion** (`http://127.0.0.1:9090`, `yt-dlp` + `gallery-dl`) for 1,800+ sites.

### Non-Goals
- Circumventing DRM-encrypted streaming (Widevine/FairPlay/PlayReady).
- Bundling Python, `ffmpeg`, Chromium, or `yt-dlp` binaries inside the Android APK (would violate `< 5 MB`).
- Hosting a central Vexzha proxy server or user accounts/telemetry.

### Anti-Goals
- Copying GPL code/CSS from `coflyn/Mori` or embedding heavy 200 MB icon packs (`fa-pro`).
- Card-inside-card visual clutter, raw hex colors outside token blocks, or `transition: all` jank.

---

## 3. Architecture Evaluation (3 Options Considered)

| Architecture | Projected `arm64-v8a` APK | Cross-Platform (Android + Web + CLI) | 15 Offline Tools | Decision |
|---|---|---|---|---|
| **A. Clean-Room Capacitor 7 + Vanilla ES6/CSS + Native OkHttp/MediaCodec/PdfRenderer** | **`3.2 – 4.1 MB`** | **Yes (100% shared scraper bundle + UI)** | **Yes (Web Audio, Canvas, pure-JS PDF + native hooks)** | **CHOSEN** |
| B. Pure Kotlin + Jetpack Compose + Media3 ExoPlayer (like `lily-station`) | `6.0 – 8.5 MB` | No (Android-only; separate CLI & Web rewrite needed) | Partial (requires duplicate JVM libs) | Rejected (`> 5 MB`) |
| C. Tauri Mobile / Embedded Python (`Chaquopy` / `yt-dlp`) | `28 – 65 MB` | Partial | Heavy RAM/APK footprint | Rejected (`>> 5 MB`) |

### Sub-5 MB Size Budget Proof
| Component | Uncompressed | Deflate/APK Payload |
|---|---|---|
| Capacitor 7 Core + AndroidX AppCompat/Splash + R8 shrunk | — | `~1.95 MB` |
| OkHttp 4.12 + Okio (R8 minified) | — | `~0.55 MB` |
| Native Java (`MainActivity`, `VexzhaNativePlugin`, `ShareActivity`, `DownloadForegroundService`) + Vector XML icons | `~45 KB` | `~0.03 MB` |
| `public/` Web App (HTML, Hallmark CSS, 15 tools, 11 locales, pure-JS `pdfWriter.js`, esbuild `scrapers/bundle.js`) | `< 450 KB` | `~0.14 MB` |
| **Total Projected `arm64-v8a` Release APK** | — | **`~2.67 – 3.90 MB` (Margin > 1.1 MB below 5.0 MB)** |

---

## 4. License Decision Matrix (`ZxAlif-ID` Hub Policy)

Vexzha defaults to **`Apache-2.0`** matching `end-user-app` in `_hub/docs/license-matrix.md` and `lily-station`:

| Option | Pros | Trade-offs | Fit |
|---|---|---|---|
| **`Apache-2.0` (Chosen)** | Explicit patent grant + retaliation shield, compatible with `NOTICE.md`, `CITATION.cff`, and `end-user-app` CI rules; permits clean ecosystem reuse without GPL viral constraints. | Does not legally prohibit third-party commercial forks (mitigated via trademark/brand separation + non-commercial personal-use disclaimer). | **Default** |
| `GPL-3.0-or-later` | Strong copyleft forcing all derivative forks to stay open source. | Restricts integration with Apache/MIT components; `GPL-2.0` incompatibility. | Alternative |
| `PolyForm-Noncommercial-1.0.0` | Strictly forbids any commercial use or resale by third parties. | Not OSI-approved open source; blocks standard OSI badge/tooling compatibility. | Optional override |

---

## 5. Design System Specification (`hallmark + principal-design`)

- **Pair:** `hallmark` (Cobalt `cobalt`, dealt `2/3`, seed `vexzha-universal-media-downloader-943e·fda8a4fc·2026-12-14·r0`, draw `4a3ef0`) + `principal-design` (Neo-Swiss Monochrome Craft).
- **Shape & Hero (Landing):** Workbench shape, Counter hero with interactive URL/Community-Post extraction preview, masthead nav, index-columns footer, 8x16 Cobalt ASCII flow canvas (`<= 24fps`, `IntersectionObserver` pause, explicit Pause/Resume toggle).
- **Structural Spine:** `4px/8px` mathematical rhythm, `1px` crisp `--color-rule` hairlines, `.cut` beveled panels (`border-radius: 16px 4px` + `@supports (corner-shape: bevel)`), `.key` / `.key--primary` tactile 3px-edge keycaps, `tabular-nums`, CSS logical properties (`margin-inline`, `padding-inline`) for full RTL (`ar`, `ckb`).
- **Typography:** `Familjen Grotesk` (`500`/`600`, sentence case, `-0.028em`), `IBM Plex Sans` (`400`/`500` + `Noto Sans` fallback), `JetBrains Mono` strictly for URLs, commands, bytes, and ASCII field.
- **Themes & Token-Only Swaps:** Default Light Paper (`oklch(98.6% 0.005 250)`) + Dark Graphite (`oklch(13.5% 0.018 262)`) + 7 `[data-palette]` accent-only swaps (`cobalt`, `crimson`, `forest`, `amber`, `rose`, `slate`, `mono`).

---

## 6. 15-Tool Built-In Suite Specification

1. **Video Compressor** (Offline — Canvas/MediaRecorder + Android `MediaCodec` bridge)
2. **Media Sniffer** (Network — live stream/HLS interceptor with ad/tracker filter)
3. **Video to Audio Extractor** (Offline — `AudioContext` WAV decoder + Android `MediaExtractor` fast path)
4. **Image Converter & Scaler** (Offline — WebP/JPG/PNG + quality + aspect-locked resize)
5. **PDF Document Compressor** (Offline — pure-JS `pdfWriter.js` + Android `PdfRenderer` stream optimizer)
6. **Username Checker** (Lookup — 25+ platforms concurrent availability probe)
7. **Anime Scene Search** (Lookup — `api.trace.moe` frame reverse search)
8. **TikTok Profile Lookup** (Lookup — public stats/avatar + Cloak-Waguri fallback)
9. **Images to PDF** (Offline — multi-image reorder + Fit/A4/Letter pure-JS PDF 1.4 export)
10. **PDF to Images** (Offline — page-range JPG/PNG renderer via Android `PdfRenderer` / browser bridge)
11. **Link Resolver** (URL — redirect unwrapper + `utm_*`/`si`/`igsh`/`fbclid` tracking scrubber)
12. **Video FPS Converter** (Offline — 15/24/30/60 FPS resampler)
13. **EXIF & GPS Privacy Scrubber** *(Vexzha Exclusive)* (Offline — inspects metadata markers and emits stripped clean image)
14. **HLS `.m3u8` Stream Merger** *(Vexzha Exclusive)* (Network — parses master/media playlists, downloads segments concurrently, merges to downloadable file)
15. **Cloak-Waguri & Companion Diagnostics** *(Vexzha Exclusive)* (System — live probes `127.0.0.1:8877`, `127.0.0.1:9090`, scraper SHA-256 checksum, platform endpoints, JSON export)
