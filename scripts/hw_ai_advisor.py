#!/usr/bin/env python3
"""Hardware auto-detector and safe local AI model advisor for Project JARVIS.

Detects CPU/architecture, RAM, and free SSD headroom before recommending or
pulling any Ollama models, protecting tight-disk systems (such as 8 GB / 256 GB
MacBooks) from running out of disk or thrashing memory.
"""

from __future__ import annotations

import json
import platform
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass


MIN_FREE_DISK_GIB_AFTER_PULL = 12.0


@dataclass(frozen=True)
class ModelCandidate:
    """Represents a curated quantized local model with resource requirements."""

    tag: str
    role: str
    size_gib: float
    min_ram_gib: float
    notes: str


CURATED_LOCAL_CATALOG: list[ModelCandidate] = [
    ModelCandidate(
        tag="nomic-embed-text:latest",
        role="embeddings",
        size_gib=0.28,
        min_ram_gib=4.0,
        notes="Fast local embeddings for Obsidian Second Brain RAG",
    ),
    ModelCandidate(
        tag="qwen2.5:1.5b",
        role="fast_fallback",
        size_gib=1.0,
        min_ram_gib=4.0,
        notes="Ultra-lightweight offline triage, intent routing, and summaries",
    ),
    ModelCandidate(
        tag="llama3.2:3b",
        role="general",
        size_gib=2.0,
        min_ram_gib=8.0,
        notes="Balanced 3B general offline assistant for 8 GB M1",
    ),
    ModelCandidate(
        tag="qwen2.5-coder:3b",
        role="coding",
        size_gib=1.9,
        min_ram_gib=8.0,
        notes="Compact coding helper for offline diffs and scripts",
    ),
    ModelCandidate(
        tag="qwen2.5:7b",
        role="heavy_local",
        size_gib=4.7,
        min_ram_gib=16.0,
        notes="Requires 16+ GB RAM and generous disk headroom",
    ),
]


def detect_ram_gib() -> float:
    """Return total physical RAM in GiB across macOS and Linux."""
    system = platform.system()
    if system == "Darwin":
        out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True).strip()
        return round(int(out) / (1024**3), 2)
    if system == "Linux":
        with open("/proc/meminfo", encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("MemTotal:"):
                    kb = int(line.split()[1])
                    return round(kb / (1024**2), 2)
    return 0.0


def detect_cpu_brand() -> str:
    """Return a clean human-readable CPU/chip identifier."""
    if platform.system() == "Darwin":
        try:
            return subprocess.check_output(
                ["sysctl", "-n", "machdep.cpu.brand_string"], text=True
            ).strip()
        except subprocess.SubprocessError:
            pass
    return platform.processor() or platform.machine()


def detect_installed_ollama_models() -> list[str]:
    """Return tags currently present in local Ollama, or empty list if unavailable."""
    if shutil.which("ollama") is None:
        return []
    try:
        proc = subprocess.run(
            ["ollama", "list"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except subprocess.SubprocessError:
        return []
    if proc.returncode != 0:
        return []
    lines = [line.strip() for line in proc.stdout.splitlines()[1:] if line.strip()]
    return [line.split()[0] for line in lines]


def build_profile() -> dict[str, object]:
    """Build hardware telemetry and safe local-vs-cloud routing recommendations."""
    ram_gib = detect_ram_gib()
    disk = shutil.disk_usage("/")
    free_gib = round(disk.free / (1024**3), 2)
    total_gib = round(disk.total / (1024**3), 2)
    installed = detect_installed_ollama_models()

    budget_gib = max(0.0, round(free_gib - MIN_FREE_DISK_GIB_AFTER_PULL, 2))
    recommended: list[dict[str, object]] = []
    skipped: list[dict[str, object]] = []
    remaining_budget = budget_gib

    for candidate in CURATED_LOCAL_CATALOG:
        already_installed = candidate.tag in installed
        fits_ram = ram_gib >= candidate.min_ram_gib
        fits_disk = already_installed or candidate.size_gib <= remaining_budget

        if fits_ram and fits_disk:
            recommended.append(
                {**asdict(candidate), "installed": already_installed}
            )
            if not already_installed:
                remaining_budget = round(remaining_budget - candidate.size_gib, 2)
            continue

        reason = "insufficient_ram" if not fits_ram else "disk_safety_floor"
        skipped.append({**asdict(candidate), "reason": reason})

    return {
        "os": platform.system(),
        "arch": platform.machine(),
        "cpu": detect_cpu_brand(),
        "ram_gib": ram_gib,
        "disk_total_gib": total_gib,
        "disk_free_gib": free_gib,
        "disk_safety_floor_gib": MIN_FREE_DISK_GIB_AFTER_PULL,
        "safe_model_budget_gib": budget_gib,
        "ollama_installed_models": installed,
        "recommended_local_models": recommended,
        "offload_to_omniroute_cloud": skipped,
        "routing_policy": {
            "offline_and_embeddings": "local_ollama",
            "heavy_reasoning_coding_vision_media": "omniroute_free_cloud",
        },
    }


def main() -> int:
    """Print hardware profile and model plan as formatted JSON."""
    profile = build_profile()
    json.dump(profile, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
