# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning 2.0.0](https://semver.org/).

## [Unreleased]

## [0.2.0-alpha.2] - 2026-12-16

### Added

- **Native WebView Image Proxy & Multipart Upload Bridges:** Implemented `fetchImageDataUrl(url, referer)` (8 MB cap, browser UA + Referer/Origin) and `httpMultipartUpload(...)` in Android `VexzhaNativePlugin` (OkHttp) and iOS `AppDelegate` (`URLSession`) to bypass WebView CORS/hotlink restrictions.
- **Origin Lens Real Visual Search:** Implemented `uploadEphemeralImage()` across Litterbox (`1h`), `tmpfiles.org` (`/dl/`), and `uguu.se`, plus real IQDB HTML match parsing, native `trace.moe` multipart upload, Booru MD5 preview thumbnails, and direct search links (`Google Lens`, `Yandex`, `Bing`, `SauceNAO`, `Ascii2D`, `IQDB`, `TinEye`).
- **Android 15 Edge-to-Edge WindowInsets Injection:** `MainActivity` now injects `--safe-top`, `--safe-bottom`, `--safe-left`, and `--safe-right` CSS custom properties and enables `MIXED_CONTENT_COMPATIBILITY_MODE` on the Capacitor WebView.

### Changed

- **Universal Android APK Only:** Removed ABI splits in `android/app/build.gradle` and updated CI/Release workflows so Android produces a single `vexzha-v<version>-universal.apk` under the 5.00 MB ceiling (`versionCode 3`).

### Fixed

- Fixed `ShareActivity.java` serving `share.html` via asset interception + native `ShareNative` bridge instead of hitting `ERR_CONNECTION_REFUSED`, and fixed Edge-to-Edge system bar overlap in `VexzhaSnifferActivity.java`.
- Fixed `VexzhaNativePlugin.httpRequest` respecting caller `Content-Type` headers and `VexzhaMediaPlugin` handling `base64` / `content://` inputs cleanly.
- Fixed TikTok `@handle` profile SSR parsing (`webapp.user-detail`) and YouTube `lh3.googleusercontent.com` `=s0` full-res thumbnail normalization.

## [0.2.0-alpha.1] - 2026-12-15

### Added

- **Vexzha Monolith Design System:** Neo-Swiss Monochrome Craft mobile-only UI (`Stone Paper` Light, `Anodized Obsidian` Dark, `Pure OLED Black`, 8 swappable mineral skins incl. `Lily Dusk` with staged live `Theme Studio`, mechanical `#E84C22` signal dot, `<dialog closedby="any">` Bottom Sheets with `@starting-style` transitions, View Transitions routing, and Floating Liquid Glass 4-tab capsule dock).
- **71 Named Platforms + Universal Sniffer:** Real JSON/API parsers for Gelbooru, Konachan, Yande.re, Safebooru, Rule34, Imgur Albums, YouTube InnerTube + Community Posts (`/post/`), Twitch GQL, Kick API, Flickr, Snapchat Spotlight, Mastodon/Misskey Fediverse, Mixcloud, Audiomack, Vocaroo, Pixeldrain, Gofile, and 10+ Chinese Cloud Share decoders (`TeraBox`, `Quark`, `UC`, `Baidu`, `115`, `123Pan`, `Lanzou`, `Aliyun`, `Xunlei`, `139`), plus `xsec_token` & `?p=` URL normalization.
- **Origin Lens (Reverse Media Source Finder):** Local 0ms RFC-1321 MD5 Booru hash lookup, EXIF/XMP/C2PA inspection, `trace.moe` anime scene lookup, and multi-engine visual search (`Google Lens`, `Yandex`, `SauceNAO`, `Ascii2D`, `IQDB`, `TinEye`).
- **Deep Native Android & iOS Bridges:** `VexzhaSnifferActivity` (fullscreen live WebView interceptor + ad/app-scheme blocker), `VexzhaMediaPlugin` (`MediaExtractor`/`MediaMuxer`, `PdfRenderer`, PDF compressor), SAF directory picker, disk-cached video thumbnails, global crash catcher + diagnostic log dump, plus Capacitor `@capacitor/ios` target with Swift `WKWebView` sniffer, `PHPhotoLibrary` Photos save, App Switcher privacy blur, and `vexzha://` deep links.
- **Dual-Platform CI/CD:** GitHub Actions building R8 ABI-split Android APKs (`< 5.0 MB`) and Unsigned iOS `.ipa` artifacts.

### Changed

- Consolidated `Gallery`, `Queue`, `History`, and `18+ Locked Vault` into a single **Unified Library** tab with `2x/3x/4x/List` density toggle and fullscreen gesture media player.
- Removed standalone desktop web/landing pages (`landing/`, `mockups/`) to keep the repository strictly mobile-first (`Android` + `iOS`) alongside the CLI and optional sidecar.

### Fixed

- Wrapped `fetch()` in `httpClient.js` with structured error handling + `sniffMediaType()` magic-byte detection so non-JPEG carousel images (`PNG`/`WebP`) no longer mislabel or drop frames during PDF generation.
- Fixed `companion/server.py` Cloak-Waguri relay to re-parse recovered HTML into playable formats instead of discarding it.
- Fixed `cli/index.js` multi-image carousel saving, PNG/WebP `--pdf` conversion, and automatic local Companion detection.
