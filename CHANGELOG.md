# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning 2.0.0](https://semver.org/).

## [Unreleased]

## [0.3.1] - 2026-12-18

### Fixed

- **Android Cold-Boot Launch Crash & R8 ProGuard Hardening:** Deferred `refreshEngineStatus()` until Settings or the status pill is opened so heavy embedded engine unpacking never blocks cold boot; wrapped `VexzhaEnginePlugin` (`YoutubeDL`/`FFmpeg`/`Aria2c`) initialization and execution in `Throwable` guards with surfaced `initError` diagnostics; completed R8 ProGuard keep/attribute rules (`@ActivityCallback`, `@PermissionCallback`, `@JavascriptInterface`, `androidx.startup.Initializer`, `androidx.biometric.**`, `com.yausername.**`, `kotlin.**`/`kotlinx.**`, Jackson/Gson/Commons, and `Signature,InnerClasses,EnclosingMethod,Exceptions`).
- **Android Activity Lifecycle, `FileProvider` Notifications & Cancellation Parity:** Routed `MainActivity` WebViewClient through `getBridge().setWebViewClient(...)` with `isFinishing() || isDestroyed()` and `Throwable` guards across `MainActivity`, `ShareActivity`, `VexzhaSnifferActivity`, `VexzhaCookieActivity`, and `VxImageProxy`; fixed `FileUriExposedException` on notification taps via `FileProvider.getUriForFile(...)`; guarded `getContext() == null`, `serviceAcquired`, and `ShareActivity` brace/executor shutdown paths; added `VexzhaMediaPlugin` `CanceledException` handling and `ShareActivity` media cancellation parity.
- **Redacted Error Diagnostics & Safe Bridge Calls:** Added `Sanitizer.redactThrowable()` (including inline header redaction inside chained exception messages) across Java plugins and guarded JS native calls in `settings.js`.

## [0.3.0] - 2026-12-17

### Added

- **Liquid Glass `FloatingPillNavBar` & Live Theme Studio:** Lifted edge-to-edge pill dock with continuous sliding glass capsule, `1px` specular gradient border, tap + RTL-aware horizontal drag, stacked `ThemeChangeBar` (`Discard` / `Save Theme`), and `<= 600ms` confirmation overlay.
- **Modular Android Transfer Architecture & Foreground Service Hardening:** Introduced JVM-testable `JobRegistry`, `Sanitizer`, `PayloadSniffer`, `RouteDecider`, `FfmpegRunner`, and `Publisher` modules with Q+ `MediaStore` `IS_PENDING` / `Documents/Vexzha` support, unified `NOTIF_ID 4401` progress notification (`FOREGROUND_SERVICE_TYPE_DATA_SYNC`), full-tree `ACTION_CANCEL`, and JUnit4 CI test coverage (`testDebugUnitTest`).
- **Download State Machine, Configure Sheet & Browser Simulator:** Added JS `DownloadManager` reconciliation with `@capacitor/network` Wi-Fi/cellular guards, Seal-style split preset/configure sheet, Mori floating active-only `DownloadBubble`, redacted error reports, interactive Web Simulator (`nativeSimulator.js`), and calm single-line Library/Settings UX.

### Fixed

- Fixed `PdfRenderer.Page` `IllegalStateException` dimension caching across PDF tools (`VexzhaMediaPlugin`), Opus -> AAC FFmpeg mux fallback, single FGS state observer deduplication, active `bootSweep` gating, `VexzhaEnginePlugin` option forwarding (`cookieHeader`, `useAria2c`, `embedSubs`, `embedThumb`, `--no-playlist`), `ShareActivity` interaction shim, iOS sniffer dismissal & thumbnail generation, Library zero-CLS tab switching, and CLI WebM `-movflags` mux flag.

## [0.2.0-alpha.3] - 2026-12-16

### Added

- **TikTok Profile Intelligence API (`lookupTikTokProfile`):** Direct `tikuserfinder.com` resolver with automatic IP rotation/rate-limit backoff + TikTok SSR (`webapp.user-detail`) fallback, rendering a 4-stat creator card (`Followers / Following / Likes / Videos`), verified/private badges, HD avatar download, bio copy, and 1-tap `Sniff Videos` launch from both Home and Tools.
- **Native Android Completion Notifications & Exact Save Paths (`MediaPaths` + `VexzhaNotifications`):** Dedicated ongoing progress channel (`IMPORTANCE_LOW`) and completion/error channel (`IMPORTANCE_DEFAULT`), `POST_NOTIFICATIONS` runtime prompt on Android 13+, direct `Pictures/Vexzha/`, `Movies/Vexzha/`, and `Download/Vexzha/` storage routing, plus in-app actionable `Saved` cards and `Open File` / `Share` / `View Library` buttons via Android `FileProvider` and `ContentResolver`.
- **Upgraded Live WebView Sniffer (`VexzhaSnifferActivity`):** Editable URL bar + `Go` navigation, `fetch`/`XHR` hook injection, stream list dialog chooser when multiple streams are captured, and modern CDN stream detection (`mime_type=video`, `/video/tos/`, `videoplayback`, `video.twimg.com`, `bilivideo.`).
- **Home Omni Downloader & Studio UX:** Interactive `72+` Omni Platform strip, recent activity rows, inline `Clear URL` button, always-visible Clipboard Banner (`extractFirstUrlFromText`), live per-row download progress buttons (`Queued` -> `%` -> `Open ✓`), styled `.vx-file-drop` file pickers across all studio tools, image downscale-before-upload in Origin Lens, and Library tab dot indicator.

### Fixed

- **Origin Lens Ephemeral Upload Speed:** Switched `uploadEphemeralImage()` to parallel-first `qu.ax` + `freeimage.host` + `pomf2.lain.la` + `tmpfiles.org` + `litterbox.catbox.moe`, eliminating double uploads in `inspectMediaOrigin()` and rendering all 7 direct visual search URLs immediately before slower DB lookups settle.
- **Live Clipboard Auto-Detection on App Resume:** Added `MainActivity.onWindowFocusChanged` (`vexzhaWindowFocus`), `visibilitychange`, `focus`, and native Android `VexzhaNative.readClipboard()` / `writeClipboard()` so copied links refresh immediately without restarting or leaving the app.
- **TikTok Video/Carousel & YouTube InnerTube Reliability:** Routed TikTok videos through `POST tikwm.com/api/` + `POST tiktokio.com/api-tik/html` + SSR HTML, upgraded YouTube `ANDROID_VR` client headers for full direct format resolution, resolved `Capacitor.Plugins.VexzhaNative` fallback in `httpRequest()`, and fixed Video Compressor / FPS Converter progress & muted autoplay fallback instead of silently remuxing without re-encoding.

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
