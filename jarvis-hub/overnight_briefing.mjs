/**
 * F11: Overnight Queue & Morning Briefing (with optional Telegram delivery via OpenClaw or Bot API).
 */

import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { delegateToExternalAgent } from "./agent_bridge.mjs";
import { getCachedLaptopProfile } from "./laptop_profiler.mjs";
import { listIntelTasks } from "./proactive_tasks.mjs";
import { loadState } from "./store.mjs";
import { saveMemoryNote } from "../second-brain/vault.mjs";

const execFileAsync = promisify(execFile);

function getQueuePath() {
  const dataDir =
    process.env.JARVIS_DATA_DIR || path.join(os.homedir(), ".jarvis", "hub-data");
  fs.mkdirSync(dataDir, { recursive: true });
  return path.join(dataDir, "overnight-queue.json");
}

function loadQueue() {
  const file = getQueuePath();
  if (!fs.existsSync(file)) return { jobs: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return { jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [] };
  } catch {
    return { jobs: [] };
  }
}

function saveQueue(q) {
  fs.writeFileSync(getQueuePath(), JSON.stringify(q, null, 2), "utf8");
}

export function listOvernightTasks() {
  return { ok: true, ...loadQueue() };
}

export function enqueueOvernightTask({ title, prompt, agent = "openclaw" } = {}) {
  const cleanPrompt = String(prompt || title || "").trim();
  if (!cleanPrompt) return { ok: false, reason: "prompt is required" };
  const cleanTitle = String(title || cleanPrompt.slice(0, 60)).trim();
  const q = loadQueue();
  const job = {
    id: `ov_${crypto.randomBytes(4).toString("hex")}`,
    title: cleanTitle,
    prompt: cleanPrompt,
    agent: agent === "hermes" ? "hermes" : "openclaw",
    status: "queued",
    output: "",
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  q.jobs.unshift(job);
  q.jobs = q.jobs.slice(0, 50);
  saveQueue(q);
  return { ok: true, job };
}

export async function runNextOvernightTask() {
  const q = loadQueue();
  const next = q.jobs.find((j) => j.status === "queued");
  if (!next) return { ok: true, ran: false, reason: "No queued overnight jobs." };

  next.status = "running";
  saveQueue(q);

  const res = await delegateToExternalAgent({
    agent: next.agent,
    prompt: next.prompt,
    timeoutMs: 60_000,
  });

  next.status = res.ok ? "completed" : "failed";
  next.output = res.ok ? res.output : res.reason || "Failed";
  next.completedAt = new Date().toISOString();
  saveQueue(q);

  if (res.ok && next.output) {
    saveMemoryNote({
      folder: "40-Logs",
      title: `Overnight - ${next.title}`,
      body: `Agent: ${next.agent}\nPrompt: ${next.prompt}\n\n## Result\n${next.output}`,
      source: "overnight-queue",
      tags: ["overnight", next.agent],
    });
  }

  return { ok: res.ok, ran: true, job: next };
}

export async function buildMorningBriefing() {
  const state = loadState();
  const intel = listIntelTasks("open");
  const queue = loadQueue();
  const profile = await getCachedLaptopProfile();

  const pendingApprovals = (state.approvals || []).filter((a) => a.status === "pending");
  const completedOvernight = queue.jobs.filter((j) => j.status === "completed");
  const queuedOvernight = queue.jobs.filter((j) => j.status === "queued");

  const lines = [
    `Good morning Uday. Here is your Jarvis Morning Briefing:`,
    `- Open WhatsApp/Gmail Deadlines: ${(intel.tasks || []).length}`,
  ];

  for (const t of (intel.tasks || []).slice(0, 3)) {
    lines.push(`  • [${t.senderOrGroup}] ${t.task} (due: ${t.deadline || "unspecified"})`);
  }

  lines.push(`- Overnight Jobs: ${completedOvernight.length} completed, ${queuedOvernight.length} queued`);
  for (const j of completedOvernight.slice(0, 2)) {
    lines.push(`  • ${j.title}: ${String(j.output || "").slice(0, 90)}`);
  }

  lines.push(`- Pending Phone Approvals: ${pendingApprovals.length}`);
  if (profile) {
    lines.push(`- Mac Health: ${profile.diskFreeGb ?? "?"} GB free SSD · ${profile.totalRamGb ?? "?"} GB RAM`);
  }

  const text = lines.join("\n");
  return {
    ok: true,
    briefing: text,
    counts: {
      openDeadlines: (intel.tasks || []).length,
      completedOvernight: completedOvernight.length,
      pendingApprovals: pendingApprovals.length,
    },
  };
}

function loadTelegramConfig() {
  const file =
    process.env.JARVIS_TELEGRAM_CONFIG_PATH ||
    path.join(os.homedir(), ".jarvis", "telegram.json");
  if (!fs.existsSync(file)) return { file, botToken: null, chatId: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    return {
      file,
      botToken: parsed.botToken || null,
      chatId: parsed.chatId || null,
      botUsername: parsed.botUsername || null,
    };
  } catch {
    return { file, botToken: null, chatId: null };
  }
}

export async function deliverTelegramBriefing(text) {
  const msg = String(text || "").trim();
  if (!msg) return { ok: false, reason: "Briefing text is empty." };

  const cfg = loadTelegramConfig();
  const botToken = process.env.TELEGRAM_BOT_TOKEN || cfg.botToken;
  let chatId = process.env.TELEGRAM_CHAT_ID || cfg.chatId;

  if (botToken && !chatId) {
    try {
      const upd = await fetch(`https://api.telegram.org/bot${botToken}/getUpdates`, {
        signal: AbortSignal.timeout(8_000),
      }).then((r) => r.json());
      const foundId = upd?.result?.slice(-1)?.[0]?.message?.chat?.id;
      if (foundId) {
        chatId = foundId;
        fs.writeFileSync(
          cfg.file,
          JSON.stringify({ botToken, chatId, botUsername: cfg.botUsername }, null, 2),
          { mode: 0o600 }
        );
      }
    } catch {}
  }

  if (botToken && chatId) {
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: msg }),
      signal: AbortSignal.timeout(10_000),
    });
    if (resp.ok) {
      return { ok: true, deliveredVia: "telegram-bot-api", chatId };
    }
  }
  if (botToken && !chatId) {
    return {
      ok: false,
      reason: `Send "hi" once to @${cfg.botUsername || "your_bot"} on Telegram so Jarvis can lock your chat ID.`,
    };
  }

  const openclawBin = process.env.JARVIS_OPENCLAW_BIN || "/opt/homebrew/bin/openclaw";
  if (fs.existsSync(openclawBin)) {
    try {
      await execFileAsync(openclawBin, ["message", "send", "--channel", "telegram", "-m", msg], {
        timeout: 15_000,
      });
      return { ok: true, deliveredVia: "openclaw-telegram" };
    } catch (err) {
      return {
        ok: false,
        deliveredVia: "openclaw-telegram",
        reason: String(err?.stderr || err?.message || err).slice(0, 220),
      };
    }
  }

  return {
    ok: false,
    reason: "Telegram not configured yet (set TELEGRAM_BOT_TOKEN+TELEGRAM_CHAT_ID or pair Telegram in `openclaw`).",
  };
}
