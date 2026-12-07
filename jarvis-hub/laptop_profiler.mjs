/**
 * Laptop profiler and live screen-context reader for Project JARVIS.
 * Learns installed apps, CLIs, hardware constraints (8 GB RAM / SSD floor),
 * and reads the active Mac window + Chrome tab URL in ~50ms.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { saveMemoryNote } from "../second-brain/vault.mjs";

const execFileAsync = promisify(execFile);

const PROFILE_CACHE_PATH = path.join(os.homedir(), ".jarvis", "laptop-profile.json");

function listInstalledApps() {
  const apps = new Set();
  for (const dir of ["/Applications", "/System/Applications", path.join(os.homedir(), "Applications")]) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith(".app")) apps.add(entry.replace(/\.app$/, ""));
    }
  }
  return Array.from(apps).sort();
}

async function detectAvailableClis() {
  const names = ["openclaw", "hermes", "omniroute", "ollama", "ffmpeg", "gh", "node", "python3", "cloudflared", "tailscale"];
  const found = [];
  for (const name of names) {
    try {
      await execFileAsync("/usr/bin/which", [name], { timeout: 1500 });
      found.push(name);
    } catch {
      // also check ~/.local/bin and /opt/homebrew/bin
      if (
        fs.existsSync(path.join(os.homedir(), ".local", "bin", name)) ||
        fs.existsSync(path.join("/opt/homebrew/bin", name))
      ) {
        found.push(name);
      }
    }
  }
  return found;
}

export async function scanLaptopProfile({ saveToVault = true } = {}) {
  const apps = listInstalledApps();
  const clis = await detectAvailableClis();
  const totalRamGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;

  let diskFreeGb = null;
  try {
    const { stdout } = await execFileAsync("/bin/df", ["-k", "/"], { timeout: 2000 });
    const parts = stdout.trim().splitlines?.() || stdout.trim().split(/\r?\n/);
    const cols = (parts[1] || "").trim().split(/\s+/);
    if (cols[3]) diskFreeGb = Math.round((Number(cols[3]) / 1024 / 1024) * 10) / 10;
  } catch {}

  const profile = {
    scannedAt: new Date().toISOString(),
    hostname: os.hostname(),
    arch: os.arch(),
    totalRamGb,
    diskFreeGb,
    installedApps: apps,
    installedClis: clis,
    workspaceProjects: fs.existsSync(path.join(os.homedir(), "Documents"))
      ? fs.readdirSync(path.join(os.homedir(), "Documents")).slice(0, 25)
      : [],
  };

  fs.mkdirSync(path.dirname(PROFILE_CACHE_PATH), { recursive: true });
  fs.writeFileSync(PROFILE_CACHE_PATH, JSON.stringify(profile, null, 2), "utf8");

  if (saveToVault) {
    saveMemoryNote({
      folder: "30-Knowledge",
      title: "Laptop Hardware & App Profile",
      body: [
        `- **Host:** ${profile.hostname} (${profile.arch}, ${profile.totalRamGb} GB RAM, ${profile.diskFreeGb ?? "?"} GB free)`,
        `- **CLIs:** ${clis.join(", ")}`,
        `- **Apps (${apps.length}):** ${apps.slice(0, 40).join(", ")}`,
      ].join("\n"),
      source: "laptop-profiler",
      tags: ["laptop", "hardware", "profile"],
    });
  }
  return profile;
}

export async function getCachedLaptopProfile() {
  if (fs.existsSync(PROFILE_CACHE_PATH)) {
    try {
      const cached = JSON.parse(fs.readFileSync(PROFILE_CACHE_PATH, "utf8"));
      if (Date.now() - Date.parse(cached.scannedAt || 0) < 6 * 3600 * 1000) {
        return cached;
      }
    } catch {}
  }
  return scanLaptopProfile({ saveToVault: false });
}

export async function getLiveScreenContext() {
  const script = `
tell application "System Events"
  set frontApp to name of first application process whose frontmost is true
  set winTitle to ""
  try
    set winTitle to name of front window of application process frontApp
  end try
end tell
set chromeUrl to ""
set chromeTitle to ""
if frontApp is "Google Chrome" then
  try
    tell application "Google Chrome"
      set chromeUrl to URL of active tab of front window
      set chromeTitle to title of active tab of front window
    end tell
  end try
end if
return frontApp & "||" & winTitle & "||" & chromeTitle & "||" & chromeUrl
`;
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", ["-e", script], {
      timeout: 2500,
    });
    const [frontApp = "", winTitle = "", chromeTitle = "", chromeUrl = ""] = stdout
      .trim()
      .split("||");
    return { frontApp, winTitle, chromeTitle, chromeUrl };
  } catch {
    return { frontApp: "unknown", winTitle: "", chromeTitle: "", chromeUrl: "" };
  }
}
