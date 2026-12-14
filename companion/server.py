"""Vexzha Optional Companion FastAPI Server (yt-dlp + gallery-dl + SSE + Cloak-Waguri)."""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

from engine import (
    DEFAULT_DATA_DIR,
    DEFAULT_WAGURI_URL,
    HistoryStore,
    classify_url,
    extract_with_gallery_dl,
    extract_with_ytdlp,
    relay_waguri,
    sanitize_filename,
)

PORT = int(os.environ.get("VEXZHA_PORT", "9090"))
HOST = os.environ.get("VEXZHA_HOST", "0.0.0.0")
DATA_DIR = DEFAULT_DATA_DIR
DOWNLOADS_DIR = DATA_DIR / "downloads"
COOKIE_FILE = DATA_DIR / "cookies.txt"
DOWNLOADS_DIR.mkdir(parents=True, exist_ok=True)

history_db = HistoryStore(DATA_DIR / "vexzha.db")
tasks: dict[str, dict[str, Any]] = {}

app = FastAPI(title="Vexzha Companion", version="0.1.0-alpha.1")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "vexzha-companion", "version": "0.1.0-alpha.1"}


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
            res["waguri_hint"] = wag.get("final_url") or url
    return res


def _run_download(task_id: str, url: str, dest: Path, meta: dict[str, Any]) -> None:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            total = int(resp.headers.get("Content-Length") or 0)
            loaded = 0
            t0 = time.time()
            with dest.open("wb") as fp:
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
        tasks[task_id].update({"status": "done", "progress": 100.0, "filepath": str(dest)})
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
    dest = DOWNLOADS_DIR / filename
    tasks[task_id] = {"task_id": task_id, "status": "downloading", "progress": 0.0, "filename": filename}
    threading.Thread(target=_run_download, args=(task_id, url, dest, body), daemon=True).start()
    return {"ok": True, "task_id": task_id, "status": "downloading", "filename": filename}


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
        req = urllib.request.Request(url, headers={"User-Agent": "VexzhaCompanion/0.1"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            return {"ok": True, "platform": platform, "data": json.loads(resp.read().decode("utf-8"))}
    except Exception as exc:
        return {"ok": False, "platform": platform, "error": str(exc)}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT)
