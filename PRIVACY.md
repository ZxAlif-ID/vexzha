# Privacy Policy

Vexzha runs **100% locally on your mobile device** with zero accounts, zero telemetry, zero advertising SDKs, and no central Vexzha tracking server.

## 1. On-Device Data

- Library items, transfer queue state, history, preferences, and custom themes stay locally on your device (`WebView Storage`, Android MediaStore / SAF folder, iOS Photos / App Documents).
- Vault PINs are hashed locally with salted SHA-256; device biometrics use native Android Keystore / iOS `LocalAuthentication` directly.
- Recents/App Switcher privacy protection blurs or hides sensitive thumbnails (`setRecentsScreenshotEnabled` on Android 13+, `UIBlurEffect` on iOS).

## 2. Direct Extraction & Opt-In Lookups

- **Direct Extractors:** Connections go directly from your device to the URL's public pages or public JSON/oEmbed APIs without third-party proxy servers.
- **Link Resolver & Username/DoH Check:** Strip trackers (`utm_*`, `fbclid`, `gclid`, `si`) locally; domain lookups query Cloudflare DNS-over-HTTPS (`1.1.1.1`) only when explicitly triggered.
- **Origin Lens:** MD5 calculation and EXIF/XMP/C2PA inspection run 100% offline on-device; online Booru MD5 queries (`Danbooru`, `Yande.re`, `e621`) and `trace.moe` anime lookup only run when you explicitly press Trace Source.
- **Offline Studio Labs:** Video Compressor, FPS Converter, Audio Extractor, Image Converter, Images to PDF, PDF to Images, PDF Compressor, and EXIF/GPS Scrubber process files entirely on-device with zero network traffic.
