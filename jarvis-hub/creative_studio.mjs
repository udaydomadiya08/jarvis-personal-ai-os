/**
 * F12: Creative Studio & Web Deploy Connectors.
 * Zero extra Mac weight downloads — uses local Kokoro TTS (:8788), ffmpeg, gh,
 * plus configurable remote endpoints (Windows RTX / Colab) for ComfyUI, Qwen Image, ACE-Step, Voicebox.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function getEndpointsPath() {
  return (
    process.env.JARVIS_CREATIVE_ENDPOINTS_PATH ||
    path.join(os.homedir(), ".jarvis", "creative-endpoints.json")
  );
}

function getCreativeOutDir() {
  const dir =
    process.env.JARVIS_CREATIVE_OUT_DIR ||
    path.join(os.homedir(), "Documents", "Jarvis-Creative");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadCreativeEndpoints() {
  const file = getEndpointsPath();
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    return {};
  }
}

export function saveCreativeEndpoints(updates = {}) {
  const file = getEndpointsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const current = loadCreativeEndpoints();
  const allowed = ["comfyui", "qwenImage", "acestep", "voicebox"];
  for (const key of allowed) {
    if (updates[key] !== undefined) {
      const val = String(updates[key] || "").trim();
      if (val && !/^https?:\/\//i.test(val)) {
        return { ok: false, reason: `${key} must start with http:// or https://` };
      }
      if (val) current[key] = val;
      else delete current[key];
    }
  }
  fs.writeFileSync(file, JSON.stringify(current, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch {}
  return { ok: true, endpoints: current };
}

export async function getCreativeConnectorsStatus() {
  const endpoints = loadCreativeEndpoints();
  let kokoroUp = false;
  try {
    const r = await fetch("http://127.0.0.1:8788/health", { signal: AbortSignal.timeout(1200) });
    kokoroUp = r.ok;
  } catch {}

  return {
    ok: true,
    local: {
      kokoroTts: { ready: kokoroUp, url: "http://127.0.0.1:8788" },
      ffmpeg: { ready: fs.existsSync("/opt/homebrew/bin/ffmpeg") },
      ghCli: { ready: fs.existsSync("/opt/homebrew/bin/gh") },
      vercelCli: { ready: fs.existsSync("/opt/homebrew/bin/vercel") || fs.existsSync("/usr/local/bin/vercel") },
      stitchWeb: { ready: true, url: "https://stitch.withgoogle.com" },
      dyadWeb: { ready: true, url: "https://www.dyad.sh" },
    },
    remoteEndpoints: {
      comfyui: endpoints.comfyui || null,
      qwenImage: endpoints.qwenImage || null,
      acestep: endpoints.acestep || null,
      voicebox: endpoints.voicebox || null,
    },
  };
}

export async function runCreativeAction(args = {}) {
  const action = String(args.action || "status").toLowerCase();
  const endpoints = loadCreativeEndpoints();

  if (action === "status") {
    return getCreativeConnectorsStatus();
  }

  if (action === "open_stitch") {
    await execFileAsync("/usr/bin/open", ["https://stitch.withgoogle.com"], { timeout: 5000 });
    return { ok: true, opened: "https://stitch.withgoogle.com" };
  }

  if (action === "open_dyad") {
    await execFileAsync("/usr/bin/open", ["https://www.dyad.sh"], { timeout: 5000 });
    return { ok: true, opened: "https://www.dyad.sh" };
  }

  if (action === "voiceover") {
    const text = String(args.text || "").trim();
    if (!text) return { ok: false, reason: "text is required for voiceover" };
    const ttsUrl = endpoints.voicebox || "http://127.0.0.1:8788/tts";
    const resp = await fetch(ttsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, voice: args.voice || "am_fenrir" }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!resp.ok) {
      return { ok: false, reason: `TTS failed (${resp.status})` };
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const outFile = path.join(getCreativeOutDir(), `voice-${Date.now()}.wav`);
    fs.writeFileSync(outFile, buf);
    return { ok: true, filePath: outFile, bytes: buf.length };
  }

  if (action === "render_short") {
    const audioPath = String(args.audioPath || "").trim();
    if (!audioPath || !fs.existsSync(audioPath)) {
      return { ok: false, reason: "Valid audioPath is required for render_short" };
    }
    const outFile = path.join(getCreativeOutDir(), `short-${Date.now()}.mp4`);
    const ffmpegBin = "/opt/homebrew/bin/ffmpeg";
    if (!fs.existsSync(ffmpegBin)) {
      return { ok: false, reason: "ffmpeg not found at /opt/homebrew/bin/ffmpeg" };
    }
    const imagePath = String(args.imagePath || "").trim();
    const ffArgs =
      imagePath && fs.existsSync(imagePath)
        ? ["-y", "-loop", "1", "-i", imagePath, "-i", audioPath, "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920", "-c:v", "libx264", "-tune", "stillimage", "-c:a", "aac", "-shortest", outFile]
        : ["-y", "-f", "lavfi", "-i", "color=c=#0b1020:s=1080x1920:r=24", "-i", audioPath, "-c:v", "libx264", "-c:a", "aac", "-shortest", outFile];
    await execFileAsync(ffmpegBin, ffArgs, { timeout: 60_000 });
    return { ok: true, filePath: outFile };
  }

  if (action === "comfy_prompt" || action === "qwen_image" || action === "music_gen") {
    const key =
      action === "comfy_prompt" ? "comfyui" : action === "qwen_image" ? "qwenImage" : "acestep";
    const url = endpoints[key];
    if (!url) {
      return {
        ok: false,
        needsEndpoint: key,
        reason: `${key} remote endpoint is not configured yet (set a free Colab or remote GPU URL via POST /api/creative/endpoints).`,
      };
    }
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: args.prompt || "", ...args }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await resp.text();
    return { ok: resp.ok, status: resp.status, response: text.slice(0, 1000) };
  }

  return { ok: false, reason: `Unsupported creative action: ${action}` };
}
