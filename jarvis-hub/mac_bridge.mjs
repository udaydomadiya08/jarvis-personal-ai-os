/**
 * macOS & YouTube control bridge, live screen capture, and input injector.
 * Uses built-in macOS tools (osascript, screencapture, open, Quartz/python3)
 * with zero heavy third-party binary requirements.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAC_INPUT_SCRIPT = path.join(__dirname, "mac_input.py");
const INPUT_DAEMON_SCRIPT = path.join(__dirname, "input_daemon.py");
const SCREEN_DAEMON_SCRIPT = path.join(__dirname, "screen_daemon.py");
const TTS_PYTHON = path.join(os.homedir(), ".jarvis", "tts-venv", "bin", "python");
const execFileAsync = promisify(execFile);

let daemonProc = null;
let daemonBuf = "";
const daemonWaiters = [];

function ensureInputDaemon() {
  if (daemonProc && daemonProc.exitCode === null && !daemonProc.killed) {
    return daemonProc;
  }
  daemonProc = spawn("/usr/bin/python3", [INPUT_DAEMON_SCRIPT], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  daemonBuf = "";
  daemonProc.stdout.on("data", (chunk) => {
    daemonBuf += chunk.toString("utf8");
    let nl;
    while ((nl = daemonBuf.indexOf("\n")) >= 0) {
      const line = daemonBuf.slice(0, nl).trim();
      daemonBuf = daemonBuf.slice(nl + 1);
      const waiter = daemonWaiters.shift();
      if (waiter) {
        try {
          waiter.resolve(JSON.parse(line));
        } catch (err) {
          waiter.reject(err);
        }
      }
    }
  });
  daemonProc.on("exit", () => {
    while (daemonWaiters.length) {
      daemonWaiters.shift().reject(new Error("input daemon exited"));
    }
    daemonProc = null;
  });
  return daemonProc;
}

function runDaemonCmd(cmd) {
  const proc = ensureInputDaemon();
  return new Promise((resolve, reject) => {
    daemonWaiters.push({ resolve, reject });
    proc.stdin.write(JSON.stringify(cmd) + "\n");
  });
}

function runCmd(bin, args, timeout = 8000) {
  return execFileAsync(bin, args, { timeout });
}

export async function runAppleScript(script) {
  const { stdout } = await runCmd("/usr/bin/osascript", ["-e", script]);
  return stdout.trim();
}

export async function captureScreenJpeg(maxWidth = 960) {
  const outPath = path.join(os.tmpdir(), "jarvis_screen.jpg");
  // -x: mute shutter sound, -C: capture visible Mac cursor, -t jpg: JPEG output
  await runCmd("/usr/sbin/screencapture", ["-x", "-C", "-t", "jpg", outPath], 5000);
  // Resize on the fly with built-in macOS sips so mobile streaming stays fast
  await runCmd("/usr/bin/sips", ["-Z", String(maxWidth), outPath], 5000);
  return fs.readFileSync(outPath);
}

/**
 * Start a continuous in-memory screen stream via CoreGraphics + Pillow (zero disk writes).
 * Calls onFrame(Buffer) for each JPEG frame and returns a stop() cleanup function.
 */
export function startScreenStream(onFrame, { fps = 12, width = 1024, quality = 58 } = {}) {
  // Briefly assert user-activity wake so display wakes if dimmed while away
  execFileAsync("/usr/bin/caffeinate", ["-u", "-t", "2"]).catch(() => {});
  const proc = spawn(TTS_PYTHON, [SCREEN_DAEMON_SCRIPT], {
    env: {
      ...process.env,
      JARVIS_STREAM_FPS: String(fps),
      JARVIS_STREAM_WIDTH: String(width),
      JARVIS_STREAM_QUALITY: String(quality),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let buf = Buffer.alloc(0);
  proc.stdout.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const frameLen = buf.readUInt32BE(0);
      if (frameLen <= 0 || frameLen > 10 * 1024 * 1024) {
        buf = Buffer.alloc(0);
        break;
      }
      if (buf.length < 4 + frameLen) break;
      const frame = buf.subarray(4, 4 + frameLen);
      buf = buf.subarray(4 + frameLen);
      onFrame(frame);
    }
  });

  const stop = () => {
    if (!proc.killed && proc.exitCode === null) {
      proc.kill("SIGTERM");
    }
  };
  stop.setQuality = (nextWidth, nextQuality) => {
    if (!proc.killed && proc.exitCode === null && proc.stdin.writable) {
      proc.stdin.write(JSON.stringify({ width: nextWidth, quality: nextQuality }) + "\n");
    }
  };
  return stop;
}

const SPECIAL_KEY_CODES = {
  Return: 36,
  Tab: 48,
  Space: 49,
  BackSpace: 51,
  Escape: 53,
  Left: 123,
  Right: 124,
  Down: 125,
  Up: 126,
};

export async function checkScreenInputTrusted() {
  const { stdout } = await runCmd("/usr/bin/python3", [MAC_INPUT_SCRIPT, "check"], 5000);
  return stdout.trim();
}

const GESTURE_SCRIPTS = {
  Spotlight: 'tell application "System Events" to key code 49 using {command down}',
  ToggleDock: 'tell application "System Events" to keystroke "d" using {command down, option down}',
  MissionControl: 'tell application "System Events" to key code 126 using {control down}',
  AppExpose: 'tell application "System Events" to key code 125 using {control down}',
  SpaceLeft: 'tell application "System Events" to key code 123 using {control down}',
  SpaceRight: 'tell application "System Events" to key code 124 using {control down}',
  BrowserBack: 'tell application "System Events" to keystroke "[" using {command down}',
  BrowserForward: 'tell application "System Events" to keystroke "]" using {command down}',
  CmdC: 'tell application "System Events" to keystroke "c" using {command down}',
  CmdV: 'tell application "System Events" to keystroke "v" using {command down}',
  CmdA: 'tell application "System Events" to keystroke "a" using {command down}',
  CmdW: 'tell application "System Events" to keystroke "w" using {command down}',
};

export async function sendScreenInput({
  type,
  normX = 0.5,
  normY = 0.5,
  dx = 0,
  dy = 0,
  deltaY = 0,
  deltaX = 0,
  text = "",
  specialKey = "",
}) {
  if (
    type === "scroll" ||
    type === "move_delta" ||
    type === "click_here" ||
    type === "click" ||
    type === "double" ||
    type === "right" ||
    type === "move"
  ) {
    return runDaemonCmd({
      type,
      normX: Math.max(0, Math.min(1, Number(normX))),
      normY: Math.max(0, Math.min(1, Number(normY))),
      dx: Number(dx),
      dy: Number(dy),
      deltaY: Number(deltaY),
      deltaX: Number(deltaX),
    });
  }

  if (type === "special" && specialKey in GESTURE_SCRIPTS) {
    await runAppleScript(GESTURE_SCRIPTS[specialKey]);
    return { ok: true, method: `applescript-${specialKey}` };
  }

  if (type === "special" && specialKey in SPECIAL_KEY_CODES) {
    const code = SPECIAL_KEY_CODES[specialKey];
    await runAppleScript(`tell application "System Events" to key code ${code}`);
    return { ok: true, method: `applescript-keycode-${specialKey}` };
  }

  if (type === "key" && text) {
    const safe = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    await runAppleScript(`tell application "System Events" to keystroke "${safe}"`);
    return { ok: true, method: "applescript-keystroke" };
  }

  throw new Error(`Unsupported input type: ${type}`);
}

export async function executeMacVoiceAction(prompt) {
  const lower = prompt.toLowerCase().trim();

  if (lower.includes("open youtube") || lower.startsWith("youtube ")) {
    const query = lower
      .replace(/^open youtube\s*/i, "")
      .replace(/^youtube\s*/i, "")
      .replace(/^search\s*/i, "")
      .trim();
    const url = query
      ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
      : "https://www.youtube.com";
    await runCmd("/usr/bin/open", [url]);
    return {
      handled: true,
      reply: query
        ? `Opened YouTube on your Mac searching for "${query}".`
        : "Opened YouTube on your Mac.",
    };
  }

  if (/\b(scroll down|next page|down)\b/.test(lower)) {
    await sendScreenInput({ type: "scroll", deltaY: 1 });
    return { handled: true, reply: "Scrolled down on your Mac." };
  }

  if (/\b(scroll up|previous|up)\b/.test(lower)) {
    await sendScreenInput({ type: "scroll", deltaY: -1 });
    return { handled: true, reply: "Scrolled up on your Mac." };
  }

  if (/\b(pause|play|resume)\b/.test(lower) && /\b(video|youtube|music|media)\b/.test(lower)) {
    await runAppleScript('tell application "System Events" to keystroke space');
    return { handled: true, reply: "Toggled play/pause on your Mac." };
  }

  if (lower.includes("volume up")) {
    await runAppleScript(
      "set volume output volume ((output volume of (get volume settings)) + 15)"
    );
    return { handled: true, reply: "Increased Mac volume." };
  }

  if (lower.includes("volume down")) {
    await runAppleScript(
      "set volume output volume ((output volume of (get volume settings)) - 15)"
    );
    return { handled: true, reply: "Decreased Mac volume." };
  }

  if (lower.includes("mute")) {
    await runAppleScript("set volume with output muted");
    return { handled: true, reply: "Muted Mac audio." };
  }

  if (lower.startsWith("type ")) {
    const text = prompt.trim().slice(5);
    if (text) {
      await sendScreenInput({ type: "key", text });
      return { handled: true, reply: `Typed "${text}" on your Mac.` };
    }
  }

  if (/\b(press enter|hit enter)\b/.test(lower)) {
    await sendScreenInput({ type: "special", specialKey: "Return" });
    return { handled: true, reply: "Pressed Enter." };
  }

  if (/\b(press escape|hit escape)\b/.test(lower)) {
    await sendScreenInput({ type: "special", specialKey: "Escape" });
    return { handled: true, reply: "Pressed Escape." };
  }

  if (lower === "click" || lower === "click here") {
    await sendScreenInput({ type: "click_here" });
    return { handled: true, reply: "Clicked at cursor." };
  }

  if (lower.includes("mission control") || lower.includes("show windows")) {
    await sendScreenInput({ type: "special", specialKey: "MissionControl" });
    return { handled: true, reply: "Opened Mission Control." };
  }

  if (lower.includes("toggle dock") || lower.includes("show dock") || lower.includes("hide dock")) {
    await sendScreenInput({ type: "special", specialKey: "ToggleDock" });
    return { handled: true, reply: "Toggled Mac Dock." };
  }

  if (lower === "spotlight" || lower === "open spotlight") {
    await sendScreenInput({ type: "special", specialKey: "Spotlight" });
    return { handled: true, reply: "Opened Spotlight." };
  }

  if (lower.includes("close tab")) {
    await sendScreenInput({ type: "special", specialKey: "CmdW" });
    return { handled: true, reply: "Closed current tab." };
  }

  if (lower.includes("new tab")) {
    await runAppleScript('tell application "System Events" to keystroke "t" using {command down}');
    return { handled: true, reply: "Opened a new tab." };
  }

  if (lower.includes("switch tab") || lower.includes("next tab")) {
    await runAppleScript('tell application "System Events" to key code 48 using {control down}');
    return { handled: true, reply: "Switched tab." };
  }

  if (lower.includes("go back")) {
    await sendScreenInput({ type: "special", specialKey: "BrowserBack" });
    return { handled: true, reply: "Went back." };
  }

  if (lower.includes("go forward")) {
    await sendScreenInput({ type: "special", specialKey: "BrowserForward" });
    return { handled: true, reply: "Went forward." };
  }

  if (lower === "copy") {
    await sendScreenInput({ type: "special", specialKey: "CmdC" });
    return { handled: true, reply: "Copied selection." };
  }

  if (lower === "paste") {
    await sendScreenInput({ type: "special", specialKey: "CmdV" });
    return { handled: true, reply: "Pasted." };
  }

  if (lower.startsWith("search ") || lower.startsWith("google ")) {
    const q = prompt.trim().replace(/^(search|google)\s+/i, "").trim();
    if (q) {
      await runCmd("/usr/bin/open", [`https://www.google.com/search?q=${encodeURIComponent(q)}`]);
      return { handled: true, reply: `Searched Google for "${q}" on your Mac.` };
    }
  }

  const openAppMatch = lower.match(/^open\s+([a-z0-9 ._-]{2,40})$/i);
  if (openAppMatch) {
    const appName = openAppMatch[1].trim();
    await runCmd("/usr/bin/open", ["-a", appName]);
    return { handled: true, reply: `Opened ${appName} on your Mac.` };
  }

  return { handled: false };
}
