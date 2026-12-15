<p align="center">
  <img src="docs/assets/vexzha-hero-banner.webp" alt="Vexzha Monolith — Capture, trace, and transform media on-device" width="100%">
</p>

<h1 align="center">Vexzha</h1>
<p align="center">
  <strong>Clean-room Sub-5 MB Android APK &amp; iOS IPA universal media downloader, Origin Lens, Live WebView Sniffer, and 15 on-device studio labs.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-111110?style=flat-square" alt="Apache-2.0 License"></a>
  <img src="https://img.shields.io/badge/Platforms-72%2B%20Native-E84C22?style=flat-square" alt="72+ Platforms">
  <img src="https://img.shields.io/badge/Android%20APK-%3C%205%20MB-1F6E4A?style=flat-square" alt="Sub-5MB Android APK">
  <img src="https://img.shields.io/badge/iOS-Unsigned%20IPA-214EC4?style=flat-square" alt="iOS IPA">
</p>

---

## Visual Showcase — *Vexzha Monolith*

| Home (`Stone Paper` &amp; `Anodized Obsidian`) | Tools Studio &amp; `Origin Lens` | Unified Library &amp; `Theme Studio` |
| :---: | :---: | :---: |
| ![Home Light and Dark](docs/assets/vexzha-preview-home.webp) | ![Tools and Origin Lens](docs/assets/vexzha-preview-tools.webp) | ![Library and Theme Studio](docs/assets/vexzha-preview-library.webp) |

---

## Key Capabilities

- **On-Device Universal Extraction (72+ Platforms + Universal Live Sniffer):**
  - Runs directly on Android (`OkHttp 4.12 + hybrid CookieJar`) and iOS (`URLSession / CapacitorHttp`) with zero central relay server.
  - Dedicated parsers for **YouTube InnerTube + Community Posts** (`/post/`, polls, original-res `=s0` PNG/JPG carousels), **TikTok** (no-watermark + `/photo/`), **Instagram**, **X / Twitter**, **Pixiv** (incl. Ugoira), **Bilibili** (`?p=` + Referer headers), **SoundCloud** (dynamic JS `client_id`), **Twitch Clips (GQL)**, **Kick**, **Bluesky (ATProto)**, **Telegram (`t.me/s/`)**, **Reddit (DASH &amp; Galleries)**, **Mastodon &amp; Misskey**, **Gelbooru / Konachan / Yande.re / Danbooru / Safebooru / e621 / Wallhaven / Imgur / MangaDex / ArtStation**, **Pixeldrain / Gofile**, **10+ Chinese Cloud Share Decoders**, and gated **18+ Vault** platforms.
- **Origin Lens (Reverse Media Source Finder):**
  - Compute 0ms local MD5 hashes, inspect EXIF/GPS/C2PA Content Credentials, match Booru &amp; anime scenes (`trace.moe`), and launch multi-engine visual searches (`Google Lens`, `Yandex`, `SauceNAO`, `Ascii2D`, `IQDB`, `TinEye`) with 1-tap original extraction.
- **Live In-App WebView Sniffer:**
  - Fullscreen native interceptor on Android (`VexzhaSnifferActivity`) and iOS (`WKWebView`) catching `.mp4`, `.m3u8`, `.mpd`, and `.m4a` streams while filtering tracker/ad hosts and blocking app-scheme hijacks (`tiktok://`, `intent://`).
- **15 On-Device Studio Labs:**
  - **Discovery:** Origin Lens, Live Sniffer, Link Resolver (Safelinku XSRF + tracker scrub), Username (25+ sites) + 9-TLD Cloudflare DoH Checker, TikTok Profile Lookup.
  - **Video &amp; Audio Lab:** Video Compressor, FPS Converter (`24`/`30`/`60` fps with binary MP4/WebM duration patch &amp; audio preservation), Audio Extractor (Native `MediaExtractor` M4A / WAV), HLS `.m3u8` Merger.
  - **Image &amp; Document Lab:** Image Converter (WebP/PNG/JPG), Images to PDF (auto-normalizes PNG/WebP/JPG), PDF to Images (Native Android `PdfRenderer` / iOS `PDFKit`), PDF Compressor.
  - **Privacy &amp; System:** EXIF &amp; GPS Scrubber, Cloud Share Access-Code Decoder, Engine Diagnostics &amp; One-Tap Crash Log Dump.
- **Unified Library, Gesture Player &amp; Locked Vault:**
  - `Saved` / `Queue` / `Vault` switcher with `2x` / `3x` / `4x` / `List` grid density, fullscreen gesture player (double-tap `±10s`, hold `2x`, frame capture, Origin Lens handoff), SHA-256 PIN + Biometric lock, Android 13+ / iOS Recents Blur, and Android SAF custom folder selection.
- **Theme Studio (8 Swappable Mineral Skins):**
  - Staged live preview (`Discard` / `Apply`) across `System`, `Stone Paper (Light)`, `Anodized Obsidian (Dark)`, `Pure OLED Black`, 11 languages (incl. RTL), and 8 skins: `Monolith`, `Pure Ink`, `Matcha`, `Lily Dusk`, `Clay`, `Cobalt`, `Sakura`, and `Amber`.

---

## Architecture &amp; Privacy

- **Zero Central Backend:** Your links, cookies, media files, and history never touch any developer server. See [PRIVACY.md](PRIVACY.md).
- **Sub-5 MB Engineering:** Pure-JS core + WebView Capacitor bridge + built-in Android (`OkHttp`, `MediaExtractor`, `MediaMuxer`, `PdfRenderer`, XML vector branding) and iOS (`WebKit`, `Photos`, `PDFKit`, `ImageIO`) APIs — keeping the universal APK consistently under **5.00 MB**.
- **Optional Sidecar Mode:** Optionally link a self-hosted `Cloak-Waguri` or Python `companion/` endpoint in **Settings** when desktop WAF/FFmpeg acceleration is desired.

---

## Development &amp; Build Verification

```bash
pnpm install
pnpm run compile:scrapers
pnpm test
pnpm run audit:size
python -m unittest discover -s test -p "test_*.py" -v
npx cap sync android
npx cap sync ios
```

Dual-platform release builds run via [GitHub Actions](.github/workflows/ci.yml) (`ubuntu-latest` for universal R8 Android APK `< 5 MB` and `macos-latest` for unsigned iOS `.ipa`).

---

## License &amp; Attributions

Licensed under [Apache-2.0](LICENSE). See [NOTICE.md](NOTICE.md) for open-source attributions and non-affiliation disclosures, and [GUIDE.md](GUIDE.md) for full mobile &amp; CLI documentation.
