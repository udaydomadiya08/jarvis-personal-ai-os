/**
 * Safe macOS Power & Process Control for Project JARVIS.
 * - Non-destructive controls (lock_screen, sleep, wake_display, list_apps) execute immediately.
 * - High-impact controls (shutdown, restart, logout, force_quit) require explicit approval
 *   in the Approval Queue before executing cleanly.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runAppleScript } from "./mac_bridge.mjs";

const execFileAsync = promisify(execFile);

export const HIGH_IMPACT_POWER_ACTIONS = new Set([
  "shutdown",
  "restart",
  "logout",
  "force_quit",
]);

function escapeAs(str) {
  return String(str || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export async function runMacPowerAction({ action, app = "" } = {}) {
  const act = String(action || "").toLowerCase().trim();
  const dryRun = process.env.JARVIS_POWER_DRY_RUN === "1";

  if (act === "list_apps") {
    if (dryRun) return { ok: true, apps: ["Google Chrome", "Finder"] };
    const out = await runAppleScript(
      'tell application "System Events" to get name of every application process whose background only is false'
    );
    const apps = out
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return { ok: true, apps };
  }

  if (act === "lock_screen" || act === "lock") {
    if (!dryRun) {
      await execFileAsync("/usr/bin/pmset", ["displaysleepnow"], { timeout: 5000 });
    }
    return { ok: true, action: "lock_screen", detail: "Mac display locked/sleeping." };
  }

  if (act === "sleep") {
    if (!dryRun) {
      setTimeout(() => {
        execFile("/usr/bin/pmset", ["sleepnow"], () => {});
      }, 450);
    }
    return { ok: true, action: "sleep", detail: "Putting Mac to sleep." };
  }

  if (act === "wake_display" || act === "wake") {
    if (!dryRun) {
      await execFileAsync("/usr/bin/caffeinate", ["-u", "-t", "2"], { timeout: 4000 });
    }
    return { ok: true, action: "wake_display", detail: "Woke Mac display." };
  }

  if (act === "shutdown") {
    if (!dryRun) {
      setTimeout(() => {
        execFile(
          "/usr/bin/osascript",
          ["-e", 'tell application "System Events" to shut down'],
          () => {}
        );
      }, 600);
    }
    return { ok: true, action: "shutdown", detail: "Mac shutdown initiated." };
  }

  if (act === "restart") {
    if (!dryRun) {
      setTimeout(() => {
        execFile(
          "/usr/bin/osascript",
          ["-e", 'tell application "System Events" to restart'],
          () => {}
        );
      }, 600);
    }
    return { ok: true, action: "restart", detail: "Mac restart initiated." };
  }

  if (act === "logout") {
    if (!dryRun) {
      setTimeout(() => {
        execFile(
          "/usr/bin/osascript",
          ["-e", 'tell application "System Events" to log out'],
          () => {}
        );
      }, 600);
    }
    return { ok: true, action: "logout", detail: "macOS logout initiated." };
  }

  if (act === "force_quit") {
    const targetApp = String(app || "").trim();
    if (!targetApp) {
      return { ok: false, error: "app name required for force_quit" };
    }
    if (!dryRun) {
      const safe = escapeAs(targetApp);
      const pidOut = await runAppleScript(
        `tell application "System Events" to get unix id of first application process whose name is "${safe}"`
      );
      const pid = Number(pidOut.trim());
      if (!Number.isInteger(pid) || pid <= 1) {
        return { ok: false, error: `Could not find running app PID for ${targetApp}` };
      }
      process.kill(pid, "SIGTERM");
    }
    return {
      ok: true,
      action: "force_quit",
      app: targetApp,
      detail: `Closed ${targetApp}.`,
    };
  }

  return { ok: false, error: `Unsupported mac_power action: ${act}` };
}
