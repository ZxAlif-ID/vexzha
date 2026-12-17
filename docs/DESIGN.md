# Vexzha — Architecture & Design Specification (`v0.3.0`)

> **Design 2A+ Universal Media Downloader, 15-Tool Native-Accelerated Suite, In-App Cookie Profiles, Streaming Image Proxy, and Dual-Track Android Overpower + iOS Lite Builds**

---

## 1. Architecture & Prior Art Synthesis (Clean-Room Apache-2.0)

Vexzha `v0.3.0` combines clean-room mobile UI restraint, native byte-path hardening, and an embedded 3-tier extraction/media engine:

1. **Clean-Room UI Craft (Mori-Inspired Restraint, Zero GPL Code):**
   - Warm paper light (`#FAF8F3` canvas / `#FFFFFF` surface / `#EFECE4` subtle / `#171614` ink) and warm charcoal dark (`#141412` / `#1D1C19` / `#262521` / `#000000` Pure OLED), crisp `4px–8px` geometry, single `52–56px` 4-tab bottom bar, zero `.dot-grid` wallpaper, zero bloated JS PDF vendor libraries (`pdfjs`, `jspdf`, `pdf-lib`), and self-hosted subset WOFF2 `Plus Jakarta Sans` + `JetBrains Mono`.
   - Dynamic `[data-theme="system"]` -> `data-resolved-theme="light|dark"` resolution across all 8 mineral skins, synchronized with native Android `WindowInsetsControllerCompat` and iOS `preferredStatusBarStyle`.
2. **Clean-Room Download Ergonomics (Seal-Inspired UX, Zero GPL Code):**
   - In-app `VexzhaCookieActivity` / `VexzhaIOSCookieViewController` WebView login profiles persisting `CookieManager` / `WKHTTPCookieStore` cookies per domain.
   - Action-first Format Sheet (`Best Video`, `Audio Only`, resolution picker), upgraded `ShareActivity` quick save presets, range/page multi-select, paginated 2-column Creator Profile Feeds (`8 items/page`), and filterable Transfer Queue (`All`, `Active`, `Canceled`, `Done`) with real native cancellation.
3. **Design 2A+ Dual-Track Packaging (`arm64-v8a + armeabi-v7a` Android Universal + Separate iOS Lite `.ipa`):**
   - **Android Overpower Universal APK (`<= 150 MB` CI guard):**
     - `abiFilters 'arm64-v8a', 'armeabi-v7a'` (strictly excludes `x86`/`x86_64`).
     - `jniLibs { useLegacyPackaging = true }` + `android:extractNativeLibs="true"` for `targetSdk 35` SELinux compliance.
     - Embeds `io.github.junkfood02.youtubedl-android:library:0.17.3`, `ffmpeg:0.17.3`, and `aria2c:0.17.3` from Maven Central alongside `VexzhaEnginePlugin`, `VexzhaMediaPlugin`, and `VexzhaNativePlugin`.
   - **iOS Lite Unsigned `.ipa` (`<= 15 MB` CI guard):**
     - Shares the modular ES6/CSS3 UI, Tier 1 JS extractors, Tier 2 `vximg://` `WKURLSchemeHandler` proxy + WKWebView Cookie Profiles + Auto-Grabber Sniffer, and optional `Vexzha Hub` sidecar pairing without Apple-prohibited subprocess binaries.

---

## 2. 3-Tier Omni-Extraction & Native Media Pipeline

| Tier | Mechanism | Platform Coverage |
|---|---|---|
| **Tier 1 — Direct JS Fast-Path (`~0.2s`)** | Bundled modular ES6 extractors (`src-scrapers/`) via `VexzhaNative.httpRequest` (`OkHttp` / `URLSession`) | 70+ named domain families, Creator Profile Feeds (`8/page`), Generic HTML/HLS/OG extractor |
| **Tier 2 — On-Device WebView Auth & Sniffer** | `VexzhaCookieActivity` (`CookieManager`) + `VexzhaSnifferActivity` (`autoGrab` mode) | Gated profiles, cookie-authenticated portals, dynamic `.m3u8`/`.mp4`/`.mpd` streams |
| **Tier 3 — Embedded Native Engine (`VexzhaEnginePlugin`)** | `yt-dlp` + `FFmpeg` + `aria2c` (`youtubedl-android:0.17.3`) + SHA-256 verified `.pyz` pack updates in `filesDir/extractors/` | Long-tail 1,800+ sites, HD video+audio muxing, segmented `aria2c` acceleration, audio extraction |

### Native Byte-Path Hardening
- **Streaming Image Proxy:**
  - Android: `MainActivity` overrides `BridgeWebViewClient.shouldInterceptRequest` for `https://localhost/_vximg?u=...&r=...` backed by `VxImageProxy` (`40 MB` disk `Cache`, max 4 concurrent requests, strict per-host Referer/Origin/UA rules, no `image/avif` on `minSdk 26`, HTTP `502` rejection on non-`image/*` responses).
  - iOS: `VexzhaBridgeViewController` registers `VxImgSchemeHandler` (`vximg://`) with identical per-host header policy and non-image rejection.
  - `fetchImageDataUrl` is strictly bounded to `<= 1.5 MB` with a `12 MB` LRU cache and fixed 4-thread pool (`Executors.newFixedThreadPool(4)`).
- **Zero-OOM `content://` URI IPC (`VexzhaMediaPlugin`):**
  - `muxVideoAudio`, `compressVideo`, `extractAudio`, `pdfMerge`, `pdfSplit`, `pdfToImages`, `imagesToPdf`, and `compressPdf` consume `content://` URIs via `ContentResolver.openFileDescriptor` / `openInputStream` and stream outputs into `MediaStore` (`MediaPaths`), preferring bundled `FFmpeg` with `MediaMuxer` / `PdfRenderer` / `PdfDocument` fallbacks.
- **IME Insets, Clipboard Privacy & Background Transfers:**
  - `MainActivity` tracks `WindowInsetsCompat.Type.systemBars() | displayCutout() | ime()` + `WindowInsetsAnimationCompat`, injecting `--vx-safe-top`, `--vx-safe-bottom`, throttled `--kb-h`, and `html.kb-open`.
  - `readClipboard()` checks `ClipDescription.getTimestamp()` (Android) and `UIPasteboard.detectPatterns(for: [.probableWebURL])` (iOS) to eliminate OS paste toast spam.
  - `cancelDownload({ taskId })` aborts active OkHttp `Call` / `URLSessionDownloadTask` / `YoutubeDL.destroyProcessById` and cleanly stops `DownloadForegroundService` (`foregroundServiceType="dataSync"`).

---

## 3. Efficiency & Zero-Leak Gates

- `scripts/check-size-budget.mjs`: Enforces `public/` deflated payload `<= 1.80 MB`, zero `.dot-grid` wallpaper, zero `pdfjs`/`jspdf`/`pdf-lib` bloat, `abiFilters` (`arm64-v8a`, `armeabi-v7a`, no `x86`/`x86_64`), `useLegacyPackaging = true`, and `android:extractNativeLibs="true"`.
- `scripts/check-hygiene.mjs`: Enforces zero personal OS paths, tokens, agent scratch files, or GPL license headers inside the repository.
- `.github/workflows/ci.yml` & `release.yml`: Dual-track `build-android-universal-apk` (`<= 150 MB` + ABI zip verification) and `build-ios-ipa` (`<= 15 MB`) with `SHA256SUMS.txt` and `MD5SUMS.txt`.

---

## 4. 15-Tool Built-In Suite

1. **Video Compressor** (`FFmpeg` H.264/HEVC or `MediaMuxer` / Canvas fallback)
2. **Media Sniffer** (Live WebView stream & `autoGrab` interceptor with ad/tracker blocklist)
3. **Video to Audio Extractor** (`FFmpeg` M4A/MP3/FLAC or `MediaExtractor`/`MediaMuxer` fallback)
4. **Image Converter & Scaler** (WebP/JPEG/PNG + aspect-locked resize)
5. **PDF Document Compressor** (Native Android `PdfRenderer` / `PdfDocument` stream optimizer)
6. **Username Checker** (25+ platforms concurrent availability probe)
7. **Anime Scene Search** (`api.trace.moe` frame reverse search)
8. **TikTok Profile Lookup** (Public stats + paginated feed)
9. **Images to PDF** (URI-backed `PdfDocument` Fit/A4/Letter builder)
10. **PDF to Images** (URI-backed `PdfRenderer` page renderer)
11. **Link Resolver** (Redirect unwrapper + tracking param scrubber)
12. **Video FPS Converter** (`FFmpeg` / resampler)
13. **EXIF & GPS Privacy Scrubber** (Metadata inspector & clean export)
14. **HLS `.m3u8` Stream Merger** (Concurrent playlist segment merger)
15. **Engine & Sidecar Diagnostics** (`VexzhaEnginePlugin` status, optional Companion / Cloak-Waguri probes, crash ring-buffer export)
