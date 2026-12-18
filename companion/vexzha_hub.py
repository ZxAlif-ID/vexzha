"""Vexzha Hub — FileHub-style Nebula Interactive CLI for LAN, USB Cable & Cloudflare Access."""

from __future__ import annotations

import argparse
import collections
import html
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from typing import Any, Callable, Deque

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

try:
    from rich import box
    from rich.console import Console
    from rich.markup import escape as rich_escape
    from rich.panel import Panel
    from rich.table import Table
    from rich.text import Text

    HAS_RICH = True
except ImportError:
    HAS_RICH = False

    def rich_escape(value: str) -> str:  # type: ignore[misc]
        return str(value)


COMPANION_DIR = Path(__file__).resolve().parent
REPO_ROOT = COMPANION_DIR.parent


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


VERSION = _load_package_version()
DEFAULT_PORT = 9090
VALID_MODES = ("local", "cable", "lan", "cloudflare", "hybrid")
DATA_DIR = Path(os.environ.get("VEXZHA_DATA_DIR") or (Path.home() / ".vexzha"))
LOGS_DIR = DATA_DIR / "logs"
CONFIG_FILE = DATA_DIR / "hub-config.json"
RUNTIME_FILE = DATA_DIR / "runtime.json"
TELEGRAM_FILE = DATA_DIR / "telegram.json"

THEME = {
    "cyan": "#38BDF8",
    "violet": "#A78BFA",
    "emerald": "#34D399",
    "amber": "#FBBF24",
    "rose": "#FB7185",
    "slate": "#64748B",
    "muted": "#94A3B8",
    "white": "#F8FAFC",
}

VIRTUAL_ADAPTER_KEYWORDS = (
    "wsl",
    "hyper-v",
    "vethernet",
    "wireguard",
    "tailscale",
    "zerotier",
    "clash",
    "sing-box",
    "mihomo",
    "outline",
    "tun",
    "tap",
    "virtualbox",
    "vmware",
    "docker",
    "loopback",
    "npcap",
    "hamachi",
    "radmin",
)
USB_TETHER_KEYWORDS = ("rndis", "remote ndis", "usb", "tether", "android", "apple mobile")
WIFI_KEYWORDS = ("wi-fi", "wifi", "wlan", "wireless")

BANNER_LINES = [
    r" _   _ _____ __   __ _____ _   _   ___    _   _ _   _ ____  ",
    r"| | | | ____|\ \ / /|__  /| | | | / _ \  | | | | | | | __ ) ",
    r"| | | |  _|   \ V /   / / | |_| |/ /_\ \ | |_| | | | |  _ \ ",
    r" \ \_/ | |___ / . \  / /_ |  _  ||  _  | |  _  | |_| | |_) |",
    r"  \___/|_____/_/ \_\/____||_| |_||_| |_| |_| |_|\___/|____/ ",
]


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def read_json_safe(path: Path, fallback: dict[str, Any] | None = None) -> dict[str, Any]:
    default = dict(fallback or {})
    if not path.is_file():
        return default
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else default
    except Exception:
        return default


def load_hub_config() -> dict[str, Any]:
    cfg = {
        "mode": "lan",
        "port": DEFAULT_PORT,
        "access_pin": "",
        "waguri_url": os.environ.get("VEXZHA_WAGURI_URL", "http://127.0.0.1:8877").rstrip("/"),
    }
    cfg.update(read_json_safe(CONFIG_FILE))
    if cfg.get("mode") not in VALID_MODES:
        cfg["mode"] = "lan"
    return cfg


def save_hub_config(partial: dict[str, Any]) -> dict[str, Any]:
    cfg = load_hub_config()
    cfg.update(partial)
    atomic_write_json(CONFIG_FILE, cfg)
    return cfg


def generate_access_pin(length: int = 6) -> str:
    return "".join(secrets.choice("0123456789") for _ in range(max(4, length)))


def rotate_log_if_needed(log_path: Path, max_bytes: int = 5 * 1024 * 1024, keep: int = 3) -> bool:
    """Rotate log_path when file size reaches max_bytes. Returns True if rotated."""
    if not log_path.exists() or log_path.stat().st_size < max_bytes:
        return False
    for idx in range(keep, 0, -1):
        older = log_path.with_name(f"{log_path.name}.{idx}")
        if idx == keep and older.exists():
            older.unlink(missing_ok=True)
        prev = log_path if idx == 1 else log_path.with_name(f"{log_path.name}.{idx - 1}")
        if prev.exists():
            prev.replace(older)
    return True


def parse_excluded_port_ranges(output: str) -> list[tuple[int, int]]:
    """Parse `netsh interface ipv4 show excludedportrange protocol=tcp` spans."""
    ranges: list[tuple[int, int]] = []
    for line in str(output or "").splitlines():
        m = re.match(r"^\s*(\d+)\s+(\d+)(?:\s+\*)?\s*$", line)
        if m:
            start, end = int(m.group(1)), int(m.group(2))
            if start <= end:
                ranges.append((start, end))
    return ranges


def check_excluded_port(port: int) -> tuple[bool, tuple[int, int] | None]:
    if os.name != "nt":
        return False, None
    try:
        proc = subprocess.run(
            ["netsh", "interface", "ipv4", "show", "excludedportrange", "protocol=tcp"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
            check=False,
        )
        for start, end in parse_excluded_port_ranges(proc.stdout):
            if start <= port <= end:
                return True, (start, end)
    except Exception:
        pass
    return False, None


def find_listening_pids(port: int) -> list[dict[str, Any]]:
    """Inspect active TCP listeners bound on `port` without touching system internals."""
    found: dict[int, dict[str, Any]] = {}
    try:
        proc = subprocess.run(
            ["netstat", "-ano", "-p", "tcp"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
            check=False,
        )
        for line in proc.stdout.splitlines():
            parts = line.split()
            if len(parts) < 5 or parts[0].upper() != "TCP":
                continue
            local_addr, state, pid_raw = parts[1], parts[3].upper(), parts[4]
            if "LISTEN" not in state or not pid_raw.isdigit():
                continue
            if ":" not in local_addr:
                continue
            p_str = local_addr.rsplit(":", 1)[-1]
            if p_str.isdigit() and int(p_str) == port:
                pid = int(pid_raw)
                found[pid] = {"pid": pid, "local": local_addr, "name": _lookup_process_name(pid)}
    except Exception:
        pass
    return list(found.values())


def _lookup_process_name(pid: int) -> str:
    if pid <= 4:
        return "System"
    if os.name != "nt":
        return f"pid:{pid}"
    try:
        proc = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=4,
            check=False,
        )
        line = proc.stdout.strip().splitlines()[0] if proc.stdout.strip() else ""
        if line.startswith('"'):
            return line.split('","')[0].strip('"')
    except Exception:
        pass
    return "unknown"


def is_pid_alive(pid: int) -> bool:
    if not pid or pid <= 0:
        return False
    if os.name == "nt":
        try:
            proc = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=4,
                check=False,
            )
            return f'"{pid}"' in proc.stdout or f",{pid}," in proc.stdout.replace('"', "")
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def terminate_pid_graceful(pid: int, timeout: float = 5.0) -> bool:
    """Terminate a process tree gracefully, then force-kill if still alive. Hard-blocks PID <= 4."""
    if int(pid) <= 4:
        raise ValueError(f"Refusing to terminate protected system PID {pid}")
    if os.name != "nt":
        try:
            os.kill(int(pid), 15)
        except OSError:
            return False
        deadline = time.time() + timeout
        while time.time() < deadline:
            if not is_pid_alive(pid):
                return True
            time.sleep(0.15)
        try:
            os.kill(int(pid), 9)
        except OSError:
            pass
        return True

    subprocess.run(["taskkill", "/PID", str(pid), "/T"], capture_output=True, text=True, check=False)
    deadline = time.time() + timeout
    while time.time() < deadline:
        if not is_pid_alive(pid):
            return True
        time.sleep(0.2)
    subprocess.run(["taskkill", "/PID", str(pid), "/F", "/T"], capture_output=True, text=True, check=False)
    return not is_pid_alive(pid)


def classify_interfaces_from_ipconfig(output: str) -> list[dict[str, Any]]:
    """Parse Windows `ipconfig` output and tag physical transports while filtering virtual VPN/WSL adapters."""
    results: list[dict[str, Any]] = []
    current_name = ""
    current_disconnected = False
    ipv4_list: list[str] = []

    def flush() -> None:
        if not current_name or current_disconnected or not ipv4_list:
            return
        low = current_name.lower()
        is_virtual = any(k in low for k in VIRTUAL_ADAPTER_KEYWORDS)
        for ip in ipv4_list:
            try:
                addr = ipaddress.IPv4Address(ip)
            except ipaddress.AddressValueError:
                continue
            if addr.is_loopback:
                continue
            if is_virtual:
                kind = "virtual"
            elif ip.startswith("169.254."):
                kind = "direct_cable"
            elif any(k in low for k in USB_TETHER_KEYWORDS):
                kind = "usb_tether"
            elif any(k in low for k in WIFI_KEYWORDS):
                kind = "wifi"
            else:
                kind = "ethernet"
            results.append({
                "adapter": current_name,
                "ip": ip,
                "kind": kind,
                "virtual": is_virtual,
            })

    for line in str(output or "").splitlines():
        if line and not line[0].isspace() and line.rstrip().endswith(":"):
            flush()
            current_name = line.rstrip()[:-1].strip()
            current_disconnected = False
            ipv4_list = []
            continue
        if not current_name:
            continue
        low_line = line.lower()
        if "media disconnected" in low_line:
            current_disconnected = True
        if "ipv4" in low_line or "ip address" in low_line:
            m = re.search(r"(\d{1,3}(?:\.\d{1,3}){3})", line)
            if m:
                ipv4_list.append(m.group(1))
    flush()

    priority = {"wifi": 0, "ethernet": 1, "usb_tether": 2, "direct_cable": 3, "virtual": 9}
    results.sort(key=lambda item: priority.get(item["kind"], 5))
    return results


def discover_network_interfaces(include_virtual: bool = False) -> list[dict[str, Any]]:
    """Discover active host IPv4 addresses categorized by transport."""
    items: list[dict[str, Any]] = []
    if os.name == "nt":
        try:
            proc = subprocess.run(
                ["ipconfig"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
                check=False,
            )
            items = classify_interfaces_from_ipconfig(proc.stdout)
        except Exception:
            items = []

    if not items:
        seen: set[str] = set()
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.connect(("8.8.8.8", 80))
                ip = sock.getsockname()[0]
                if ip and not ip.startswith("127."):
                    seen.add(ip)
                    items.append({"adapter": "primary", "ip": ip, "kind": "wifi", "virtual": False})
        except OSError:
            pass
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                ip = info[4][0]
                if ip and not ip.startswith("127.") and ip not in seen:
                    seen.add(ip)
                    kind = "direct_cable" if ip.startswith("169.254.") else "ethernet"
                    items.append({"adapter": "host", "ip": ip, "kind": kind, "virtual": False})
        except OSError:
            pass

    if not include_virtual:
        return [i for i in items if not i.get("virtual")]
    return items


def resolve_adb_binary() -> str | None:
    env_path = os.environ.get("VEXZHA_ADB_PATH", "").strip()
    if env_path and Path(env_path).is_file():
        return env_path
    bundled = REPO_ROOT / "tools" / "adb.exe"
    if bundled.is_file():
        return str(bundled)
    which_adb = shutil.which("adb")
    if which_adb:
        return which_adb
    local_app = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app:
        sdk_adb = Path(local_app) / "Android" / "Sdk" / "platform-tools" / "adb.exe"
        if sdk_adb.is_file():
            return str(sdk_adb)
    return None


def resolve_cloudflared_binary() -> str | None:
    env_path = os.environ.get("VEXZHA_CLOUDFLARED_PATH", "").strip()
    if env_path and Path(env_path).is_file():
        return env_path
    bundled = REPO_ROOT / "tools" / "cloudflared.exe"
    if bundled.is_file():
        return str(bundled)
    which_cf = shutil.which("cloudflared")
    if which_cf:
        return which_cf
    if os.name == "nt":
        for root_env in ("ProgramFiles(x86)", "ProgramFiles"):
            base = os.environ.get(root_env, "").strip()
            if base:
                cand = Path(base) / "cloudflared" / "cloudflared.exe"
                if cand.is_file():
                    return str(cand)
    return None


def adb_reverse(port: int, serial: str | None = None, remove: bool = False) -> dict[str, Any]:
    adb = resolve_adb_binary()
    if not adb:
        return {"ok": False, "error": "adb binary not found in VEXZHA_ADB_PATH, tools/, PATH, or Android SDK"}
    cmd = [adb]
    if serial:
        cmd.extend(["-s", serial])
    if remove:
        cmd.extend(["reverse", "--remove", f"tcp:{port}"])
    else:
        cmd.extend(["reverse", f"tcp:{port}", f"tcp:{port}"])
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=8, check=False)
        ok = proc.returncode == 0
        return {
            "ok": ok,
            "cmd": " ".join(cmd),
            "stdout": proc.stdout.strip(),
            "error": "" if ok else (proc.stderr.strip() or proc.stdout.strip() or f"adb exit {proc.returncode}"),
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def probe_companion_health(port: int, host: str = "127.0.0.1") -> dict[str, Any] | None:
    try:
        with urllib.request.urlopen(f"http://{host}:{port}/health", timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            if isinstance(data, dict) and data.get("service") == "vexzha-companion":
                return data
    except Exception:
        pass
    return None


def probe_waguri_health(waguri_url: str) -> dict[str, Any]:
    try:
        with urllib.request.urlopen(f"{waguri_url.rstrip('/')}/health", timeout=1.8) as resp:
            return {"ok": True, "url": waguri_url, "data": json.loads(resp.read().decode("utf-8", errors="replace"))}
    except Exception as exc:
        return {"ok": False, "url": waguri_url, "error": str(exc)}


class StreamingProcess:
    """Non-blocking subprocess wrapper draining stdout/stderr on a background thread."""

    def __init__(self, cmd: list[str], env: dict[str, str] | None = None, ready_pattern: str | None = None) -> None:
        self.cmd = cmd
        self.env = env
        self.ready_re = re.compile(ready_pattern) if ready_pattern else None
        self.recent_logs: Deque[str] = collections.deque(maxlen=80)
        self.matched_value: str | None = None
        self._ready = threading.Event()
        self._proc: subprocess.Popen[str] | None = None

    def start(self) -> None:
        self._proc = subprocess.Popen(
            self.cmd,
            env=self.env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        threading.Thread(target=self._drain, daemon=True).start()

    @property
    def pid(self) -> int | None:
        return self._proc.pid if self._proc else None

    def wait_ready(self, timeout: float = 20.0) -> str | None:
        self._ready.wait(timeout=timeout)
        return self.matched_value

    def _drain(self) -> None:
        if not self._proc or not self._proc.stdout:
            return
        for line in self._proc.stdout:
            s = line.rstrip("\r\n")
            if not s:
                continue
            self.recent_logs.append(s)
            if self.ready_re and not self._ready.is_set():
                m = self.ready_re.search(s)
                if m:
                    self.matched_value = m.group(0)
                    self._ready.set()

    def stop(self) -> None:
        if not self._proc or self._proc.poll() is not None:
            return
        try:
            self._proc.terminate()
            self._proc.wait(timeout=5)
        except Exception:
            try:
                self._proc.kill()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Pure-Python ISO/IEC 18004 Byte-Mode QR Generator (Versions 1..6, ECC Level L)
# ---------------------------------------------------------------------------

_QR_SPECS = {
    # version: (total_data_cw, ec_cw_per_block, num_blocks, align_coords)
    1: (19, 7, 1, []),
    2: (34, 10, 1, [6, 18]),
    3: (55, 15, 1, [6, 22]),
    4: (80, 20, 1, [6, 26]),
    5: (108, 26, 1, [6, 30]),
    6: (136, 18, 2, [6, 34]),
}

_GF_EXP = [0] * 512
_GF_LOG = [0] * 256
_val = 1
for _i in range(255):
    _GF_EXP[_i] = _val
    _GF_LOG[_val] = _i
    _val <<= 1
    if _val & 0x100:
        _val ^= 0x11D
for _i in range(255, 512):
    _GF_EXP[_i] = _GF_EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    return 0 if a == 0 or b == 0 else _GF_EXP[_GF_LOG[a] + _GF_LOG[b]]


def _rs_generator(degree: int) -> list[int]:
    poly = [1]
    for i in range(degree):
        factor = [1, _GF_EXP[i]]
        nxt = [0] * (len(poly) + 1)
        for j, pv in enumerate(poly):
            nxt[j] ^= _gf_mul(pv, factor[0])
            nxt[j + 1] ^= _gf_mul(pv, factor[1])
        poly = nxt
    return poly


def _rs_remainder(data: list[int], ec_len: int) -> list[int]:
    gen = _rs_generator(ec_len)
    res = list(data) + [0] * ec_len
    for i in range(len(data)):
        coef = res[i]
        if coef != 0:
            for j in range(1, len(gen)):
                res[i + j] ^= _gf_mul(gen[j], coef)
    return res[len(data):]


def encode_qr_matrix(text: str) -> list[list[bool]]:
    """Encode UTF-8 text into a boolean QR matrix (True = dark module)."""
    payload = text.encode("utf-8")
    version = 0
    for v, (total_cw, _ec, _blocks, _align) in _QR_SPECS.items():
        if len(payload) <= total_cw - 2:
            version = v
            break
    if version == 0:
        raise ValueError(f"Payload too long ({len(payload)} bytes) for QR V1-V6 ECC-L")

    total_cw, ec_cw, num_blocks, align_coords = _QR_SPECS[version]
    bits: list[int] = []

    def push_bits(val: int, width: int) -> None:
        for shift in range(width - 1, -1, -1):
            bits.append((val >> shift) & 1)

    push_bits(0b0100, 4)  # Byte mode
    push_bits(len(payload), 8)
    for b in payload:
        push_bits(b, 8)
    max_bits = total_cw * 8
    term = min(4, max_bits - len(bits))
    bits.extend([0] * term)
    while len(bits) % 8 != 0:
        bits.append(0)
    data_cw = [
        sum(bits[i + k] << (7 - k) for k in range(8))
        for i in range(0, len(bits), 8)
    ]
    pad_bytes = (0xEC, 0x11)
    pad_idx = 0
    while len(data_cw) < total_cw:
        data_cw.append(pad_bytes[pad_idx % 2])
        pad_idx += 1

    blk_size = total_cw // num_blocks
    data_blocks = [data_cw[i * blk_size:(i + 1) * blk_size] for i in range(num_blocks)]
    ec_blocks = [_rs_remainder(b, ec_cw) for b in data_blocks]

    interleaved: list[int] = []
    for idx in range(blk_size):
        for blk in data_blocks:
            interleaved.append(blk[idx])
    for idx in range(ec_cw):
        for blk in ec_blocks:
            interleaved.append(blk[idx])

    stream_bits: list[int] = []
    for cw in interleaved:
        for shift in range(7, -1, -1):
            stream_bits.append((cw >> shift) & 1)
    remainder_bits = 0 if version == 1 else 7
    stream_bits.extend([0] * remainder_bits)

    size = 17 + 4 * version
    modules = [[False] * size for _ in range(size)]
    is_func = [[False] * size for _ in range(size)]

    def set_func(r: int, c: int, dark: bool) -> None:
        modules[r][c] = dark
        is_func[r][c] = True

    def place_finder(top: int, left: int) -> None:
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = top + dr, left + dc
                if 0 <= r < size and 0 <= c < size:
                    in_outer = 0 <= dr <= 6 and 0 <= dc <= 6
                    dark = in_outer and (
                        dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4)
                    )
                    set_func(r, c, dark)

    place_finder(0, 0)
    place_finder(0, size - 7)
    place_finder(size - 7, 0)

    for i in range(8, size - 8):
        set_func(6, i, i % 2 == 0)
        set_func(i, 6, i % 2 == 0)

    for ar in align_coords:
        for ac in align_coords:
            if is_func[ar][ac]:
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    set_func(ar + dr, ac + dc, max(abs(dr), abs(dc)) != 1)

    set_func(4 * version + 9, 8, True)

    for i in range(9):
        if i != 6:
            is_func[8][i] = True
            is_func[i][8] = True
    for i in range(8):
        is_func[8][size - 1 - i] = True
    for i in range(7):
        is_func[size - 1 - i][8] = True

    bit_idx = 0
    upward = True
    col = size - 1
    while col > 0:
        if col == 6:
            col -= 1
        rows = range(size - 1, -1, -1) if upward else range(size)
        for r in rows:
            for c in (col, col - 1):
                if not is_func[r][c]:
                    modules[r][c] = bool(stream_bits[bit_idx]) if bit_idx < len(stream_bits) else False
                    bit_idx += 1
        col -= 2
        upward = not upward

    def apply_mask_and_format(mask_id: int) -> list[list[bool]]:
        grid = [row[:] for row in modules]
        for r in range(size):
            for c in range(size):
                if is_func[r][c]:
                    continue
                if mask_id == 0:
                    inv = (r + c) % 2 == 0
                elif mask_id == 1:
                    inv = r % 2 == 0
                elif mask_id == 2:
                    inv = c % 3 == 0
                elif mask_id == 3:
                    inv = (r + c) % 3 == 0
                elif mask_id == 4:
                    inv = ((r // 2) + (c // 3)) % 2 == 0
                elif mask_id == 5:
                    inv = ((r * c) % 2 + (r * c) % 3) == 0
                elif mask_id == 6:
                    inv = (((r * c) % 2 + (r * c) % 3) % 2) == 0
                else:
                    inv = (((r + c) % 2 + (r * c) % 3) % 2) == 0
                if inv:
                    grid[r][c] = not grid[r][c]

        # ECC-L (01) + mask_id (3 bits), BCH(15,5) generator 0x537, XOR 0x5412
        data5 = (0b01 << 3) | mask_id
        rem = data5 << 10
        for s in range(14, 9, -1):
            if (rem >> s) & 1:
                rem ^= 0x537 << (s - 10)
        fmt = ((data5 << 10) | rem) ^ 0x5412

        for i in range(6):
            bit = bool((fmt >> i) & 1)
            grid[8][size - 1 - i] = bit
            grid[i][8] = bit
        for i in range(6, 8):
            bit = bool((fmt >> i) & 1)
            grid[8][size - 1 - i] = bit
        grid[7][8] = bool((fmt >> 6) & 1)
        grid[8][8] = bool((fmt >> 7) & 1)
        grid[8][7] = bool((fmt >> 8) & 1)
        for i in range(9, 15):
            bit = bool((fmt >> i) & 1)
            grid[8][14 - i] = bit
            grid[size - 15 + i][8] = bit
        return grid

    def penalty_score(grid: list[list[bool]]) -> int:
        score = 0
        for r in range(size):
            run = 1
            for c in range(1, size):
                if grid[r][c] == grid[r][c - 1]:
                    run += 1
                    if run == 5:
                        score += 3
                    elif run > 5:
                        score += 1
                else:
                    run = 1
        for c in range(size):
            run = 1
            for r in range(1, size):
                if grid[r][c] == grid[r - 1][c]:
                    run += 1
                    if run == 5:
                        score += 3
                    elif run > 5:
                        score += 1
                else:
                    run = 1
        for r in range(size - 1):
            for c in range(size - 1):
                if grid[r][c] == grid[r][c + 1] == grid[r + 1][c] == grid[r + 1][c + 1]:
                    score += 3
        dark_count = sum(1 for r in range(size) for c in range(size) if grid[r][c])
        pct = (dark_count * 100) / (size * size)
        score += int(abs(pct - 50) // 5) * 10
        return score

    best_grid = None
    best_score = 10**9
    for mid in range(8):
        cand = apply_mask_and_format(mid)
        sc = penalty_score(cand)
        if sc < best_score:
            best_score = sc
            best_grid = cand
    assert best_grid is not None
    return best_grid


def render_terminal_qr(payload: str, plain: bool = False, border: int = 2) -> list[str]:
    """Render high-contrast half-block Unicode QR lines (with 2-module quiet zone)."""
    matrix = encode_qr_matrix(payload)
    n = len(matrix)
    padded: list[list[bool]] = [[False] * (n + 2 * border) for _ in range(border)]
    for row in matrix:
        padded.append([False] * border + row + [False] * border)
    for _ in range(border):
        padded.append([False] * (n + 2 * border))

    lines: list[str] = []
    if plain:
        for row in padded:
            lines.append("".join("##" if cell else "  " for cell in row))
        return lines

    # Half-blocks: top/bottom pixel pairs with black-on-white assumptions -> dark module = '█'
    for r in range(0, len(padded), 2):
        top = padded[r]
        bot = padded[r + 1] if r + 1 < len(padded) else [False] * len(top)
        chars: list[str] = []
        for t, b in zip(top, bot):
            if t and b:
                chars.append("█")
            elif t and not b:
                chars.append("▀")
            elif not t and b:
                chars.append("▄")
            else:
                chars.append(" ")
        lines.append("".join(chars))
    return lines


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def encode_qr_png(payload: str, scale: int = 8, border: int = 2) -> bytes:
    """Encode payload into a zero-dependency 8-bit grayscale PNG QR image."""
    matrix = encode_qr_matrix(payload)
    mod_count = len(matrix)
    full_mods = mod_count + 2 * border
    dim = full_mods * scale

    light_px = bytes([0xFF] * scale)
    dark_px = bytes([0x00] * scale)
    blank_scan = b"\x00" + bytes([0xFF] * dim)

    rows = bytearray()
    for _ in range(border * scale):
        rows.extend(blank_scan)
    for row in matrix:
        scan = bytearray(b"\x00")
        scan.extend([0xFF] * (border * scale))
        for cell in row:
            scan.extend(dark_px if cell else light_px)
        scan.extend([0xFF] * (border * scale))
        for _ in range(scale):
            rows.extend(scan)
    for _ in range(border * scale):
        rows.extend(blank_scan)

    ihdr = struct.pack(">IIBBBBB", dim, dim, 8, 0, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=6)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


# ---------------------------------------------------------------------------
# Telegram Bot Push (PNG QR + HTTPS Inline Button Guard)
# ---------------------------------------------------------------------------


def _mask_secret(value: str) -> str:
    s = str(value or "").strip()
    if not s:
        return ""
    return f"***{s[-4:]}" if len(s) > 4 else "***"


def load_telegram_config(fallback_paths: list[Path] | None = None) -> dict[str, Any]:
    """Load Telegram config from ~/.vexzha/telegram.json with env and host fallbacks."""
    primary = read_json_safe(TELEGRAM_FILE)
    bot_token = str(primary.get("bot_token") or primary.get("telegram_bot_token") or "").strip()
    chat_id = str(primary.get("chat_id") or primary.get("telegram_chat_id") or "").strip()
    auto_push = bool(primary.get("auto_push", True))
    source = "vexzha" if (bot_token and chat_id) else "none"

    if not bot_token or not chat_id:
        env_tok = (
            os.environ.get("VEXZHA_TELEGRAM_BOT_TOKEN")
            or os.environ.get("TELEGRAM_BOT_TOKEN")
            or ""
        ).strip()
        env_cid = (
            os.environ.get("VEXZHA_TELEGRAM_CHAT_ID")
            or os.environ.get("TELEGRAM_CHAT_ID")
            or ""
        ).strip()
        if env_tok and env_cid:
            bot_token, chat_id, source = env_tok, env_cid, "env"

    if not bot_token or not chat_id:
        candidates = fallback_paths if fallback_paths is not None else [
            Path.home() / ".gemini" / "agysn-telegram.json",
            Path.home() / ".filehub" / "telegram.json",
            Path.home() / ".filehub" / "config.json",
        ]
        for path in candidates:
            try:
                if not path.is_file():
                    continue
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if not isinstance(data, dict):
                continue
            tok = str(data.get("bot_token") or data.get("telegram_bot_token") or data.get("token") or "").strip()
            cid = str(data.get("chat_id") or data.get("telegram_chat_id") or "").strip()
            if tok and cid:
                bot_token, chat_id, source = tok, cid, path.name
                break

    return {
        "bot_token": bot_token,
        "chat_id": chat_id,
        "auto_push": auto_push,
        "configured": bool(bot_token and chat_id),
        "source": source,
    }


def save_telegram_config(partial: dict[str, Any]) -> dict[str, Any]:
    cur = read_json_safe(TELEGRAM_FILE, {"bot_token": "", "chat_id": "", "auto_push": True})
    cur.update(partial)
    atomic_write_json(TELEGRAM_FILE, cur)
    return cur


def _build_multipart_body(fields: dict[str, str], files: dict[str, tuple[str, str, bytes]]) -> tuple[str, bytes]:
    boundary = f"----VexzhaBoundary{secrets.token_hex(8)}"
    body = bytearray()
    for name, value in fields.items():
        body.extend(f"--{boundary}\r\n".encode("utf-8"))
        body.extend(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode("utf-8"))
        body.extend(str(value).encode("utf-8"))
        body.extend(b"\r\n")
    for name, (filename, content_type, data) in files.items():
        body.extend(f"--{boundary}\r\n".encode("utf-8"))
        body.extend(
            f'Content-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'.encode("utf-8")
        )
        body.extend(f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"))
        body.extend(data)
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode("utf-8"))
    return f"multipart/form-data; boundary={boundary}", bytes(body)


def push_to_telegram(
    title: str,
    url: str,
    lines: list[str] | None = None,
    dry_run: bool = False,
    cfg_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Send Vexzha pairing URL and PNG QR code to Telegram Bot API."""
    cfg = cfg_override if cfg_override is not None else load_telegram_config()
    caption_parts = [f"<b>{html.escape(title)}</b>"]
    for line in (lines or []):
        if line:
            caption_parts.append(html.escape(line))
    caption_parts.append(f"<code>{html.escape(url)}</code>")
    caption = "\n".join(caption_parts)

    reply_markup = ""
    if url.lower().startswith("https://"):
        reply_markup = json.dumps({"inline_keyboard": [[{"text": "Open Vexzha", "url": url}]]})

    png_bytes = b""
    try:
        png_bytes = encode_qr_png(url, scale=8, border=2)
    except Exception:
        png_bytes = b""

    endpoint = "sendPhoto" if png_bytes else "sendMessage"
    if dry_run:
        return {
            "ok": True,
            "dry_run": True,
            "configured": bool(cfg.get("configured")),
            "source": cfg.get("source", "none"),
            "endpoint": endpoint,
            "has_inline_button": bool(reply_markup),
            "png_bytes": len(png_bytes),
            "caption": caption,
        }

    bot_token = str(cfg.get("bot_token") or "").strip()
    chat_id = str(cfg.get("chat_id") or "").strip()
    if not bot_token or not chat_id:
        return {
            "ok": False,
            "error": "Telegram bot_token/chat_id not configured. Run: vexzha telegram --bot-token <TOKEN> --chat-id <ID>",
        }

    api_url = f"https://api.telegram.org/bot{bot_token}/{endpoint}"
    try:
        if png_bytes:
            fields: dict[str, str] = {"chat_id": chat_id, "caption": caption, "parse_mode": "HTML"}
            if reply_markup:
                fields["reply_markup"] = reply_markup
            ctype, payload_bytes = _build_multipart_body(fields, {"photo": ("vexzha-qr.png", "image/png", png_bytes)})
            req = urllib.request.Request(api_url, data=payload_bytes, headers={"Content-Type": ctype}, method="POST")
        else:
            payload: dict[str, Any] = {"chat_id": chat_id, "text": caption, "parse_mode": "HTML"}
            if reply_markup:
                payload["reply_markup"] = json.loads(reply_markup)
            req = urllib.request.Request(
                api_url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )

        with urllib.request.urlopen(req, timeout=12) as resp:
            parsed = json.loads(resp.read().decode("utf-8", errors="replace"))
        if isinstance(parsed, dict) and parsed.get("ok"):
            return {"ok": True, "endpoint": endpoint, "has_inline_button": bool(reply_markup), "source": cfg.get("source", "vexzha")}
        return {"ok": False, "error": str(parsed)}
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        return {"ok": False, "error": str(exc)}


# ---------------------------------------------------------------------------
# Nebula UI Renderer
# ---------------------------------------------------------------------------


def _lerp_rgb(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> str:
    r = round(c1[0] + (c2[0] - c1[0]) * t)
    g = round(c1[1] + (c2[1] - c1[1]) * t)
    b = round(c1[2] + (c2[2] - c1[2]) * t)
    return f"#{r:02X}{g:02X}{b:02X}"


class NebulaUI:
    def __init__(self, no_anim: bool = False) -> None:
        self.no_anim = no_anim
        self.console = Console() if HAS_RICH else None

    def render_banner(self) -> None:
        if not HAS_RICH or not self.console:
            print("=== VEXZHA HUB ===")
            return
        c_start = (0x38, 0xBD, 0xF8)
        c_end = (0xA7, 0x8B, 0xFA)
        text = Text()
        for line in BANNER_LINES:
            width = max(1, len(line) - 1)
            for idx, ch in enumerate(line):
                text.append(ch, style=f"bold {_lerp_rgb(c_start, c_end, idx / width)}")
            text.append("\n")
        self.console.print(text, end="")

    def spin(self, message: str, fn: Callable[[], Any]) -> Any:
        if not HAS_RICH or not self.console or self.no_anim or not sys.stdout.isatty():
            return fn()
        with self.console.status(f"[{THEME['cyan']}]{rich_escape(message)}[/]", spinner="dots12"):
            t0 = time.time()
            res = fn()
            elapsed = time.time() - t0
            if elapsed < 0.18:
                time.sleep(0.18 - elapsed)
            return res

    def info(self, msg: str) -> None:
        if HAS_RICH and self.console:
            self.console.print(f"[{THEME['cyan']}]>[/] {rich_escape(msg)}")
        else:
            print(f"> {msg}")

    def ok(self, msg: str) -> None:
        if HAS_RICH and self.console:
            self.console.print(f"[{THEME['emerald']}]OK[/] {rich_escape(msg)}")
        else:
            print(f"[OK] {msg}")

    def warn(self, msg: str) -> None:
        if HAS_RICH and self.console:
            self.console.print(f"[{THEME['amber']}]WARN[/] {rich_escape(msg)}")
        else:
            print(f"[WARN] {msg}")

    def err(self, msg: str) -> None:
        if HAS_RICH and self.console:
            self.console.print(f"[{THEME['rose']}]ERR[/] {rich_escape(msg)}")
        else:
            print(f"[ERR] {msg}")

    def print_qr(self, title: str, url: str, plain: bool = False) -> None:
        try:
            lines = render_terminal_qr(url, plain=plain)
        except Exception as exc:
            self.warn(f"QR encode skipped ({exc}); URL: {url}")
            return
        if HAS_RICH and self.console and not plain:
            qr_text = Text("\n".join(lines), style="black on white")
            panel = Panel(qr_text, title=rich_escape(title), border_style=THEME["cyan"], box=box.ROUNDED, expand=False)
            self.console.print(panel)
            self.console.print(f"[{THEME['muted']}]URL:[/] [{THEME['cyan']}]{rich_escape(url)}[/]")
        else:
            print(f"\n--- {title} ---")
            for line in lines:
                if plain:
                    print(line)
                else:
                    print(f"\x1b[30;47m{line}\x1b[0m")
            print(f"URL: {url}\n")


# ---------------------------------------------------------------------------
# Hub Orchestration Operations
# ---------------------------------------------------------------------------


def collect_urls(mode: str, port: int, pin: str = "", tunnel_url: str = "") -> dict[str, Any]:
    local_url = f"http://127.0.0.1:{port}/"
    lan_entries: list[dict[str, str]] = []
    if mode in ("lan", "hybrid"):
        for nic in discover_network_interfaces(include_virtual=False):
            lan_entries.append({
                "adapter": nic["adapter"],
                "kind": nic["kind"],
                "url": f"http://{nic['ip']}:{port}/",
            })

    def attach_pin(u: str) -> str:
        if not u or not pin:
            return u
        sep = "&" if "?" in u else "?"
        return f"{u}{sep}pin={pin}"

    return {
        "local": local_url,
        "local_auth": attach_pin(local_url),
        "lan": lan_entries,
        "lan_primary": attach_pin(lan_entries[0]["url"]) if lan_entries else "",
        "remote": tunnel_url,
        "remote_auth": attach_pin(tunnel_url) if tunnel_url else "",
    }


def build_status_snapshot() -> dict[str, Any]:
    cfg = load_hub_config()
    rt = read_json_safe(RUNTIME_FILE)
    port = int(rt.get("port") or cfg.get("port") or DEFAULT_PORT)
    mode = str(rt.get("mode") or cfg.get("mode") or "lan")

    server_pid = int(rt.get("server_pid") or 0)
    tunnel_pid = int(rt.get("tunnel_pid") or 0)
    server_alive = bool(server_pid and is_pid_alive(server_pid))
    tunnel_alive = bool(tunnel_pid and is_pid_alive(tunnel_pid))
    health = probe_companion_health(port)
    waguri = probe_waguri_health(cfg["waguri_url"])
    urls = collect_urls(mode, port, cfg.get("access_pin", ""), rt.get("tunnel_url", "") if tunnel_alive else "")

    return {
        "version": VERSION,
        "mode": mode,
        "port": port,
        "running": bool(health) or server_alive,
        "server_pid": server_pid if server_alive else None,
        "tunnel_pid": tunnel_pid if tunnel_alive else None,
        "tunnel_url": rt.get("tunnel_url", "") if tunnel_alive else "",
        "pin_enabled": bool(cfg.get("access_pin")),
        "health": health,
        "waguri": waguri,
        "urls": urls,
        "adb": resolve_adb_binary(),
        "cloudflared": resolve_cloudflared_binary(),
    }


def _tail_for_tunnel_url(log_path: Path, timeout: float = 25.0) -> str:
    pattern = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com", re.I)
    deadline = time.time() + timeout
    while time.time() < deadline:
        if log_path.is_file():
            txt = log_path.read_text(encoding="utf-8", errors="replace")
            m = pattern.search(txt)
            if m:
                return m.group(0)
        time.sleep(0.35)
    return ""


def start_hub(
    ui: NebulaUI,
    mode: str | None = None,
    port: int | None = None,
    pin_arg: str | None = None,
    no_pin: bool = False,
    force: bool = False,
    foreground: bool = False,
    no_push: bool = False,
) -> int:
    cfg = load_hub_config()
    target_mode = (mode or cfg.get("mode") or "lan").lower()
    if target_mode not in VALID_MODES:
        ui.err(f"Unsupported mode: {target_mode}. Choose from {', '.join(VALID_MODES)}")
        return 1

    target_port = int(port or cfg.get("port") or DEFAULT_PORT)
    excluded, span = check_excluded_port(target_port)
    if excluded and span:
        ui.err(f"Port {target_port} is inside Windows excludedportrange ({span[0]}..{span[1]}). Pick another port via --port.")
        return 1

    # PIN resolution: auto-generate 6-digit PIN for remote Cloudflare / Hybrid unless disabled
    pin_val = cfg.get("access_pin", "")
    if no_pin:
        pin_val = ""
    elif pin_arg is not None:
        pin_val = pin_arg.strip()
    elif target_mode in ("cloudflare", "hybrid") and not pin_val:
        pin_val = generate_access_pin(6)

    save_hub_config({"mode": target_mode, "port": target_port, "access_pin": pin_val})

    # Clean up owned orphans or conflict listeners on target_port
    stop_hub(ui, port=target_port, force=force, quiet=True)
    listeners = find_listening_pids(target_port)
    if listeners:
        for item in listeners:
            ui.err(f"Port {target_port} in use by PID {item['pid']} ({item['name']}). Use --force to terminate.")
        return 1

    bind_host = "0.0.0.0" if target_mode in ("lan", "hybrid") else "127.0.0.1"
    env = os.environ.copy()
    env.update({
        "VEXZHA_HOST": bind_host,
        "VEXZHA_PORT": str(target_port),
        "VEXZHA_MODE": target_mode,
        "VEXZHA_ACCESS_PIN": pin_val,
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
    })

    if target_mode in ("cloudflare", "hybrid") and not resolve_cloudflared_binary():
        ui.err("cloudflared binary not found. Install cloudflared or set VEXZHA_CLOUDFLARED_PATH.")
        return 1

    if target_mode == "cable":
        adb_res = adb_reverse(target_port)
        if adb_res["ok"]:
            ui.ok(f"USB ADB reverse active: phone localhost:{target_port} -> PC:{target_port}")
        else:
            ui.warn(f"ADB reverse skipped/failed: {adb_res['error']}")
    elif target_mode == "hybrid":
        adb_res = adb_reverse(target_port)
        if adb_res["ok"]:
            ui.ok(f"USB ADB reverse also active on tcp:{target_port}")

    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    srv_log = LOGS_DIR / "companion.log"
    cf_log = LOGS_DIR / "cloudflared.log"
    rotate_log_if_needed(srv_log)
    rotate_log_if_needed(cf_log)

    server_cmd = [sys.executable, str(COMPANION_DIR / "server.py")]
    cf_cmd = (
        [
            resolve_cloudflared_binary() or "cloudflared",
            "tunnel",
            "--url",
            f"http://127.0.0.1:{target_port}",
            "--protocol",
            "http2",
            "--no-autoupdate",
        ]
        if target_mode in ("cloudflare", "hybrid")
        else None
    )

    if foreground:
        srv_proc = StreamingProcess(server_cmd, env=env)
        cf_proc = StreamingProcess(cf_cmd, env=env, ready_pattern=r"https://[a-z0-9-]+\.trycloudflare\.com") if cf_cmd else None
        try:
            srv_proc.start()
            tunnel_url = ""
            if cf_proc:
                cf_proc.start()
                tunnel_url = ui.spin("Opening Cloudflare HTTP/2 tunnel...", lambda: cf_proc.wait_ready(25.0)) or ""
            atomic_write_json(RUNTIME_FILE, {
                "mode": target_mode,
                "host": bind_host,
                "port": target_port,
                "server_pid": srv_proc.pid,
                "tunnel_pid": cf_proc.pid if cf_proc else None,
                "tunnel_url": tunnel_url,
                "pin_enabled": bool(pin_val),
                "started_at": time.time(),
            })
            _print_access_summary(ui, target_mode, target_port, pin_val, tunnel_url)
            if not no_push and target_mode in ("lan", "cloudflare", "hybrid"):
                _maybe_auto_push(ui, target_mode, target_port, pin_val, tunnel_url)
            ui.info("Running in foreground. Press Ctrl+C to stop server and tunnel cleanly.")
            while True:
                time.sleep(0.5)
        except KeyboardInterrupt:
            ui.info("Stopping foreground processes...")
        finally:
            if cf_proc:
                cf_proc.stop()
            srv_proc.stop()
            if RUNTIME_FILE.exists():
                RUNTIME_FILE.unlink(missing_ok=True)
        return 0

    # Detached background startup
    cf_log.write_text("", encoding="utf-8")
    srv_fp = srv_log.open("a", encoding="utf-8", errors="replace")
    creationflags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
    srv_proc_bg = subprocess.Popen(
        server_cmd,
        env=env,
        cwd=str(COMPANION_DIR),
        stdout=srv_fp,
        stderr=subprocess.STDOUT,
        creationflags=creationflags,
    )
    srv_fp.close()

    def wait_server() -> bool:
        for _ in range(30):
            if probe_companion_health(target_port):
                return True
            time.sleep(0.25)
        return False

    if not ui.spin(f"Starting Vexzha Companion on {bind_host}:{target_port}...", wait_server):
        ui.err(f"Companion failed health check on port {target_port}. Inspect {srv_log}")
        try:
            terminate_pid_graceful(srv_proc_bg.pid)
        except Exception:
            pass
        return 1

    tunnel_pid = None
    tunnel_url = ""
    if cf_cmd:
        cf_fp = cf_log.open("a", encoding="utf-8", errors="replace")
        cf_bg = subprocess.Popen(
            cf_cmd,
            env=env,
            stdout=cf_fp,
            stderr=subprocess.STDOUT,
            creationflags=creationflags,
        )
        cf_fp.close()
        tunnel_pid = cf_bg.pid
        tunnel_url = ui.spin("Waiting for TryCloudflare HTTPS URL...", lambda: _tail_for_tunnel_url(cf_log, 25.0))
        if not tunnel_url:
            ui.err("Cloudflare tunnel did not publish URL within 25s; cleaning up...")
            try:
                terminate_pid_graceful(cf_bg.pid)
                terminate_pid_graceful(srv_proc_bg.pid)
            except Exception:
                pass
            return 1

    atomic_write_json(RUNTIME_FILE, {
        "mode": target_mode,
        "host": bind_host,
        "port": target_port,
        "server_pid": srv_proc_bg.pid,
        "tunnel_pid": tunnel_pid,
        "tunnel_url": tunnel_url,
        "pin_enabled": bool(pin_val),
        "started_at": time.time(),
    })
    _print_access_summary(ui, target_mode, target_port, pin_val, tunnel_url)
    if not no_push and target_mode in ("lan", "cloudflare", "hybrid"):
        _maybe_auto_push(ui, target_mode, target_port, pin_val, tunnel_url)
    return 0


def _pick_share_url(mode: str, port: int, pin: str, tunnel_url: str, scope: str = "auto") -> str:
    urls = collect_urls(mode, port, pin, tunnel_url)
    if scope == "remote" and urls["remote_auth"]:
        return urls["remote_auth"]
    if scope == "lan" and urls["lan_primary"]:
        return urls["lan_primary"]
    if scope == "local":
        return urls["local_auth"]
    return urls["remote_auth"] or urls["lan_primary"] or urls["local_auth"]


def _maybe_auto_push(ui: NebulaUI, mode: str, port: int, pin: str, tunnel_url: str) -> None:
    tg = load_telegram_config()
    if not tg["configured"] or not tg.get("auto_push", True):
        return
    target = _pick_share_url(mode, port, pin, tunnel_url)
    if not target:
        return
    extra = [f"Mode: {mode.upper()} | Port: {port}"]
    if pin:
        extra.append(f"Access PIN: {pin}")
    res = ui.spin("Sending URL & PNG QR to Telegram...", lambda: push_to_telegram(f"Vexzha Hub ({mode.upper()})", target, extra, cfg_override=tg))
    if res.get("ok"):
        ui.ok(f"Telegram pushed via {res.get('endpoint')} (source: {res.get('source')})")
    else:
        ui.warn(f"Telegram auto-push failed: {res.get('error')}")


def push_hub_status(ui: NebulaUI, scope: str = "auto", dry_run: bool = False) -> int:
    snap = build_status_snapshot()
    cfg = load_hub_config()
    pin = cfg.get("access_pin", "")
    target = _pick_share_url(snap["mode"], snap["port"], pin, snap.get("tunnel_url", ""), scope=scope)
    if not target:
        ui.err("No active URL available for selected scope.")
        return 1
    extra = [
        f"Mode: {snap['mode'].upper()} | Port: {snap['port']} | Status: {'ONLINE' if snap['running'] else 'OFFLINE'}"
    ]
    if pin:
        extra.append(f"Access PIN: {pin}")
    res = ui.spin("Pushing to Telegram...", lambda: push_to_telegram("Vexzha Hub Access", target, extra, dry_run=dry_run))
    if dry_run:
        print(json.dumps(res, indent=2))
        return 0
    if res.get("ok"):
        ui.ok(f"Sent Vexzha pairing QR & link to Telegram ({res.get('endpoint')}).")
        return 0
    ui.err(str(res.get("error") or "Telegram push failed"))
    return 1


def _print_access_summary(ui: NebulaUI, mode: str, port: int, pin: str, tunnel_url: str) -> None:
    urls = collect_urls(mode, port, pin, tunnel_url)
    ui.ok(f"Vexzha Hub running [{mode.upper()}] on port {port}")
    if pin:
        ui.info(f"Access PIN active: {pin}")
    ui.info(f"Local URL: {urls['local_auth']}")
    for nic in urls["lan"]:
        auth_url = f"{nic['url']}?pin={pin}" if pin else nic["url"]
        ui.info(f"LAN ({nic['kind']} / {nic['adapter']}): {auth_url}")
    if urls["remote_auth"]:
        ui.info(f"Remote Anywhere URL: {urls['remote_auth']}")

    qr_target = urls["remote_auth"] or urls["lan_primary"] or urls["local_auth"]
    if qr_target:
        ui.print_qr(f"Vexzha {mode.upper()} Pairing QR", qr_target)


def stop_hub(ui: NebulaUI, port: int | None = None, force: bool = False, quiet: bool = False) -> int:
    rt = read_json_safe(RUNTIME_FILE)
    target_port = int(port or rt.get("port") or load_hub_config().get("port") or DEFAULT_PORT)

    for key in ("tunnel_pid", "server_pid"):
        pid = int(rt.get(key) or 0)
        if pid > 4 and is_pid_alive(pid):
            terminate_pid_graceful(pid)
            if not quiet:
                ui.ok(f"Stopped owned {key} (PID {pid})")

    for listener in find_listening_pids(target_port):
        pid = listener["pid"]
        owned_companion = probe_companion_health(target_port) is not None
        if owned_companion or force:
            terminate_pid_graceful(pid)
            if not quiet:
                ui.ok(f"Stopped listener PID {pid} ({listener['name']}) on port {target_port}")

    if RUNTIME_FILE.exists():
        RUNTIME_FILE.unlink(missing_ok=True)
    if not quiet:
        ui.ok("Vexzha Hub stopped.")
    return 0


def show_firewall(ui: NebulaUI, port: int, apply: bool = False) -> int:
    rule_name = f"Vexzha Companion TCP {port}"
    if os.name != "nt":
        ui.info("Windows firewall rule helper is Windows-only.")
        return 0
    if not apply:
        proc = subprocess.run(
            ["netsh", "advfirewall", "firewall", "show", "rule", f"name={rule_name}"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=6,
            check=False,
        )
        if proc.returncode == 0 and rule_name.lower() in proc.stdout.lower():
            ui.ok(f"Firewall rule already exists: {rule_name}")
        else:
            ui.warn(f"No firewall rule named '{rule_name}'. Run: vexzhahub firewall --apply --port {port}")
        return 0

    ps_cmd = (
        f"New-NetFirewallRule -DisplayName '{rule_name}' -Direction Inbound "
        f"-Protocol TCP -LocalPort {port} -Action Allow -Profile Private,Public"
    )
    proc = subprocess.run(["powershell", "-NoProfile", "-Command", ps_cmd], capture_output=True, text=True, check=False)
    if proc.returncode == 0:
        ui.ok(f"Applied firewall rule: {rule_name}")
        return 0
    ui.warn("Direct firewall rule creation requires elevation. Triggering UAC prompt...")
    elev = subprocess.run(
        ["powershell", "-NoProfile", "-Command", f"Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -Command \"{ps_cmd}\"'"],
        capture_output=True,
        text=True,
        check=False,
    )
    if elev.returncode == 0:
        ui.ok("Elevated firewall helper launched.")
        return 0
    ui.err(proc.stderr.strip() or "Failed to apply firewall rule")
    return 1


def run_doctor(ui: NebulaUI, as_json: bool = False) -> int:
    cfg = load_hub_config()
    port = int(cfg.get("port") or DEFAULT_PORT)
    excluded, span = check_excluded_port(port)
    nics = discover_network_interfaces(include_virtual=False)
    listeners = find_listening_pids(port)
    waguri = probe_waguri_health(cfg["waguri_url"])
    comp_health = probe_companion_health(port)
    tg = load_telegram_config()

    checks: list[dict[str, Any]] = [
        {"name": "python_utf8", "level": "OK", "detail": f"Python {sys.version.split()[0]} UTF-8"},
        {"name": "server_script", "level": "OK" if (COMPANION_DIR / "server.py").is_file() else "ERROR", "detail": str(COMPANION_DIR / "server.py")},
        {"name": "web_bundle", "level": "OK" if (REPO_ROOT / "public" / "js" / "scrapers" / "bundle.js").is_file() else "ERROR", "detail": "public/js/scrapers/bundle.js"},
        {"name": "port_excluded", "level": "ERROR" if excluded else "OK", "detail": f"Port {port} reserved {span}" if excluded else f"Port {port} available"},
        {"name": "lan_interfaces", "level": "OK" if nics else "WARN", "detail": ", ".join(f"{n['ip']} ({n['kind']})" for n in nics) or "No physical LAN IP detected"},
        {"name": "adb", "level": "OK" if resolve_adb_binary() else "WARN", "detail": resolve_adb_binary() or "adb not found (optional for USB cable mode)"},
        {"name": "cloudflared", "level": "OK" if resolve_cloudflared_binary() else "WARN", "detail": resolve_cloudflared_binary() or "cloudflared not found (optional for remote HTTPS tunnel)"},
        {"name": "telegram", "level": "OK" if tg["configured"] else "INFO", "detail": f"Configured ({tg['source']}, auto_push={tg['auto_push']})" if tg["configured"] else "Not configured (optional; run vexzha telegram --bot-token ...)"},
        {"name": "companion_live", "level": "OK" if comp_health else "INFO", "detail": f"Running on port {port}" if comp_health else f"Stopped (listeners: {len(listeners)})"},
        {"name": "waguri_sidecar", "level": "OK" if waguri["ok"] else "INFO", "detail": waguri["url"]},
    ]
    has_error = any(c["level"] == "ERROR" for c in checks)

    if as_json:
        print(json.dumps({"ok": not has_error, "checks": checks}, indent=2))
        return 1 if has_error else 0

    if HAS_RICH and ui.console:
        tbl = Table(box=box.ROUNDED, border_style=THEME["violet"], title="Vexzha Hub Doctor")
        tbl.add_column("Check", style="bold")
        tbl.add_column("Status")
        tbl.add_column("Detail")
        color_map = {"OK": THEME["emerald"], "WARN": THEME["amber"], "ERROR": THEME["rose"], "INFO": THEME["cyan"]}
        for c in checks:
            col = color_map.get(c["level"], THEME["white"])
            tbl.add_row(rich_escape(c["name"]), f"[{col}]{c['level']}[/]", rich_escape(c["detail"]))
        ui.console.print(tbl)
    else:
        for c in checks:
            print(f"[{c['level']}] {c['name']}: {c['detail']}")
    return 1 if has_error else 0


def interactive_loop(ui: NebulaUI) -> int:
    while True:
        if sys.stdout.isatty():
            os.system("cls" if os.name == "nt" else "clear")
        ui.render_banner()
        snap = build_status_snapshot()
        cfg = load_hub_config()
        tg = load_telegram_config()
        status_str = f"ONLINE ({snap['mode'].upper()} :{snap['port']})" if snap["running"] else "OFFLINE"
        pin_str = cfg.get("access_pin") or "OFF"
        tg_str = f"READY ({tg['source']})" if tg["configured"] else "UNSET"

        if HAS_RICH and ui.console:
            hdr = Panel(
                f"[bold]Status:[/] [{THEME['emerald'] if snap['running'] else THEME['amber']}]{status_str}[/]   "
                f"[bold]PIN:[/] [{THEME['cyan']}]{rich_escape(pin_str)}[/]   "
                f"[bold]Telegram:[/] [{THEME['emerald'] if tg['configured'] else THEME['slate']}]{rich_escape(tg_str)}[/]   "
                f"[bold]Waguri:[/] [{THEME['emerald'] if snap['waguri']['ok'] else THEME['slate']}]{'UP' if snap['waguri']['ok'] else 'DOWN'}[/]",
                border_style=THEME["cyan"],
                box=box.ROUNDED,
                title=f"Vexzha Hub v{VERSION}",
            )
            ui.console.print(hdr)
            menu = Table.grid(padding=(0, 2))
            rows = [
                ("[1]", "Start LAN Access", "Wi-Fi / Hotspot / Ethernet + auto Telegram"),
                ("[2]", "Start Remote Anywhere", "Cloudflare HTTP/2 + PIN + QR + Telegram"),
                ("[3]", "Start Hybrid (LAN + Remote)", "Wi-Fi + USB Cable + Cloudflare"),
                ("[4]", "Start USB Cable Mode", "ADB reverse tcp:9090"),
                ("[5]", "Show URLs & QR Pairing", "Scan from phone camera"),
                ("[6]", "Rotate / Toggle Access PIN", f"Current: {pin_str}"),
                ("[7]", "Stop Hub & Tunnel", "Terminate server & cloudflared"),
                ("[8]", "Firewall Check", "Inspect inbound TCP rule"),
                ("[9]", "Run Doctor", "Diagnostics & ports"),
                ("[10]", "Push URL & QR to Telegram", f"Status: {tg_str}"),
                ("[0]", "Keluar", "Exit Vexzha Hub"),
            ]
            for k, name, hint in rows:
                k_col = THEME["rose"] if k == "[0]" else THEME["cyan"]
                menu.add_row(f"[{k_col}]{k}[/]", f"[bold]{name}[/]", f"[{THEME['muted']}]{rich_escape(hint)}[/]")
            ui.console.print(Panel(menu, border_style=THEME["violet"], box=box.ROUNDED, title="Menu"))
        else:
            print(f"Status: {status_str} | PIN: {pin_str} | Telegram: {tg_str}")
            print("[1] Start LAN  [2] Start Cloudflare  [3] Start Hybrid  [4] USB Cable")
            print("[5] QR & URLs  [6] Rotate PIN        [7] Stop Hub      [8] Firewall  [9] Doctor  [10] Push Telegram  [0] Exit")

        choice = input("\nPilih menu [0-10]: ").strip()
        if choice == "0":
            return 0
        elif choice == "1":
            start_hub(ui, mode="lan")
        elif choice == "2":
            start_hub(ui, mode="cloudflare")
        elif choice == "3":
            start_hub(ui, mode="hybrid")
        elif choice == "4":
            start_hub(ui, mode="cable")
        elif choice == "5":
            _print_access_summary(ui, snap["mode"], snap["port"], cfg.get("access_pin", ""), snap.get("tunnel_url", ""))
        elif choice == "6":
            new_pin = "" if cfg.get("access_pin") else generate_access_pin(6)
            save_hub_config({"access_pin": new_pin})
            ui.ok(f"Access PIN set to: {new_pin or 'OFF'} (restart server to apply)")
        elif choice == "7":
            stop_hub(ui)
        elif choice == "8":
            show_firewall(ui, snap["port"], apply=False)
        elif choice == "9":
            run_doctor(ui)
        elif choice == "10":
            push_hub_status(ui)
        else:
            ui.warn("Pilihan tidak valid.")
        input("\nTekan Enter untuk lanjut...")


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--no-anim", action="store_true", help="Disable terminal spinner/animation")

    parser = argparse.ArgumentParser(
        prog="vexzha",
        description="Vexzha — LAN, USB Cable, and Cloudflare Anywhere Control Plane",
        parents=[common],
    )
    sub = parser.add_subparsers(dest="command")

    p_start = sub.add_parser("start", parents=[common], help="Start Companion server & selected network transport")
    p_start.add_argument("--mode", choices=VALID_MODES, help="Transport mode")
    p_start.add_argument("--port", type=int, help="TCP port (default 9090)")
    p_start.add_argument("--pin", help="Custom Access PIN")
    p_start.add_argument("--no-pin", action="store_true", help="Disable Access PIN")
    p_start.add_argument("--no-push", action="store_true", help="Skip automatic Telegram push on startup")
    p_start.add_argument("-f", "--force", action="store_true", help="Force terminate foreign port listener")
    p_start.add_argument("--foreground", action="store_true", help="Run attached in current terminal")

    p_stop = sub.add_parser("stop", parents=[common], help="Stop server & Cloudflare sidecar")
    p_stop.add_argument("--port", type=int)
    p_stop.add_argument("-f", "--force", action="store_true")

    sub.add_parser("restart", parents=[common], help="Restart server using saved config")

    p_mode = sub.add_parser("mode", parents=[common], help="Show or switch default network mode")
    p_mode.add_argument("name", nargs="?", choices=VALID_MODES)

    p_stat = sub.add_parser("status", parents=[common], help="Inspect live Hub status")
    p_stat.add_argument("--json", action="store_true")

    sub.add_parser("url", parents=[common], help="Print active local, LAN, and remote URLs")

    p_qr = sub.add_parser("qr", parents=[common], help="Render pairing QR code in terminal")
    p_qr.add_argument("--local", action="store_true")
    p_qr.add_argument("--lan", action="store_true")
    p_qr.add_argument("--remote", action="store_true")
    p_qr.add_argument("--plain", action="store_true")

    p_pin = sub.add_parser("pin", parents=[common], help="Manage Access PIN")
    p_pin.add_argument("--rotate", action="store_true")
    p_pin.add_argument("--set", dest="set_pin")
    p_pin.add_argument("--off", action="store_true")

    p_usb = sub.add_parser("usb", parents=[common], help="Configure Android USB ADB reverse bridge")
    p_usb.add_argument("--port", type=int, default=DEFAULT_PORT)
    p_usb.add_argument("--serial")
    p_usb.add_argument("--remove", action="store_true")

    p_fw = sub.add_parser("firewall", parents=[common], help="Inspect or apply Windows Firewall inbound TCP rule")
    p_fw.add_argument("--apply", action="store_true")
    p_fw.add_argument("--port", type=int, default=DEFAULT_PORT)

    p_doc = sub.add_parser("doctor", parents=[common], help="Run network, port, and binary health checks")
    p_doc.add_argument("--json", action="store_true")

    p_push = sub.add_parser("push", aliases=["notify"], parents=[common], help="Send active URL and PNG QR code to Telegram")
    p_push.add_argument("--local", action="store_true")
    p_push.add_argument("--lan", action="store_true")
    p_push.add_argument("--remote", action="store_true")
    p_push.add_argument("--dry-run", action="store_true")

    p_tg = sub.add_parser("telegram", parents=[common], help="Configure or inspect Telegram push credentials")
    p_tg.add_argument("--status", action="store_true")
    p_tg.add_argument("--bot-token", dest="bot_token")
    p_tg.add_argument("--chat-id", dest="chat_id")
    p_tg.add_argument("--auto-on", action="store_true")
    p_tg.add_argument("--auto-off", action="store_true")
    p_tg.add_argument("--clear", action="store_true")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    ui = NebulaUI(no_anim=bool(getattr(args, "no_anim", False)))

    if not args.command:
        return interactive_loop(ui)

    if args.command == "start":
        return start_hub(ui, mode=args.mode, port=args.port, pin_arg=args.pin, no_pin=args.no_pin, force=args.force, foreground=args.foreground, no_push=args.no_push)
    if args.command == "stop":
        return stop_hub(ui, port=args.port, force=args.force)
    if args.command == "restart":
        stop_hub(ui, quiet=True)
        return start_hub(ui)
    if args.command == "mode":
        if args.name:
            save_hub_config({"mode": args.name})
            ui.ok(f"Default mode updated to {args.name}")
        else:
            ui.info(f"Current mode: {load_hub_config()['mode']}")
        return 0
    if args.command == "status":
        snap = build_status_snapshot()
        if args.json:
            print(json.dumps(snap, indent=2))
        else:
            _print_access_summary(ui, snap["mode"], snap["port"], load_hub_config().get("access_pin", ""), snap.get("tunnel_url", ""))
        return 0
    if args.command == "url":
        snap = build_status_snapshot()
        print(json.dumps(snap["urls"], indent=2))
        return 0
    if args.command == "qr":
        snap = build_status_snapshot()
        urls = snap["urls"]
        if args.remote and urls["remote_auth"]:
            target = urls["remote_auth"]
        elif args.lan and urls["lan_primary"]:
            target = urls["lan_primary"]
        elif args.local:
            target = urls["local_auth"]
        else:
            target = urls["remote_auth"] or urls["lan_primary"] or urls["local_auth"]
        ui.print_qr("Vexzha Access QR", target, plain=args.plain)
        return 0
    if args.command == "pin":
        if args.off:
            save_hub_config({"access_pin": ""})
            ui.ok("Access PIN disabled (restart server to apply).")
        elif args.set_pin is not None:
            save_hub_config({"access_pin": args.set_pin.strip()})
            ui.ok(f"Access PIN set to: {args.set_pin.strip()}")
        elif args.rotate:
            new_pin = generate_access_pin(6)
            save_hub_config({"access_pin": new_pin})
            ui.ok(f"Access PIN rotated: {new_pin}")
        else:
            ui.info(f"Current Access PIN: {load_hub_config().get('access_pin') or 'OFF'}")
        return 0
    if args.command == "usb":
        res = adb_reverse(args.port, serial=args.serial, remove=args.remove)
        if res["ok"]:
            ui.ok(f"ADB reverse {'removed' if args.remove else 'configured'} on tcp:{args.port}")
            return 0
        ui.err(res["error"])
        return 1
    if args.command == "firewall":
        return show_firewall(ui, args.port, apply=args.apply)
    if args.command == "doctor":
        return run_doctor(ui, as_json=args.json)
    if args.command in ("push", "notify"):
        scope = "remote" if args.remote else ("lan" if args.lan else ("local" if args.local else "auto"))
        return push_hub_status(ui, scope=scope, dry_run=args.dry_run)
    if args.command == "telegram":
        if args.clear:
            if TELEGRAM_FILE.exists():
                TELEGRAM_FILE.unlink(missing_ok=True)
            ui.ok("Cleared local Vexzha Telegram config.")
            return 0
        updates: dict[str, Any] = {}
        if args.bot_token is not None:
            updates["bot_token"] = args.bot_token.strip()
        if args.chat_id is not None:
            updates["chat_id"] = args.chat_id.strip()
        if args.auto_on:
            updates["auto_push"] = True
        if args.auto_off:
            updates["auto_push"] = False
        if updates:
            save_telegram_config(updates)
        tg = load_telegram_config()
        print(json.dumps({
            "configured": tg["configured"],
            "source": tg["source"],
            "auto_push": tg["auto_push"],
            "bot_token": _mask_secret(tg["bot_token"]),
            "chat_id": _mask_secret(tg["chat_id"]),
        }, indent=2))
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
