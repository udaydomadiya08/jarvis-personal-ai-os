#!/usr/bin/env python3
"""Deterministic health check for Project JARVIS local foundation."""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path


def port_open(host: str, port: int, timeout: float = 1.0) -> bool:
    """Return True if a TCP port accepts connections."""
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def check_cmd_version(cmd: list[str], timeout: int = 10) -> tuple[bool, str]:
    """Run a quick CLI command and return (ok, first_line)."""
    try:
        proc = subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout, check=False
        )
        output = (proc.stdout or proc.stderr or "").strip().splitlines()
        return proc.returncode == 0, (output[0] if output else "")
    except (OSError, subprocess.SubprocessError) as exc:
        return False, str(exc)


def main() -> int:
    """Print JSON health report for Phase 1 components."""
    disk = shutil.disk_usage("/")
    free_gib = round(disk.free / (1024**3), 2)

    hermes_ok, hermes_ver = check_cmd_version(["hermes", "--version"])
    openclaw_ok, openclaw_ver = check_cmd_version(["openclaw", "--version"])

    tailscale_bin = shutil.which("tailscale") or (
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
        if Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale").exists()
        else None
    )

    report = {
        "disk_free_gib": free_gib,
        "disk_safe": free_gib >= 12.0,
        "openclaw_installed": openclaw_ok,
        "openclaw_version": openclaw_ver,
        "openclaw_gateway_18789_up": port_open("127.0.0.1", 18789),
        "hermes_working": hermes_ok,
        "hermes_version": hermes_ver,
        "omniroute_installed": shutil.which("omniroute") is not None,
        "omniroute_20128_up": port_open("127.0.0.1", 20128),
        "ollama_installed": shutil.which("ollama") is not None,
        "tailscale_installed": tailscale_bin is not None,
        "keep_awake_script_exists": os.access("scripts/keep_awake.sh", os.X_OK),
        "hw_advisor_script_exists": os.access("scripts/hw_ai_advisor.py", os.X_OK),
    }

    json.dump(report, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
