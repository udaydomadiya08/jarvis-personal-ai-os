#!/usr/bin/env python3
"""Persistent macOS input worker reading JSON commands line-by-line on stdin.

Eliminates per-event Python/CoreGraphics startup overhead so trackpad cursor
movement and scrolling feel smooth from mobile devices.
"""

from __future__ import annotations

import json
import sys

from mac_input import click_here, click_norm, move_delta, move_norm, scroll_lines


def handle_command(cmd: dict[str, object]) -> dict[str, object]:
    kind = str(cmd.get("type", ""))
    if kind == "move_delta":
        move_delta(float(cmd.get("dx", 0)), float(cmd.get("dy", 0)))
        return {"ok": True, "method": "daemon-move-delta"}
    if kind == "move":
        move_norm(float(cmd.get("normX", 0.5)), float(cmd.get("normY", 0.5)))
        return {"ok": True, "method": "daemon-move"}
    if kind in {"click", "double", "right"}:
        mapped = "left" if kind == "click" else kind
        click_norm(float(cmd.get("normX", 0.5)), float(cmd.get("normY", 0.5)), kind=mapped)
        return {"ok": True, "method": f"daemon-{kind}"}
    if kind == "click_here":
        click_here(str(cmd.get("button", "left")))
        return {"ok": True, "method": "daemon-click-here"}
    if kind == "scroll":
        dy = float(cmd.get("deltaY", 0))
        dx = float(cmd.get("deltaX", 0))
        step_y = -4 if dy > 0 else (4 if dy < 0 else 0)
        step_x = -4 if dx > 0 else (4 if dx < 0 else 0)
        scroll_lines(step_y, step_x)
        return {"ok": True, "method": "daemon-scroll"}
    return {"ok": False, "error": f"Unsupported command: {kind}"}


def main() -> int:
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
            res = handle_command(cmd)
        except Exception as exc:
            res = {"ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
