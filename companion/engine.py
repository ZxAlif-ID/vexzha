"""Vexzha Companion Engine: yt-dlp, gallery-dl, Cloak-Waguri relay, and SQLite history."""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

DEFAULT_DATA_DIR = Path(os.environ.get("VEXZHA_DATA_DIR") or (Path.home() / ".vexzha"))
DEFAULT_WAGURI_URL = os.environ.get("VEXZHA_WAGURI_URL", "http://127.0.0.1:8877").rstrip("/")

ADULT_DOMAINS = {
    "pornhub.com",
    "xvideos.com",
    "xhamster.com",
    "redtube.com",
    "spankbang.com",
    "xnxx.com",
    "eporner.com",
    "thisvid.com",
    "nhentai.net",
    "rule34.xxx",
    "coomer.su",
}

GALLERY_DOMAINS = {
    "pinterest.com",
    "pin.it",
    "pixiv.net",
    "danbooru.donmai.us",
    "gelbooru.com",
    "konachan.com",
    "yande.re",
    "wallhaven.cc",
    "e621.net",
    "artstation.com",
    "deviantart.com",
    "mangadex.org",
    "kemono.su",
    "coomer.su",
    "nhentai.net",
    "imgur.com",
}


def sanitize_filename(name: str, fallback: str = "vexzha_media") -> str:
    """Sanitize filename against path traversal and OS reserved characters."""
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", "", str(name or ""))
    cleaned = re.sub(r"\.\.+", "_", cleaned)
    cleaned = re.sub(r'[<>:"/\\|?*]+', "_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned).strip(" ._")
    if not cleaned or cleaned.upper() in {"CON", "PRN", "AUX", "NUL"}:
        return fallback
    return cleaned[:96]


def classify_url(url: str) -> dict[str, Any]:
    """Return host, preferred engine, and adult flag for a URL."""
    try:
        host = (urlparse(url).hostname or "").lower()
        for prefix in ("www.", "m.", "mobile."):
            if host.startswith(prefix):
                host = host[len(prefix):]
    except Exception:
        host = ""

    is_adult = any(host == d or host.endswith("." + d) for d in ADULT_DOMAINS)
    is_gallery = any(host == d or host.endswith("." + d) for d in GALLERY_DOMAINS)
    return {
        "host": host or "unknown",
        "is_adult": is_adult,
        "preferred_engine": "gallery-dl" if is_gallery else "yt-dlp",
    }


def parse_netscape_cookies(raw_text: str) -> dict[str, str]:
    """Parse Netscape cookies.txt into a per-domain cookie header map."""
    jar: dict[str, list[str]] = {}
    for line in str(raw_text or "").splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) >= 7:
            domain = parts[0].lstrip(".").lower()
            jar.setdefault(domain, []).append(f"{parts[5]}={parts[6]}")
    return {d: "; ".join(pairs) for d, pairs in jar.items()}


def build_waguri_payload(url: str, mode: str = "auto", force_refresh: bool = False) -> dict[str, Any]:
    """Build payload for Cloak-Waguri POST /pipeline/run."""
    return {
        "url": url,
        "mode": mode,
        "capture_content": True,
        "force_refresh": bool(force_refresh),
    }


def relay_waguri(url: str, waguri_url: str = DEFAULT_WAGURI_URL, timeout: int = 120) -> dict[str, Any]:
    """Send challenge URL to local Cloak-Waguri sidecar (120s Cloudflare floor)."""
    payload = json.dumps(build_waguri_payload(url)).encode("utf-8")
    req = urllib.request.Request(
        f"{waguri_url.rstrip('/')}/pipeline/run",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=max(timeout, 120)) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        return {"ok": False, "error": str(exc)}


class HistoryStore:
    """Lightweight SQLite history & task persistence."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with contextlib.closing(self._connect()) as conn, conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT UNIQUE NOT NULL,
                    url TEXT NOT NULL,
                    title TEXT,
                    platform TEXT,
                    filename TEXT,
                    filepath TEXT,
                    filesize INTEGER DEFAULT 0,
                    status TEXT DEFAULT 'pending',
                    is_adult INTEGER DEFAULT 0,
                    created_at REAL NOT NULL
                )
                """
            )

    def upsert_task(self, entry: dict[str, Any]) -> None:
        with contextlib.closing(self._connect()) as conn, conn:
            conn.execute(
                """
                INSERT INTO history (task_id, url, title, platform, filename, filepath, filesize, status, is_adult, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(task_id) DO UPDATE SET
                    title=excluded.title,
                    filename=excluded.filename,
                    filepath=excluded.filepath,
                    filesize=excluded.filesize,
                    status=excluded.status
                """,
                (
                    entry["task_id"],
                    entry["url"],
                    entry.get("title", ""),
                    entry.get("platform", ""),
                    entry.get("filename", ""),
                    entry.get("filepath", ""),
                    int(entry.get("filesize") or 0),
                    entry.get("status", "pending"),
                    1 if entry.get("is_adult") else 0,
                    float(entry.get("created_at") or time.time()),
                ),
            )

    def list_history(self, include_adult: bool = False, limit: int = 50) -> list[dict[str, Any]]:
        query = "SELECT * FROM history"
        if not include_adult:
            query += " WHERE is_adult = 0"
        query += " ORDER BY created_at DESC LIMIT ?"
        with contextlib.closing(self._connect()) as conn:
            rows = conn.execute(query, (int(limit),)).fetchall()
            return [dict(r) for r in rows]


def extract_with_ytdlp(url: str, cookie_file: Path | None = None) -> dict[str, Any]:
    """Extract metadata via yt-dlp Python API when installed."""
    try:
        import yt_dlp  # type: ignore
    except ImportError:
        return {"ok": False, "error": "yt-dlp not installed in Companion environment"}

    ydl_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": "in_playlist",
    }
    if cookie_file and cookie_file.is_file():
        ydl_opts["cookiefile"] = str(cookie_file)

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
        formats = []
        for f in (info.get("formats") or []):
            if not f.get("url"):
                continue
            formats.append(
                {
                    "id": str(f.get("format_id", len(formats))),
                    "label": f.get("format_note") or f.get("resolution") or str(f.get("ext", "mp4")),
                    "ext": f.get("ext", "mp4"),
                    "quality": f.get("resolution") or str(f.get("height") or "best"),
                    "filesize": int(f.get("filesize") or f.get("filesize_approx") or 0),
                    "url": f["url"],
                    "hasVideo": f.get("vcodec") != "none",
                    "hasAudio": f.get("acodec") != "none",
                }
            )
        return {
            "ok": True,
            "engine": "companion_ytdlp",
            "platform": info.get("extractor_key") or "yt-dlp",
            "platformKey": (info.get("extractor") or "generic").lower(),
            "contentType": "playlist" if info.get("entries") else "video",
            "isAdult": bool(info.get("age_limit", 0) >= 18),
            "title": info.get("title") or "Media",
            "author": info.get("uploader") or "",
            "thumbnail": info.get("thumbnail") or "",
            "duration": int(info.get("duration") or 0),
            "formats": formats,
            "items": [],
            "sourceUrl": url,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def extract_with_gallery_dl(url: str, cookie_file: Path | None = None) -> dict[str, Any]:
    """Extract gallery URLs via gallery-dl CLI when installed."""
    bin_path = shutil.which("gallery-dl")
    if not bin_path:
        return {"ok": False, "error": "gallery-dl binary not found in PATH"}

    cmd = [bin_path, "--dump-json", url]
    if cookie_file and cookie_file.is_file():
        cmd.extend(["--cookies", str(cookie_file)])

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120, check=False)
        if proc.returncode != 0:
            return {"ok": False, "error": proc.stderr.strip() or f"gallery-dl exit {proc.returncode}"}

        items = []
        formats = []
        for line in proc.stdout.splitlines():
            line = line.strip()
            if not line.startswith("["):
                continue
            row = json.loads(line)
            if isinstance(row, list) and len(row) >= 2 and isinstance(row[1], str) and row[1].startswith("http"):
                media_url = row[1]
                ext = media_url.split("?")[0].rsplit(".", 1)[-1].lower()[:5] or "jpg"
                items.append({"index": len(items), "type": "image", "url": media_url, "thumbnail": media_url, "ext": ext})
                formats.append({"id": f"gdl_{len(formats)}", "label": f"Item {len(formats) + 1}", "ext": ext, "quality": "Original", "url": media_url, "hasVideo": False, "hasAudio": False})
        if not formats:
            return {"ok": False, "error": "gallery-dl returned no media URLs"}
        return {
            "ok": True,
            "engine": "companion_gallery_dl",
            "platform": classify_url(url)["host"],
            "platformKey": "gallery",
            "contentType": "carousel" if len(items) > 1 else "image",
            "title": f"Gallery ({len(items)} items)",
            "items": items,
            "formats": formats,
            "sourceUrl": url,
        }
    except (subprocess.TimeoutExpired, OSError, json.JSONDecodeError) as exc:
        return {"ok": False, "error": str(exc)}
