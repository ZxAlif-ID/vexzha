# Vexzha User Guide

## 1. Mobile Installation (Android APK & iOS IPA)

### Android (Universal Overpower APK <= 150 MB)
1. Download `vexzha-vX.Y.Z-universal.apk` (`arm64-v8a` + `armeabi-v7a` with bundled `yt-dlp`, `FFmpeg`, and `aria2c`) from Releases.
2. Verify checksums with `sha256sum -c SHA256SUMS.txt`.
3. Install and share links directly from any social app via **Share -> Vexzha Quick Save**, or paste URLs inside **Home**.

### iOS (Unsigned `.ipa` Sideload)
1. Download `vexzha-vX.Y.Z-ios-unsigned.ipa` from Releases or CI artifacts.
2. Install using **AltStore**, **SideStore**, **Sideloadly**, or **TrollStore**.
3. Open **Apple Files -> On My iPhone -> Vexzha** for exported files, allow Photos permission for Camera Roll saves, or automate sharing via `vexzha://extract?url=<encoded-url>`.

## 2. Highlights & Studio Workflows

- **Home (Thumb-Zone Intake + Live Media Stage):** Paste URLs or accept auto-clipboard peek, edit filename titles inline before downloading, copy captions, swipe multi-image carousels, view YouTube Community Polls, export PNG/JPG/WebP sets directly into a single PDF, or queue multiple URLs in **Batch**.
- **Origin Lens:** Tap the crosshair icon in the top bar or **Tools -> Origin Lens** to compute 0ms local MD5 hashes, inspect EXIF/GPS/C2PA tags, trace Booru/anime origins, or launch visual matches in one tap.
- **Live In-App Sniffer:** Tap the radar icon or **Tools -> Live Sniffer** to browse any guarded page inside an ad-filtered native WebView while capturing `.mp4`, `.m3u8`, `.mpd`, and `.m4a` streams automatically.
- **Theme Studio (`Settings -> Appearance`):** Preview `System`, `Light (Stone Paper)`, `Dark (Anodized Obsidian)`, `Pure OLED Black`, and 8 Mineral Skins (`Monolith`, `Pure Ink`, `Matcha`, `Lily Dusk`, `Clay`, `Cobalt`, `Sakura`, `Amber`) in real time before applying.

## 3. CLI Usage (`vexzha`)

```bash
node cli/index.js doctor --json
node cli/index.js "https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4"
node cli/index.js "https://www.pixiv.net/artworks/..." -p
node cli/index.js lens ./sample.png
node cli/index.js resolve "https://sfl.gl/..."
```
