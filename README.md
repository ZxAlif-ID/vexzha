# Vexzha

<p>
  <strong>Universal Media Downloader, 15-Tool Offline Suite, Cross-Platform CLI, and Cloak-Waguri Companion Engine — engineered to stay strictly under 5 MB.</strong>
</p>

- **Archetype:** `end-user-app` (`Apache-2.0`)
- **Version:** `0.1.0-alpha.1` (SemVer 2.0.0)
- **Targets:** Android APK (`arm64-v8a`, `armeabi-v7a`, `universal` `< 5 MB`), Web / PWA, Node.js CLI (`@zxalif/vexzha`), Optional Python Companion (`yt-dlp` + `gallery-dl`)

---

## Core Capabilities

- **3-Tier Universal Extraction ("Download Anything"):**
  1. **Clean-Room Direct Extractors (`50+` domains + Generic Fallback):** YouTube Videos/Shorts/Playlists/**Community Posts (`/post/Ugkx...` text, polls, single & multi-image carousels)**, TikTok (no-watermark video & `/photo/` slideshows), Instagram (Reels, Stories, Carousels), Pinterest (HD Pins, Video, Idea Pins, Boards), X/Twitter (Video, GIF, Threads), Threads, Reddit (DASH video+audio & Galleries), Facebook, Spotify, Apple Music, SoundCloud, Bandcamp, Bilibili, Pixiv, Douyin, RedNote, Weibo, TeraBox, Telegram (`t.me/s/`), Bluesky, Vimeo, Dailymotion, Twitch, Rumble, Wallhaven, Danbooru, Gelbooru, Konachan, Yande.re, e621, Rule34, Imgur, DeviantArt, ArtStation, MangaDex, Kemono/Coomer, **18+ Adult Domains** (safely behind local Age Gate + PIN/Biometric Vault), and a **Generic Extractor** (`<video>`, `.m3u8`, `.mpd`, OpenGraph, JSON-LD) for any domain.
  2. **Live Media Sniffer:** In-app stream interceptor with ad/tracker blocking.
  3. **Cloak-Waguri + Companion Escalation:** Auto-routes Cloudflare/Turnstile/SlardarWAF challenges to local `cloak-waguri` (`127.0.0.1:8877`) and long-tail URLs to optional Vexzha Companion (`127.0.0.1:9090`, `yt-dlp` + `gallery-dl`).
- **15 Built-In Client-Side Tools:** Video Compressor, Media Sniffer, Video to Audio Extractor, Image Converter & Scaler, PDF Compressor, Username Checker, Anime Scene Search, TikTok Profile Lookup, Images to PDF, PDF to Images, Link Resolver, Video FPS Converter, EXIF/GPS Scrubber, HLS `.m3u8` Merger, and Cloak-Waguri/Companion Diagnostics.
- **5-Tab Neo-Swiss Cobalt UI:** `Home`, `Tools`, `Gallery`, `History`, `Settings` — Light & Dark modes, 7 token-only accent palettes, 11 languages including RTL (`ar`, `ckb`), Android `ShareActivity` Quick Save, and Floating Download Bubble.

---

## Quick Start

```bash
# 1. Install devDependencies (esbuild for scraper compilation)
pnpm install

# 2. Compile & verify esbuild scraper bundle
npm run compile:scrapers
npm run check:scrapers

# 3. Run automated test suites & sub-5MB size budget gate
npm test
npm run audit:size

# 4. Run CLI
node cli/index.js --help
node cli/index.js doctor
```

### Optional Companion Server (1,800+ sites via `yt-dlp` + `gallery-dl`)

```bash
pip install -r companion/requirements.txt
python companion/server.py
```

---

## Project Layout

```text
vexzha/
├── docs/DESIGN.md          # Full architecture, size budget & license analysis
├── src-scrapers/           # Modular clean-room extractors + Waguri/Companion clients
├── public/                 # Sub-5MB Web/Capacitor app (CSS, 15 tools, 11 locales, PDF writer)
├── mockups/                # Interactive Design System & Multi-Viewport Mockup Workbench
├── landing/                # Hallmark Cobalt showcase & download landing page
├── cli/                    # Cross-platform Node.js CLI (@zxalif/vexzha)
├── companion/              # Optional FastAPI + yt-dlp + gallery-dl + SSE bridge
├── android/                # Clean-room Capacitor 7 + OkHttp 4.12 + R8 ABI-split project
├── scripts/                # compile-scrapers.mjs, check-size-budget.mjs, preview-server.mjs
└── test/                   # Node & Python test suites
```

---

## Documentation & Governance

- [Architecture & Design Specification](docs/DESIGN.md)
- [User Guide](GUIDE.md)
- [Privacy Policy](PRIVACY.md)
- [Changelog](CHANGELOG.md)
- [Security Policy](SECURITY.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Notice & Attributions](NOTICE.md)

## Disclaimer & License

Vexzha is intended strictly for personal media archiving, offline conversion, and research. Users are responsible for complying with local laws and platform terms of service. Vexzha contains no ads, tracking, or commercial API dependencies.

Licensed under `Apache-2.0`. See [LICENSE](LICENSE) for full terms.
