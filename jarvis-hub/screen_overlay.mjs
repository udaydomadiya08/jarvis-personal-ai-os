/**
 * Native macOS click-through screen overlay (ring, box, arrow, label).
 * Binary compiled from scripts/sunday_overlay.m to ~/.jarvis/bin/sunday_overlay.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function getOverlayBinPath() {
  return path.join(os.homedir(), ".jarvis", "bin", "sunday_overlay");
}

async function ensureOverlayBinary() {
  const bin = getOverlayBinPath();
  if (fs.existsSync(bin)) return bin;
  const src = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    "..",
    "scripts",
    "sunday_overlay.m"
  );
  if (!fs.existsSync(src)) return null;
  fs.mkdirSync(path.dirname(bin), { recursive: true, mode: 0o700 });
  try {
    await execFileAsync("clang", ["-fobjc-arc", "-framework", "Cocoa", src, "-o", bin], {
      timeout: 15_000,
    });
    return bin;
  } catch {
    return null;
  }
}

export async function drawScreenOverlay(spec = {}) {
  const bin = await ensureOverlayBinary();
  if (!bin) {
    return { ok: false, reason: "sunday_overlay binary unavailable" };
  }
  const cleanSpec = {
    type: String(spec.type || "ring"),
    x: Number.isFinite(Number(spec.x)) ? Number(spec.x) : 0.5,
    y: Number.isFinite(Number(spec.y)) ? Number(spec.y) : 0.5,
    w: Number.isFinite(Number(spec.w)) ? Number(spec.w) : 0.15,
    h: Number.isFinite(Number(spec.h)) ? Number(spec.h) : 0.08,
    x2: Number.isFinite(Number(spec.x2)) ? Number(spec.x2) : 0.6,
    y2: Number.isFinite(Number(spec.y2)) ? Number(spec.y2) : 0.6,
    radius: Number.isFinite(Number(spec.radius)) ? Number(spec.radius) : 46,
    label: String(spec.label || "").slice(0, 80),
    color: String(spec.color || "cyan"),
    durationMs: Math.max(800, Math.min(15000, Number(spec.durationMs) || 4500)),
  };

  try {
    const child = spawn(bin, [JSON.stringify(cleanSpec)], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return { ok: true, overlay: cleanSpec };
  } catch (err) {
    return { ok: false, reason: err?.message || "Failed to launch overlay" };
  }
}

export async function captureScreenRegionJpeg({ x = 0, y = 0, w = 0.3, h = 0.3 } = {}) {
  try {
    const { stdout } = await execFileAsync(
      "osascript",
      ["-e", 'tell application "Finder" to get bounds of window of desktop'],
      { timeout: 3000 }
    );
    const parts = String(stdout || "").trim().split(",").map((n) => Number(n.trim()));
    const sw = parts[2] > 0 ? parts[2] : 1440;
    const sh = parts[3] > 0 ? parts[3] : 900;

    const rx = Math.round(x >= 0 && x <= 1 ? x * sw : x);
    const ry = Math.round(y >= 0 && y <= 1 ? y * sh : y);
    const rw = Math.max(40, Math.round(w >= 0 && w <= 1 ? w * sw : w));
    const rh = Math.max(40, Math.round(h >= 0 && h <= 1 ? h * sh : h));

    const tmpFile = path.join(os.tmpdir(), `sunday_area_${Date.now()}.jpg`);
    await execFileAsync(
      "screencapture",
      ["-x", "-t", "jpg", `-R${rx},${ry},${rw},${rh}`, tmpFile],
      { timeout: 5000 }
    );
    const b64 = fs.readFileSync(tmpFile).toString("base64");
    fs.rmSync(tmpFile, { force: true });
    return { ok: true, base64: b64, region: { x: rx, y: ry, w: rw, h: rh } };
  } catch (err) {
    return { ok: false, reason: err?.message || "Area capture failed" };
  }
}
