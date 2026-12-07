/**
 * Upgrade #2: Scheduled Morning (06:00) & Evening (21:00) Autopilot.
 * Runs inside jarvis-hub, tracks daily slots in autopilot-state.json so it never double-fires,
 * pushes Morning Briefing + Evening Deadline Check-in to Telegram & Hub.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import {
  buildMorningBriefing,
  deliverTelegramBriefing,
  runNextOvernightTask,
} from "./overnight_briefing.mjs";
import { scanForTasksAndDeadlines } from "./proactive_tasks.mjs";
import { appendMessage, loadState } from "./store.mjs";

function getAutopilotStatePath() {
  const dataDir =
    process.env.JARVIS_DATA_DIR || path.join(os.homedir(), ".jarvis", "hub-data");
  fs.mkdirSync(dataDir, { recursive: true });
  return path.join(dataDir, "autopilot-state.json");
}

function loadAutopilotState() {
  const file = getAutopilotStatePath();
  if (!fs.existsSync(file)) return { lastMorningDate: "", lastEveningDate: "" };
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    return { lastMorningDate: "", lastEveningDate: "" };
  }
}

function saveAutopilotState(st) {
  fs.writeFileSync(getAutopilotStatePath(), JSON.stringify(st, null, 2), "utf8");
}

function localDayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export async function runAutopilotTick(now = new Date(), { dryRun = false } = {}) {
  const day = localDayKey(now);
  const hour = now.getHours();
  const apState = loadAutopilotState();
  const actions = [];

  // 06:00+ Morning Briefing + Overnight runner
  if (hour >= 6 && hour < 14 && apState.lastMorningDate !== day) {
    apState.lastMorningDate = day;
    saveAutopilotState(apState);
    if (!dryRun) {
      await runNextOvernightTask().catch(() => {});
      const brief = await buildMorningBriefing();
      await deliverTelegramBriefing(brief.briefing).catch(() => {});
      const hubState = loadState();
      appendMessage({
        role: "assistant",
        text: brief.briefing,
        model: "autopilot-morning",
        mode: hubState.mode,
        silent: hubState.mode === "class" || hubState.mode === "meeting",
      });
    }
    actions.push("morning_briefing");
  }

  // 21:00+ Evening Deadline Check-in + Private GitHub Vault Backup
  if (hour >= 21 && apState.lastEveningDate !== day) {
    apState.lastEveningDate = day;
    saveAutopilotState(apState);
    if (!dryRun) {
      const backupScript = path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        "..",
        "scripts",
        "backup_vault_github.sh"
      );
      if (fs.existsSync(backupScript)) {
        execFileAsync("/bin/zsh", [backupScript], { timeout: 30_000 }).catch(() => {});
      }
      const scan = await scanForTasksAndDeadlines({ includeGmail: false });
      if ((scan.openTasks || []).length > 0) {
        const msg = `Evening Check-in: ${scan.reminderText}`;
        await deliverTelegramBriefing(msg).catch(() => {});
        const hubState = loadState();
        appendMessage({
          role: "assistant",
          text: msg,
          model: "autopilot-evening",
          mode: hubState.mode,
          silent: hubState.mode === "class" || hubState.mode === "meeting" || hubState.mode === "night",
        });
      }
    }
    actions.push("evening_checkin");
  }

  return { ok: true, day, hour, actions };
}

export function startAutopilotScheduler() {
  if (process.env.JARVIS_DISABLE_AUTOPILOT === "1") {
    return () => {};
  }
  const timer = setInterval(() => {
    runAutopilotTick(new Date()).catch(() => {});
  }, 10 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
