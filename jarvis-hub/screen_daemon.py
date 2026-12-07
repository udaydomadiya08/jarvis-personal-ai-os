#!/usr/bin/env python3
"""Low-latency in-memory macOS screen capture daemon using CoreGraphics + Pillow.

Streams length-prefixed JPEG frames ([4-byte big-endian len][jpeg bytes]) to stdout
with zero disk I/O and draws the live mouse cursor directly onto each frame.
Exits cleanly on SIGTERM or when stdout/stdin closes.
"""

from __future__ import annotations

import ctypes
import io
import json
import os
import signal
import struct
import sys
import threading
import time

from PIL import Image, ImageDraw

cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")


class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


cg.CGMainDisplayID.restype = ctypes.c_uint32
cg.CGDisplayPixelsWide.argtypes = [ctypes.c_uint32]
cg.CGDisplayPixelsWide.restype = ctypes.c_size_t
cg.CGDisplayPixelsHigh.argtypes = [ctypes.c_uint32]
cg.CGDisplayPixelsHigh.restype = ctypes.c_size_t
cg.CGDisplayCreateImage.argtypes = [ctypes.c_uint32]
cg.CGDisplayCreateImage.restype = ctypes.c_void_p
cg.CGImageGetWidth.argtypes = [ctypes.c_void_p]
cg.CGImageGetWidth.restype = ctypes.c_size_t
cg.CGImageGetHeight.argtypes = [ctypes.c_void_p]
cg.CGImageGetHeight.restype = ctypes.c_size_t
cg.CGImageGetBytesPerRow.argtypes = [ctypes.c_void_p]
cg.CGImageGetBytesPerRow.restype = ctypes.c_size_t
cg.CGImageGetDataProvider.argtypes = [ctypes.c_void_p]
cg.CGImageGetDataProvider.restype = ctypes.c_void_p
cg.CGDataProviderCopyData.argtypes = [ctypes.c_void_p]
cg.CGDataProviderCopyData.restype = ctypes.c_void_p
cg.CFDataGetBytePtr.argtypes = [ctypes.c_void_p]
cg.CFDataGetBytePtr.restype = ctypes.c_void_p
cg.CFDataGetLength.argtypes = [ctypes.c_void_p]
cg.CFDataGetLength.restype = ctypes.c_long
cg.CGEventCreate.argtypes = [ctypes.c_void_p]
cg.CGEventCreate.restype = ctypes.c_void_p
cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
cg.CGEventGetLocation.restype = CGPoint
cg.CGImageRelease.argtypes = [ctypes.c_void_p]
cg.CFRelease.argtypes = [ctypes.c_void_p]

TARGET_WIDTH = int(os.environ.get("JARVIS_STREAM_WIDTH", "1024"))
TARGET_FPS = float(os.environ.get("JARVIS_STREAM_FPS", "12"))
JPEG_QUALITY = int(os.environ.get("JARVIS_STREAM_QUALITY", "58"))

running = True


def _stdin_control_loop() -> None:
    global TARGET_WIDTH, JPEG_QUALITY
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            cfg = json.loads(raw)
            if "width" in cfg:
                TARGET_WIDTH = max(480, min(1680, int(cfg["width"])))
            if "quality" in cfg:
                JPEG_QUALITY = max(25, min(90, int(cfg["quality"])))
        except Exception:
            pass


def _stop_handler(_signum: int, _frame: object) -> None:
    global running
    running = False


signal.signal(signal.SIGTERM, _stop_handler)
signal.signal(signal.SIGINT, _stop_handler)


def capture_jpeg_frame() -> bytes:
    did = cg.CGMainDisplayID()
    logical_w = float(cg.CGDisplayPixelsWide(did))
    logical_h = float(cg.CGDisplayPixelsHigh(did))

    ev = cg.CGEventCreate(None)
    pt = cg.CGEventGetLocation(ev)
    cg.CFRelease(ev)

    img_ref = cg.CGDisplayCreateImage(did)
    if not img_ref:
        raise RuntimeError("CGDisplayCreateImage returned NULL")
    try:
        w = int(cg.CGImageGetWidth(img_ref))
        h = int(cg.CGImageGetHeight(img_ref))
        bpr = int(cg.CGImageGetBytesPerRow(img_ref))
        provider = cg.CGImageGetDataProvider(img_ref)
        cf_data = cg.CGDataProviderCopyData(provider)
        try:
            ptr = cg.CFDataGetBytePtr(cf_data)
            length = int(cg.CFDataGetLength(cf_data))
            raw = ctypes.string_at(ptr, length)
        finally:
            cg.CFRelease(cf_data)
    finally:
        cg.CGImageRelease(img_ref)

    im = Image.frombuffer("RGBA", (w, h), raw, "raw", "BGRA", bpr, 1)
    out_w = min(TARGET_WIDTH, w)
    out_h = max(1, int(round(h * (out_w / w))))
    im = im.resize((out_w, out_h), Image.BILINEAR, reducing_gap=2.0).convert("RGB")

    # Draw crisp cursor arrow at current mouse location so phone sees exact pointer
    cx = int(max(0.0, min(1.0, pt.x / logical_w)) * out_w)
    cy = int(max(0.0, min(1.0, pt.y / logical_h)) * out_h)
    draw = ImageDraw.Draw(im)
    poly = [
        (cx, cy),
        (cx, cy + 16),
        (cx + 4, cy + 12),
        (cx + 9, cy + 18),
        (cx + 12, cy + 16),
        (cx + 7, cy + 10),
        (cx + 12, cy + 10),
    ]
    draw.polygon(poly, fill=(255, 255, 255), outline=(0, 0, 0))

    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=JPEG_QUALITY)
    return buf.getvalue()


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] == "--once":
        t0 = time.perf_counter()
        frame = capture_jpeg_frame()
        dt_ms = (time.perf_counter() - t0) * 1000
        print(f"bytes={len(frame)} ms={dt_ms:.1f}")
        return 0

    threading.Thread(target=_stdin_control_loop, daemon=True).start()
    interval = 1.0 / max(1.0, TARGET_FPS)
    out = sys.stdout.buffer
    while running:
        t0 = time.perf_counter()
        try:
            frame = capture_jpeg_frame()
            out.write(struct.pack(">I", len(frame)) + frame)
            out.flush()
        except BrokenPipeError:
            break
        except Exception as exc:
            print(f"screen_daemon error: {exc}", file=sys.stderr, flush=True)
            time.sleep(0.25)
            continue
        elapsed = time.perf_counter() - t0
        remain = interval - elapsed
        if remain > 0:
            time.sleep(remain)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
