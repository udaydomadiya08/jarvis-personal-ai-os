#!/usr/bin/env python3
"""Zero-dependency macOS mouse, scroll, and special-key injector via CoreGraphics."""

from __future__ import annotations

import ctypes
import sys
import time

cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
ax = ctypes.CDLL(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
)


class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


cg.CGMainDisplayID.restype = ctypes.c_uint32
cg.CGDisplayPixelsWide.argtypes = [ctypes.c_uint32]
cg.CGDisplayPixelsWide.restype = ctypes.c_size_t
cg.CGDisplayPixelsHigh.argtypes = [ctypes.c_uint32]
cg.CGDisplayPixelsHigh.restype = ctypes.c_size_t

cg.CGEventCreateMouseEvent.argtypes = [
    ctypes.c_void_p,
    ctypes.c_uint32,
    CGPoint,
    ctypes.c_uint32,
]
cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p

cg.CGEventCreateScrollWheelEvent.argtypes = [
    ctypes.c_void_p,
    ctypes.c_uint32,
    ctypes.c_uint32,
    ctypes.c_int32,
]
cg.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p

cg.CGEventSetIntegerValueField.argtypes = [
    ctypes.c_void_p,
    ctypes.c_uint32,
    ctypes.c_int64,
]
cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
cg.CGWarpMouseCursorPosition.argtypes = [CGPoint]
cg.CGEventCreate.argtypes = [ctypes.c_void_p]
cg.CGEventCreate.restype = ctypes.c_void_p
cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
cg.CGEventGetLocation.restype = CGPoint
cg.CFRelease.argtypes = [ctypes.c_void_p]
ax.AXIsProcessTrusted.restype = ctypes.c_bool

kCGHIDEventTap = 0
kCGMouseButtonLeft = 0
kCGMouseButtonRight = 1
kCGEventLeftMouseDown = 1
kCGEventLeftMouseUp = 2
kCGEventRightMouseDown = 3
kCGEventRightMouseUp = 4
kCGEventMouseMoved = 5
kCGScrollEventUnitLine = 1
kCGMouseEventClickState = 1


def display_size() -> tuple[float, float]:
    did = cg.CGMainDisplayID()
    return float(cg.CGDisplayPixelsWide(did)), float(cg.CGDisplayPixelsHigh(did))


def post_mouse(event_type: int, x: float, y: float, button: int, clicks: int = 1) -> None:
    ev = cg.CGEventCreateMouseEvent(None, event_type, CGPoint(x, y), button)
    if clicks > 1:
        cg.CGEventSetIntegerValueField(ev, kCGMouseEventClickState, clicks)
    cg.CGEventPost(kCGHIDEventTap, ev)
    cg.CFRelease(ev)


def click_norm(norm_x: float, norm_y: float, kind: str = "left") -> None:
    if not ax.AXIsProcessTrusted():
        raise PermissionError(
            "Accessibility permission missing: enable node/python3 in System Settings -> Privacy & Security -> Accessibility"
        )
    w, h = display_size()
    x = max(0.0, min(w - 1.0, norm_x * w))
    y = max(0.0, min(h - 1.0, norm_y * h))
    cg.CGWarpMouseCursorPosition(CGPoint(x, y))
    post_mouse(kCGEventMouseMoved, x, y, kCGMouseButtonLeft)
    time.sleep(0.04)

    if kind == "right":
        post_mouse(kCGEventRightMouseDown, x, y, kCGMouseButtonRight)
        time.sleep(0.03)
        post_mouse(kCGEventRightMouseUp, x, y, kCGMouseButtonRight)
        return

    if kind == "double":
        post_mouse(kCGEventLeftMouseDown, x, y, kCGMouseButtonLeft, 2)
        time.sleep(0.02)
        post_mouse(kCGEventLeftMouseUp, x, y, kCGMouseButtonLeft, 2)
        return

    post_mouse(kCGEventLeftMouseDown, x, y, kCGMouseButtonLeft, 1)
    time.sleep(0.03)
    post_mouse(kCGEventLeftMouseUp, x, y, kCGMouseButtonLeft, 1)


def move_norm(norm_x: float, norm_y: float) -> None:
    if not ax.AXIsProcessTrusted():
        raise PermissionError(
            "Accessibility permission missing: enable node/python3 in System Settings -> Privacy & Security -> Accessibility"
        )
    w, h = display_size()
    x = max(0.0, min(w - 1.0, norm_x * w))
    y = max(0.0, min(h - 1.0, norm_y * h))
    cg.CGWarpMouseCursorPosition(CGPoint(x, y))
    post_mouse(kCGEventMouseMoved, x, y, kCGMouseButtonLeft)


def current_cursor() -> tuple[float, float]:
    ev = cg.CGEventCreate(None)
    pt = cg.CGEventGetLocation(ev)
    cg.CFRelease(ev)
    return float(pt.x), float(pt.y)


def move_delta(dx: float, dy: float) -> None:
    if not ax.AXIsProcessTrusted():
        raise PermissionError("Accessibility permission missing")
    w, h = display_size()
    cx, cy = current_cursor()
    x = max(0.0, min(w - 1.0, cx + dx))
    y = max(0.0, min(h - 1.0, cy + dy))
    cg.CGWarpMouseCursorPosition(CGPoint(x, y))
    post_mouse(kCGEventMouseMoved, x, y, kCGMouseButtonLeft)


def click_here(kind: str = "left") -> None:
    if not ax.AXIsProcessTrusted():
        raise PermissionError("Accessibility permission missing")
    cx, cy = current_cursor()
    if kind == "right":
        post_mouse(kCGEventRightMouseDown, cx, cy, kCGMouseButtonRight)
        time.sleep(0.03)
        post_mouse(kCGEventRightMouseUp, cx, cy, kCGMouseButtonRight)
        return
    if kind == "double":
        post_mouse(kCGEventLeftMouseDown, cx, cy, kCGMouseButtonLeft, 2)
        time.sleep(0.02)
        post_mouse(kCGEventLeftMouseUp, cx, cy, kCGMouseButtonLeft, 2)
        return
    post_mouse(kCGEventLeftMouseDown, cx, cy, kCGMouseButtonLeft, 1)
    time.sleep(0.03)
    post_mouse(kCGEventLeftMouseUp, cx, cy, kCGMouseButtonLeft, 1)


def scroll_lines(lines_y: int, lines_x: int = 0) -> None:
    if not ax.AXIsProcessTrusted():
        raise PermissionError(
            "Accessibility permission missing: enable node/python3 in System Settings -> Privacy & Security -> Accessibility"
        )
    ev = cg.CGEventCreateScrollWheelEvent(
        None, kCGScrollEventUnitLine, 2, int(lines_y), int(lines_x)
    )
    cg.CGEventPost(kCGHIDEventTap, ev)
    cg.CFRelease(ev)


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: mac_input.py {check|click|double|right|scroll}", file=sys.stderr)
        return 1
    cmd = sys.argv[1]
    if cmd == "check":
        w, h = display_size()
        print(f"trusted={bool(ax.AXIsProcessTrusted())} width={int(w)} height={int(h)}")
        return 0
    if cmd in {"click", "double", "right"}:
        nx = float(sys.argv[2])
        ny = float(sys.argv[3])
        kind = "left" if cmd == "click" else cmd
        click_norm(nx, ny, kind=kind)
        return 0
    if cmd == "move":
        move_norm(float(sys.argv[2]), float(sys.argv[3]))
        return 0
    if cmd == "move_delta":
        move_delta(float(sys.argv[2]), float(sys.argv[3]))
        return 0
    if cmd == "click_here":
        click_here(sys.argv[2] if len(sys.argv) > 2 else "left")
        return 0
    if cmd == "scroll":
        lines_y = int(sys.argv[2])
        lines_x = int(sys.argv[3]) if len(sys.argv) > 3 else 0
        scroll_lines(lines_y, lines_x)
        return 0
    print(f"Unknown command: {cmd}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
