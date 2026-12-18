"""Vexzha Optional Companion FastAPI Server (Sidecar API + Access PIN + Range Proxy + SSE)."""

from __future__ import annotations

import asyncio
import hmac
import json
import os
import re
import sys
import threading
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse

COMPANION_DIR = Path(__file__).resolve().parent
if str(COMPANION_DIR) not in sys.path:
    sys.path.insert(0, str(COMPANION_DIR))

from engine import (  # noqa: E402
    DEFAULT_DATA_DIR,
    DEFAULT_WAGURI_URL,
    HistoryStore,
    classify_url,
    extract_with_gallery_dl,
    extract_with_ytdlp,
    relay_waguri,
    sanitize_filename,
)

REPO_ROOT = COMPANION_DIR.parent
PUBLIC_DIR = (REPO_ROOT / "public").resolve()


def _load_package_version() -> str:
    pkg_file = REPO_ROOT / "package.json"
    if pkg_file.is_file():
        try:
            ver = json.loads(pkg_file.read_text(encoding="utf-8")).get("version")
            if isinstance(ver, str) and ver.strip():
                return ver.strip()
        except Exception:
            pass
    return "0.3.1"


APP_VERSION = _load_package_version()

PORT = int(os.environ.get("VEXZHA_PORT", "9090"))
HOST = os.environ.get("VEXZHA_HOST", "0.0.0.0")
MODE = os.environ.get("VEXZHA_MODE", "lan").strip().lower() or "lan"
ACCESS_PIN = os.environ.get("VEXZHA_ACCESS_PIN", "").strip()

DATA_DIR = Path(os.environ.get("VEXZHA_DATA_DIR") or DEFAULT_DATA_DIR)
DOWNLOADS_DIR = DATA_DIR / "downloads"
COOKIE_FILE = DATA_DIR / "cookies.txt"
RUNTIME_FILE = DATA_DIR / "runtime.json"
DOWNLOADS_DIR.mkdir(parents=True, exist_ok=True)

MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".txt": "text/plain; charset=utf-8",
}

history_db = HistoryStore(DATA_DIR / "vexzha.db")
tasks: dict[str, dict[str, Any]] = {}

app = FastAPI(title="Vexzha Companion", version=APP_VERSION)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _pin_matches(candidate: str) -> bool:
    if not ACCESS_PIN:
        return True
    if not candidate:
        return False
    return hmac.compare_digest(candidate.encode("utf-8"), ACCESS_PIN.encode("utf-8"))


def _resolve_static_file(base_dir: Path, subpath: str) -> Path:
    rel = (subpath or "").lstrip("/").replace("\\", "/")
    target = (base_dir / rel).resolve()
    if not target.is_relative_to(base_dir) or not target.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return target


def _serve_file(path: Path) -> FileResponse:
    media_type = MIME_OVERRIDES.get(path.suffix.lower())
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "no-store"})


def _load_safe_runtime() -> dict[str, Any]:
    if not RUNTIME_FILE.is_file():
        return {}
    try:
        raw = json.loads(RUNTIME_FILE.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return {}
        blocked_keys = {"pin", "access_pin", "token", "secret", "password"}
        return {k: v for k, v in raw.items() if k.lower() not in blocked_keys}
    except Exception:
        return {}


def _recover_media_from_waguri_html(html: str, url: str) -> dict[str, Any] | None:
    if not html:
        return None
    title_m = re.search(r"<meta\s+property=[\"']og:title[\"']\s+content=[\"']([^\"']+)[\"']", html, re.I)
    if not title_m:
        title_m = re.search(r"<title>([^<]+)</title>", html, re.I)
    title = title_m.group(1).strip() if title_m else "Waguri Extracted Media"

    formats: list[dict[str, Any]] = []
    seen: set[str] = set()
    for m in re.finditer(r"""https?://[^\s"'<>\\]+\.(?:mp4|m3u8|webm|mp3|m4a)(?:\?[^\s"'<>\\]*)?""", html, re.I):
        u = m.group(0).replace("\\/", "/")
        if u in seen:
            continue
        seen.add(u)
        ext = "m3u8" if ".m3u8" in u.lower() else ("m4a" if ".m4a" in u.lower() else "mp4")
        formats.append({
            "id": f"wag_{len(formats)}",
            "label": f"Recovered {ext.upper()}",
            "ext": ext,
            "quality": "Recovered",
            "url": u,
            "hasVideo": ext in ("mp4", "m3u8", "webm"),
            "hasAudio": True,
            "isHls": ext == "m3u8",
        })
        if len(formats) >= 8:
            break

    if not formats:
        og_img = re.search(r"<meta\s+property=[\"']og:image[\"']\s+content=[\"']([^\"']+)[\"']", html, re.I)
        if og_img:
            u = og_img.group(1)
            formats.append({"id": "wag_img", "label": "Recovered Image", "ext": "jpg", "quality": "OG", "url": u, "hasVideo": False, "hasAudio": False})

    if not formats:
        return None
    from urllib.parse import urlparse
    host = urlparse(url).netloc.lower().removeprefix("www.") or "web"
    return {
        "ok": True,
        "engine": "companion+waguri_reparse",
        "platform": host,
        "platformKey": host.split(".")[0],
        "title": title,
        "formats": formats,
        "items": [{"index": i, "type": "video" if f["hasVideo"] else "image", "url": f["url"], "ext": f["ext"]} for i, f in enumerate(formats)],
        "sourceUrl": url,
    }


@app.middleware("http")
async def pin_guard_middleware(request: Request, call_next: Any) -> Response:
    path = request.url.path
    if path == "/health" or not ACCESS_PIN:
        return await call_next(request)

    query_pin = (request.query_params.get("pin") or "").strip()
    header_pin = (request.headers.get("x-vexzha-pin") or "").strip()
    cookie_pin = (request.cookies.get("vexzha_pin") or "").strip()

    query_valid = bool(query_pin) and _pin_matches(query_pin)
    is_authorized = query_valid or _pin_matches(header_pin) or _pin_matches(cookie_pin)

    if path.startswith("/api/") and not is_authorized:
        return JSONResponse(
            {"ok": False, "code": "PIN_REQUIRED", "error": "Valid Access PIN required"},
            status_code=401,
        )

    response = await call_next(request)
    if query_valid:
        response.set_cookie(
            key="vexzha_pin",
            value=ACCESS_PIN,
            httponly=True,
            samesite="lax",
            max_age=86400,
        )
    return response


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "vexzha-companion",
        "version": APP_VERSION,
        "mode": MODE,
        "pin_required": bool(ACCESS_PIN),
    }


@app.get("/api/network")
def api_network() -> dict[str, Any]:
    return {
        "ok": True,
        "mode": MODE,
        "host": HOST,
        "port": PORT,
        "pin_required": bool(ACCESS_PIN),
        "runtime": _load_safe_runtime(),
    }


@app.get("/api/waguri/status")
def waguri_status() -> dict[str, Any]:
    try:
        with urllib.request.urlopen(f"{DEFAULT_WAGURI_URL}/health", timeout=3) as r:
            return {"ok": True, "url": DEFAULT_WAGURI_URL, "health": json.loads(r.read().decode("utf-8"))}
    except Exception as exc:
        return {"ok": False, "url": DEFAULT_WAGURI_URL, "error": str(exc)}


@app.post("/api/extract")
async def api_extract(request: Request) -> dict[str, Any]:
    body = await request.json()
    url = str(body.get("url") or "").strip()
    allow_adult = bool(body.get("allow_adult"))
    if not url:
        raise HTTPException(status_code=400, detail="url is required")

    meta = classify_url(url)
    if meta["is_adult"] and not allow_adult:
        return {"ok": False, "code": "ADULT_GATE_REQUIRED", "isAdult": True, "error": "Adult domain requires allow_adult=true"}

    cookies = COOKIE_FILE if COOKIE_FILE.is_file() else None
    if meta["preferred_engine"] == "gallery-dl":
        res = await asyncio.to_thread(extract_with_gallery_dl, url, cookies)
        if not res.get("ok"):
            res = await asyncio.to_thread(extract_with_ytdlp, url, cookies)
    else:
        res = await asyncio.to_thread(extract_with_ytdlp, url, cookies)
        if not res.get("ok"):
            res = await asyncio.to_thread(extract_with_gallery_dl, url, cookies)

    if not res.get("ok"):
        wag = await asyncio.to_thread(relay_waguri, url, DEFAULT_WAGURI_URL)
        if wag.get("ok"):
            recovered = _recover_media_from_waguri_html(wag.get("html") or "", wag.get("final_url") or url)
            if recovered:
                return recovered
            res["waguri_hint"] = wag.get("final_url") or url
    return res


@app.get("/api/proxy")
async def api_proxy(url: str, referer: str = "", request: Request = None) -> Response:
    if not url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="Valid http/https URL required")
    headers = {"User-Agent": "Mozilla/5.0"}
    if referer:
        headers["Referer"] = referer
    if request and request.headers.get("range"):
        headers["Range"] = request.headers["range"]
    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read(6 * 1024 * 1024)
            ctype = resp.headers.get("Content-Type", "application/octet-stream")
            out_headers: dict[str, str] = {
                "Accept-Ranges": resp.headers.get("Accept-Ranges") or "bytes",
            }
            if resp.headers.get("Content-Range"):
                out_headers["Content-Range"] = resp.headers["Content-Range"]
            if resp.headers.get("Content-Length"):
                out_headers["Content-Length"] = resp.headers["Content-Length"]
            return Response(content=data, status_code=resp.status, media_type=ctype, headers=out_headers)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


def _unique_dest_path(base_dir: Path, filename: str) -> Path:
    candidate = base_dir / filename
    if not candidate.exists():
        return candidate
    stem = candidate.stem
    suffix = candidate.suffix
    idx = 2
    while True:
        cand = base_dir / f"{stem} ({idx}){suffix}"
        if not cand.exists():
            return cand
        idx += 1


def _run_download(task_id: str, url: str, dest: Path, meta: dict[str, Any]) -> None:
    tmp_dest = dest.with_name(f".{dest.name}.{task_id[:8]}.tmp")
    try:
        req_headers = {"User-Agent": "Mozilla/5.0"}
        raw_hdrs = meta.get("headers")
        if isinstance(raw_hdrs, dict):
            for k, v in raw_hdrs.items():
                if isinstance(k, str) and isinstance(v, str) and k.strip():
                    req_headers[k.strip()] = v.replace("\r", "").replace("\n", "")
        if meta.get("referer") and "Referer" not in req_headers and "referer" not in req_headers:
            req_headers["Referer"] = str(meta["referer"])
        req = urllib.request.Request(url, headers=req_headers)
        with urllib.request.urlopen(req, timeout=30) as resp:
            total = int(resp.headers.get("Content-Length") or 0)
            loaded = 0
            t0 = time.time()
            with tmp_dest.open("wb") as fp:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    fp.write(chunk)
                    loaded += len(chunk)
                    elapsed = max(0.1, time.time() - t0)
                    pct = round((loaded / total) * 100, 1) if total else 50.0
                    tasks[task_id].update({
                        "status": "downloading",
                        "progress": pct,
                        "loaded": loaded,
                        "total": total,
                        "speed": f"{round(loaded / elapsed / 1024, 1)} KB/s",
                    })
        os.replace(tmp_dest, dest)
        tasks[task_id].update({"status": "done", "progress": 100.0, "filepath": str(dest), "filename": dest.name})
        history_db.upsert_task({
            "task_id": task_id,
            "url": meta.get("sourceUrl", url),
            "title": meta.get("title", dest.name),
            "platform": meta.get("platform", "companion"),
            "filename": dest.name,
            "filepath": str(dest),
            "filesize": dest.stat().st_size,
            "status": "done",
            "is_adult": meta.get("isAdult", False),
        })
    except Exception as exc:
        try:
            if tmp_dest.exists():
                tmp_dest.unlink()
        except Exception:
            pass
        tasks[task_id].update({"status": "error", "error": str(exc)})


@app.post("/api/download")
async def api_download(request: Request) -> dict[str, Any]:
    body = await request.json()
    url = str(body.get("url") or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="url is required")
    task_id = str(uuid.uuid4())
    ext = sanitize_filename(str(body.get("ext") or "mp4"), "mp4")
    filename = sanitize_filename(str(body.get("title") or f"vexzha_{task_id[:8]}"), "vexzha") + f".{ext}"
    dest = _unique_dest_path(DOWNLOADS_DIR, filename)
    tasks[task_id] = {"task_id": task_id, "status": "downloading", "progress": 0.0, "filename": dest.name}
    threading.Thread(target=_run_download, args=(task_id, url, dest, body), daemon=True).start()
    return {"ok": True, "task_id": task_id, "status": "downloading", "filename": dest.name}


@app.get("/api/status/{task_id}")
def api_status(task_id: str) -> dict[str, Any]:
    if task_id not in tasks:
        raise HTTPException(status_code=404, detail="task not found")
    return tasks[task_id]


@app.get("/api/stream/{task_id}")
async def api_stream(task_id: str) -> StreamingResponse:
    if task_id not in tasks:
        raise HTTPException(status_code=404, detail="task not found")

    async def gen():
        while True:
            state = tasks.get(task_id)
            if not state:
                break
            yield f"data: {json.dumps(state)}\n\n"
            if state.get("status") in ("done", "error"):
                break
            await asyncio.sleep(0.4)

    return StreamingResponse(gen(), media_type="text/event-stream")


@app.get("/api/file/{task_id}")
def api_file(task_id: str) -> FileResponse:
    t = tasks.get(task_id)
    if not t or not t.get("filepath"):
        raise HTTPException(status_code=404, detail="file not ready")
    path = Path(t["filepath"]).resolve()
    if DOWNLOADS_DIR.resolve() not in path.parents or not path.is_file():
        raise HTTPException(status_code=403, detail="invalid file path")
    return FileResponse(path, filename=path.name)


@app.post("/api/cookies")
async def api_cookies(request: Request) -> dict[str, Any]:
    raw = (await request.body()).decode("utf-8", errors="replace")
    COOKIE_FILE.write_text(raw, encoding="utf-8")
    return {"ok": True, "bytes": len(raw)}


@app.get("/api/history")
def api_history(include_adult: bool = False, limit: int = 50) -> dict[str, Any]:
    return {"items": history_db.list_history(include_adult=include_adult, limit=limit)}


@app.get("/api/browse")
def api_browse(platform: str = "wallhaven", q: str = "", limit: int = 12) -> dict[str, Any]:
    try:
        if platform == "danbooru":
            url = f"https://danbooru.donmai.us/posts.json?limit={min(24, limit)}&tags={urllib.request.quote(q or 'rating:general')}"
        else:
            url = f"https://wallhaven.cc/api/v1/search?q={urllib.request.quote(q)}&purity=100"
        req = urllib.request.Request(url, headers={"User-Agent": "VexzhaCompanion/0.2"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            return {"ok": True, "platform": platform, "data": json.loads(resp.read().decode("utf-8"))}
    except Exception as exc:
        return {"ok": False, "platform": platform, "error": str(exc)}


@app.get("/")
def serve_root() -> FileResponse:
    return _serve_file(_resolve_static_file(PUBLIC_DIR, "index.html"))


@app.get("/{subpath:path}")
def serve_public_asset(subpath: str) -> FileResponse:
    if subpath.startswith("api/") or subpath == "api" or subpath == "health":
        raise HTTPException(status_code=404, detail="Not found")
    rel = "favicon.svg" if subpath == "favicon.ico" else subpath
    return _serve_file(_resolve_static_file(PUBLIC_DIR, rel))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
