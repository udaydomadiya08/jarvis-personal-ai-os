/**
 * Upgrade #1: Two-Way Telegram Bot Remote Control.
 * Uses long-polling (works behind campus Wi-Fi/NAT without public webhooks)
 * and strictly authorizes ONLY the owner chatId saved in ~/.jarvis/telegram.json.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { handleUserPrompt } from "./ai_router.mjs";
import { runMacPowerAction } from "./mac_power.mjs";
import { buildMorningBriefing } from "./overnight_briefing.mjs";
import { listIntelTasks } from "./proactive_tasks.mjs";

function loadTelegramCfg() {
  const file =
    process.env.JARVIS_TELEGRAM_CONFIG_PATH ||
    path.join(os.homedir(), ".jarvis", "telegram.json");
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed?.botToken || !parsed?.chatId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function sendTelegramReply(botToken, chatId, text) {
  const clean = String(text || "").trim().slice(0, 3900);
  if (!botToken || !chatId || !clean) return false;
  try {
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: clean }),
      signal: AbortSignal.timeout(10_000),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export async function processTelegramUpdate(update, { ownerChatId, replyFn }) {
  const msg = update?.message;
  const chatId = msg?.chat?.id;
  const text = String(msg?.text || "").trim();
  if (!chatId || !text) return { handled: false, reason: "no_text" };

  if (String(chatId) !== String(ownerChatId)) {
    return { handled: false, reason: "unauthorized_chat" };
  }

  const lower = text.toLowerCase();
  let replyText = "";

  if (lower === "/start" || lower === "/help") {
    replyText = [
      "Jarvis Telegram Control Ready:",
      "/suggest — Full menu of things you can ask & copy-paste examples",
      "/briefing — Morning briefing + deadlines",
      "/tasks — Open WhatsApp/Gmail deadlines",
      "/lock — Lock Mac screen now",
      "/approve <id> or /reject <id>",
      "Or type any normal request to delegate to Jarvis.",
    ].join("\n");
  } else if (lower === "/suggest" || lower === "suggest" || lower === "suggestions") {
    replyText = [
      "Jarvis Feature Suggestions (just copy/type any of these):",
      "",
      "1. Deadlines & Comms:",
      "• /tasks — Open WhatsApp & Gmail deadlines",
      "• /briefing — Morning Briefing now",
      "• Scan my WhatsApp and Gmail for deadlines",
      "• Check my unread Gmail",
      "• Check my latest WhatsApp messages",
      "",
      "2. Assignments & Chrome AI:",
      "• Scan my recent attachments and summarize the latest file",
      "• Open ChatGPT in Chrome and help with <topic>",
      "• Read <filename> in Downloads and write a summary docx",
      "",
      "3. Delegation & Overnight:",
      "• Queue overnight research on <topic>",
      "• Ask Hermes to <coding/research task>",
      "",
      "4. Mac Power & Safety:",
      "• /lock — Lock Mac screen immediately",
      "• Sleep my Mac / Shutdown my Mac (asks /approve <id>)",
      "• /approve <id> or /reject <id>",
      "",
      "5. Second Brain & Creative:",
      "• Import my GitHub repos to Second Brain",
      "• Search my vault for <keyword>",
      "• Make a voiceover saying <text>",
    ].join("\n");
  } else if (lower === "/briefing") {
    const brief = await buildMorningBriefing();
    replyText = brief.briefing;
  } else if (lower === "/tasks") {
    const intel = listIntelTasks("open");
    const list = intel.tasks || [];
    replyText =
      list.length === 0
        ? "No open WhatsApp/Gmail deadlines right now."
        : list
            .slice(0, 8)
            .map((t) => `• [${t.senderOrGroup}] ${t.task} (due: ${t.deadline || "unspecified"})`)
            .join("\n");
  } else if (lower === "/lock") {
    const res = await runMacPowerAction({ action: "lock_screen" });
    replyText = res.ok ? "Mac screen locked." : `Lock failed: ${res.reason || "error"}`;
  } else {
    const normalized = text.replace(/^\/(approve|reject)\s+/i, "$1 ");
    const result = await handleUserPrompt(normalized, { seeScreen: false });
    replyText = result?.message?.text || "Done.";
    if (result?.approval?.id) {
      replyText += `\n\nReply "/approve ${result.approval.id}" or "/reject ${result.approval.id}".`;
    }
  }

  if (replyFn) await replyFn(replyText);
  return { handled: true, replyText };
}

export function startTelegramBotPoller() {
  if (process.env.JARVIS_DISABLE_TELEGRAM_POLLER === "1") {
    return () => {};
  }
  const cfg = loadTelegramCfg();
  if (!cfg || cfg.cloudBotActive) return () => {};

  let stopped = false;
  let offset = 0;

  async function loop() {
    while (!stopped) {
      try {
        const url = `https://api.telegram.org/bot${cfg.botToken}/getUpdates?timeout=25&offset=${offset}`;
        const resp = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (resp.ok) {
          const data = await resp.json();
          for (const upd of data?.result || []) {
            offset = Math.max(offset, Number(upd.update_id || 0) + 1);
            await processTelegramUpdate(upd, {
              ownerChatId: cfg.chatId,
              replyFn: (reply) => sendTelegramReply(cfg.botToken, cfg.chatId, reply),
            });
          }
        } else {
          await new Promise((r) => setTimeout(r, 4000));
        }
      } catch {
        if (!stopped) await new Promise((r) => setTimeout(r, 4000));
      }
    }
  }

  loop().catch(() => {});
  return () => {
    stopped = true;
  };
}
