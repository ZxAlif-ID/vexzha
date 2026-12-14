# Privacy Policy

Vexzha runs **100% locally on your device** with zero accounts, zero analytics, zero advertising SDKs, and no central Vexzha backend server.

## 1. Local Data That Never Leaves Your Device

- Download history, favorites, queue state, filename templates, and appearance preferences stay in local browser/WebView storage (`localStorage` / `IndexedDB`) or your self-hosted Companion SQLite database.
- App lock PINs are stored exclusively as salted SHA-256 hashes (never plaintext digits).
- 18+ Adult Mode state (`vexzha_age_ok`) is stored strictly on-device and keeps adult items hidden from general history/gallery lists unless explicitly unlocked.

## 2. Network Requests During Extraction

When you paste or share a URL and trigger extraction or lookup:

- **Direct Extractors:** Vexzha connects directly to the target platform's public web pages or public JSON/oEmbed endpoints (e.g., YouTube `ytInitialData`, Twitter `api.fxtwitter.com`, Bluesky `public.api.bsky.app`, SoundCloud `api-v2`, Wallhaven, Danbooru, MangaDex, Telegram `t.me/s/`, Reddit `.json`).
- **Public Fallback Resolvers (opt-in / fallback):** When a direct extractor cannot bypass a login wall or signed stream, fallback resolvers or user-configured services may see the submitted URL and your IP address. Use a VPN or Tor if you want to mask your IP.
- **Optional Local Sidecars:**
  - **Cloak-Waguri (`127.0.0.1:8877`):** Runs locally on your machine to resolve Cloudflare/Turnstile/WAF challenges when enabled.
  - **Vexzha Companion (`127.0.0.1:9090`):** Runs locally or on your LAN to invoke `yt-dlp` and `gallery-dl`.
- **Opt-In Lookup Tools:**
  - **Anime Scene Search** sends only the selected image/URL to `api.trace.moe` when you click Search.
  - **Username Checker** queries public profile URLs for availability.
  - **Media Sniffer** opens only the URLs you explicitly load inside it, with ad/tracker blocking active.

## 3. Completely Offline Tools

Video Compressor, Audio Extractor, Image Converter, PDF Compressor, Images to PDF, PDF to Images, Video FPS Converter, and EXIF/GPS Scrubber process files entirely inside your device memory with zero network traffic.
