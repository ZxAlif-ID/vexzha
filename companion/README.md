# Vexzha Companion & Global CLI (`vexzha`)

Optional self-hosted Python FastAPI server + Nebula Interactive CLI (`vexzha_hub.py`) serving the unified Vexzha Web App, `yt-dlp` / `gallery-dl` across 1,800+ sites, Cloak-Waguri relay, Netscape `cookies.txt`, SSE realtime progress, and LAN/Anywhere remote pairing.

## Global Zero-Admin Install (`%USERPROFILE%\.local\bin\vexzha.cmd`)

Install `vexzha` (and alias `vexzhahub`) globally without Admin rights:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-vexzhahub.ps1
```

Once installed, call `vexzha` from any terminal:

- `vexzha` — Open interactive Nebula Hub menu (`[1]..[10]`, `[0] Exit`)
- `vexzha start --mode <local|cable|lan|cloudflare|hybrid> [--port 9090] [--pin <p>|--no-pin] [--no-push] [--force] [--foreground]`
- `vexzha qr [--local|--lan|--remote] [--plain]` — Print high-contrast terminal QR code
- `vexzha push [--local|--lan|--remote] [--dry-run]` (alias `notify`) — Push active URL, Access PIN, and 8-bit PNG QR code to Telegram (auto-sent on `lan`/`cloudflare`/`hybrid` startup unless `--no-push`)
- `vexzha telegram [--status | --bot-token <TOKEN> --chat-id <ID> | --auto-on | --auto-off | --clear]` — Manage local Telegram config (`~/.vexzha/telegram.json`, with read-only fallback to host `agysn`/`filehub` configs)
- `vexzha https://youtube.com/post/...` or `vexzha dl <url>` — Route directly to the Node extractor CLI (`cli/index.js`)
- `vexzha doctor [--json]` — Inspect ports, LAN interfaces, Telegram readiness, `adb`, `cloudflared`, and sidecars

## 5 Network Modes

| Mode | Bind | Transport & Security |
| :--- | :--- | :--- |
| `local` | `127.0.0.1:9090` | Same-device loopback only |
| `cable` | `127.0.0.1:9090` | USB-C `adb reverse tcp:9090 tcp:9090` (Android device opens `http://127.0.0.1:9090`) |
| `lan` | `0.0.0.0:9090` | Physical Wi-Fi / Hotspot / Ethernet LAN (filters WSL/Hyper-V/VPN adapters) + QR pairing |
| `cloudflare` | `127.0.0.1:9090` | `cloudflared --protocol http2` Quick Tunnel (`https://*.trycloudflare.com`) + auto 6-digit Access PIN + QR |
| `hybrid` | `0.0.0.0:9090` | LAN + optional USB `adb reverse` + Cloudflare HTTP/2 Quick Tunnel + Access PIN |

When accessing Vexzha from a phone or remote browser via `http://<LAN-IP>:9090/?pin=...` or `https://<slug>.trycloudflare.com/?pin=...`, the web app automatically configures its Companion endpoint to `window.location.origin` and caches the Access PIN for session requests.
