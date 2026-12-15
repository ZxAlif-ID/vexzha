<#
.SYNOPSIS
Zero-Admin installer for the unified Vexzha CLI (`vexzha` + `vexzhahub` alias) on Windows PowerShell 5.1+.
Generates dynamic `%USERPROFILE%\.local\bin\vexzha.cmd`, `vexzhahub.cmd`, and `vexzha_launch.py`
without hardcoding OS usernames, drive letters, or file hardlinks.
#>

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$binDir = Join-Path $env:USERPROFILE '.local\bin'
if (-not (Test-Path $binDir)) {
    New-Item -ItemType Directory -Path $binDir -Force | Out-Null
}

# Verify Python is callable cleanly
$prevPref = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$pyCheck = & python --version 2>&1
$pyExit = $LASTEXITCODE
$ErrorActionPreference = $prevPref
if ($pyExit -ne 0) {
    Write-Error "Python is required in PATH to install vexzha."
    exit 1
}

$vexzhaCmdPath = Join-Path $binDir 'vexzha.cmd'
$hubCmdPath = Join-Path $binDir 'vexzhahub.cmd'
$launchPath = Join-Path $binDir 'vexzha_launch.py'

$cmdBody = @'
@echo off
setlocal
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"
python "%~dp0vexzha_launch.py" %*
exit /b %ERRORLEVEL%
'@

$launchBody = @'
"""Dynamic Zero-Admin unified launcher for Vexzha CLI + Nebula Hub."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import urllib.parse
from pathlib import Path


def decode_file_uri(uri: str) -> Path | None:
    parsed = urllib.parse.urlparse(uri)
    if parsed.scheme != "file":
        return None
    raw = urllib.parse.unquote(parsed.path)
    if os.name == "nt" and len(raw) >= 3 and raw[0] == "/" and raw[2] == ":":
        raw = raw[1].upper() + raw[2:]
    return Path(os.path.normpath(raw))


def _iter_project_roots() -> list[Path]:
    roots: list[Path] = []
    projects_dir = Path.home() / ".gemini" / "config" / "projects"
    if not projects_dir.is_dir():
        return roots
    for pf in sorted(projects_dir.glob("*.json")):
        try:
            data = json.loads(pf.read_text(encoding="utf-8"))
        except Exception:
            continue
        candidates: list[str] = []
        if isinstance(data, dict):
            for res in (data.get("projectResources") or {}).get("resources") or []:
                if isinstance(res, dict) and isinstance(res.get("folderUri"), str):
                    candidates.append(res["folderUri"])
            for key in ("folderUri", "rootUri", "path", "rootPath"):
                val = data.get(key)
                if isinstance(val, str):
                    candidates.append(val)
            for ws in data.get("workspaces") or []:
                if isinstance(ws, str):
                    candidates.append(ws)
                elif isinstance(ws, dict):
                    for key in ("folderUri", "path"):
                        val = ws.get(key)
                        if isinstance(val, str):
                            candidates.append(val)
        for item in candidates:
            try:
                decoded = decode_file_uri(item) if item.startswith("file:") else Path(item)
                if decoded and decoded.is_dir():
                    roots.append(decoded)
                    vexzha_child = decoded / "vexzha"
                    if vexzha_child.is_dir():
                        roots.append(vexzha_child)
            except OSError:
                continue
    return roots


def resolve_repo_root() -> Path:
    env_home = os.environ.get("VEXZHA_HOME", "").strip()
    if env_home:
        base = Path(env_home).expanduser()
        try:
            if (base / "companion" / "vexzha_hub.py").is_file():
                return base
        except OSError:
            pass

    for root in _iter_project_roots():
        try:
            if (root / "companion" / "vexzha_hub.py").is_file():
                return root
        except OSError:
            continue

    cwd = Path.cwd()
    for probe in (cwd, cwd / "vexzha"):
        try:
            if (probe / "companion" / "vexzha_hub.py").is_file():
                return probe
        except OSError:
            continue

    raise SystemExit(
        "Unable to locate Vexzha repository (companion/vexzha_hub.py). Set VEXZHA_HOME to your vexzha checkout directory."
    )


def main() -> int:
    repo = resolve_repo_root()
    args = sys.argv[1:]

    if args:
        first = args[0]
        lower = first.lower()
        if lower.startswith("http://") or lower.startswith("https://"):
            node_bin = shutil.which("node") or "node"
            proc = subprocess.run([node_bin, str(repo / "cli" / "index.js"), *args], check=False)
            return int(proc.returncode)
        if lower in ("dl", "download", "extract"):
            node_bin = shutil.which("node") or "node"
            proc = subprocess.run([node_bin, str(repo / "cli" / "index.js"), *args[1:]], check=False)
            return int(proc.returncode)

    venv_py = repo / ".venv" / "Scripts" / "python.exe"
    py_exe = str(venv_py) if venv_py.is_file() else sys.executable
    proc = subprocess.run([py_exe, str(repo / "companion" / "vexzha_hub.py"), *args], check=False)
    return int(proc.returncode)


if __name__ == "__main__":
    raise SystemExit(main())
'@

# Write ASCII .cmd shims (no BOM) and UTF-8 launcher
$crlfCmd = ($cmdBody -replace "`r?`n", "`r`n")
[System.IO.File]::WriteAllText($vexzhaCmdPath, $crlfCmd, [System.Text.Encoding]::ASCII)
[System.IO.File]::WriteAllText($hubCmdPath, $crlfCmd, [System.Text.Encoding]::ASCII)
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($launchPath, ($launchBody -replace "`r?`n", "`n"), $utf8NoBom)

# Register %USERPROFILE%\.local\bin in User PATH if absent
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $userPath) { $userPath = '' }
$segments = $userPath -split ';' | Where-Object { $_ -and $_.Trim() -ne '' }
$already = $segments | Where-Object { $_.TrimEnd('\').ToLowerInvariant() -eq $binDir.TrimEnd('\').ToLowerInvariant() }
if (-not $already) {
    $newPath = ($segments + $binDir) -join ';'
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "Added $binDir to User PATH (restart shell or open a new tab to use 'vexzha')."
} else {
    Write-Host "$binDir is already present in User PATH."
}

Write-Host "Installed:"
Write-Host "  $vexzhaCmdPath"
Write-Host "  $hubCmdPath"
Write-Host "  $launchPath"
Write-Host "Detected $pyCheck. Try: vexzha"
