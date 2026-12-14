# Vexzha User Guide

## 1. Quick Start (Mobile App, Web Preview, or CLI)

### Android APK (< 5 MB)
1. Download `vexzha-vX.Y.Z-arm64-v8a.apk` (recommended for modern phones) or `universal.apk` from Releases.
2. Verify checksums with `sha256sum -c SHA256SUMS.txt`.
3. Install the APK. Share any link from YouTube, TikTok, Instagram, X, Pinterest, Reddit, or a browser directly to **Vexzha Quick Save**, or open Vexzha and paste any URL.

### CLI (`vexzha`)
```bash
# Inspect environment & sidecar status
node cli/index.js doctor

# Download best video/media from any URL (incl. YouTube Community Posts)
node cli/index.js "https://youtube.com/post/Ugkxyb27dsQHceMnhcfUR8x9BlaibyDIPZB4"

# Export a photo carousel or Community Post images into a single PDF
node cli/index.js "https://www.instagram.com/p/..." -p

# Extract audio only
node cli/index.js "https://www.youtube.com/watch?v=..." -a

# Batch download from a text file (one URL per line)
node cli/index.js --batch urls.txt

# Force Cloak-Waguri WAF bypass on protected hosts
node cli/index.js --waguri "https://protected-site.example/video"

# Unlock 18+ domain routing in CLI
node cli/index.js --adult "https://..."
```

## 2. Optional Companion & Cloak-Waguri Pairing

- **Cloak-Waguri (`http://127.0.0.1:8877`):** Start `cloak-waguri start --background` on your PC/host. Vexzha automatically escalates WAF/Cloudflare/SlardarWAF challenges (403/503) to Cloak-Waguri when auto-bypass is enabled in **Settings**.
- **Vexzha Companion (`http://127.0.0.1:9090`):** Run `python companion/server.py` to unlock `yt-dlp` + `gallery-dl` extraction across 1,800+ sites, server-side `ffmpeg` muxing, Netscape `cookies.txt` import, and SSE realtime streaming progress.

## 3. 18+ Adult Content Gate & Vault PIN

- Adult platforms are hidden and locked behind the **18+ Age Gate** (`vexzha_age_ok = '1'`) by default.
- Enable **Show Adult Platforms** in **Settings -> Privacy & Vault** and optionally protect Gallery/History/18+ Vault with a SHA-256 PIN or device biometrics.
