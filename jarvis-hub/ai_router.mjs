/**
 * Jarvis Central Intelligence router.
 * Handles modes (Normal/Class/Meeting/Focus/Night), approval gating for external writes,
 * Second Brain explicit commands, and routes all tasks through the AI-First Brain engine
 * (Google Gemini / Groq / OpenRouter / OmniRoute -> local Ollama fallback).
 */

import { getAiKeysStatus, loadAiKeys } from "./ai_keys.mjs";
import { runAgentBrain } from "./brain_engine.mjs";
import { sendApprovedCommsMessage } from "./comms_triage.mjs";
import { scanLaptopProfile } from "./laptop_profiler.mjs";
import { runMacPowerAction } from "./mac_power.mjs";
import {
  addTaskLog,
  appendMessage,
  decideApproval,
  getChatThread,
  loadState,
  queueApproval,
  setMode,
  updateChatRollingSummary,
  VALID_MODES,
} from "./store.mjs";
import {
  getVaultStats,
  saveMemoryNote,
  syncChromeBookmarks,
} from "../second-brain/vault.mjs";

function detectModeSwitch(lower) {
  for (const mode of VALID_MODES) {
    if (
      lower.includes(`${mode} mode`) ||
      lower === `enable ${mode}` ||
      lower === `switch to ${mode}`
    ) {
      return mode;
    }
  }
  if (lower.includes("in class") || lower.includes("going to class")) {
    return "class";
  }
  if (lower.includes("in meeting")) {
    return "meeting";
  }
  return null;
}

function summarizeAwayActivity(state) {
  const recentTasks = state.tasks.slice(0, 8);
  const recentSilent = state.messages
    .filter((m) => m.silent || m.role === "assistant")
    .slice(-6);
  const pending = state.approvals.filter((a) => a.status === "pending");

  const lines = [];
  lines.push(`Current mode: ${state.mode.toUpperCase()}.`);
  lines.push(`Pending approvals waiting for you: ${pending.length}.`);
  if (recentTasks.length > 0) {
    lines.push(
      "Recent tasks:\n" +
        recentTasks
          .map((t) => `- [${t.status}] ${t.title}${t.detail ? `: ${t.detail}` : ""}`)
          .join("\n")
    );
  }
  if (recentSilent.length > 0) {
    lines.push(
      "Latest activity:\n" +
        recentSilent.map((m) => `- (${m.ts.slice(11, 16)}) ${m.text.slice(0, 140)}`).join("\n")
    );
  }
  return lines.join("\n\n");
}

function isExternalWriteIntent(lower) {
  const sendTarget =
    /\b(send|compose|forward)\b.*\b(whatsapp|email|mail|message|dm|tweet|post)\b/.test(lower) ||
    /\b(reply to|message)\b.*\b(whatsapp|email|mail|on whatsapp|via email)\b/.test(lower) ||
    /\b(delete|remove)\b\s+(file|note|repo|email|message)\b/.test(lower);
  const isReadOnly = /^\s*(read|check|summarize|list|show|what|search|find)\b/.test(lower);
  return sendTarget && !isReadOnly;
}

export async function executeApprovedPayload(item) {
  if (!item?.payload || item.status !== "approved") return null;
  if (item.payload.kind === "mac_power") {
    return runMacPowerAction(item.payload);
  }
  if (item.payload.kind === "gmail_send" || item.payload.kind === "whatsapp_send") {
    return sendApprovedCommsMessage({
      channel: item.payload.channel || (item.payload.kind === "whatsapp_send" ? "whatsapp" : "gmail"),
      to: item.payload.to,
      subject: item.payload.subject,
      body: item.payload.body,
    });
  }
  if (item.payload.rawPrompt) {
    const rp = String(item.payload.rawPrompt).toLowerCase();
    if (/shut\s*d[ow]+n|shutdwon/.test(rp)) {
      return runMacPowerAction({ action: "shutdown" });
    }
    if (/restart|reboot/.test(rp)) {
      return runMacPowerAction({ action: "restart" });
    }
    if (/log\s*out|logout/.test(rp)) {
      return runMacPowerAction({ action: "logout" });
    }
  }
  return null;
}

async function updateRealtimeContextSummary(chatId, prevSummary, userText, assistantText) {
  const fallback = [
    prevSummary ? prevSummary.slice(-900) : "",
    `Uday: ${String(userText).slice(0, 140)} | Sunday: ${String(assistantText).slice(0, 140)}`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(-1500);

  const keys = loadAiKeys();
  const prompt = [
    "Update this rolling conversation context summary in 3-5 concise bullet points (facts, decisions, user preferences, active entities/tasks).",
    `Previous summary:\n${prevSummary || "(empty)"}`,
    `New turn:\nUday: ${String(userText).slice(0, 400)}\nSunday: ${String(assistantText).slice(0, 400)}`,
  ].join("\n\n");

  try {
    if (keys.groq) {
      const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${keys.groq}`,
        },
        body: JSON.stringify({
          model: "openai/gpt-oss-20b",
          messages: [{ role: "user", content: prompt }],
          temperature: 0.2,
          max_tokens: 240,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) {
        const data = await resp.json();
        const summary = data?.choices?.[0]?.message?.content?.trim();
        if (summary) {
          updateChatRollingSummary(chatId, summary);
          return;
        }
      }
    }
  } catch {
    // Fall back to deterministic rolling log below
  }
  updateChatRollingSummary(chatId, fallback);
}

export async function handleUserPrompt(rawPrompt, { seeScreen = false, chatId = null } = {}) {
  const prompt = String(rawPrompt || "").trim();
  const lower = prompt.toLowerCase();
  const before = loadState();
  const activeThread = getChatThread(chatId);
  const targetChatId = activeThread.id;
  const isSilentMode = before.mode === "class" || before.mode === "meeting";

  appendMessage({
    role: "user",
    text: prompt,
    mode: before.mode,
    silent: isSilentMode,
    chatId: targetChatId,
  });

  // 1. Strict server-side sleep / "Bye Sunday" gate (never speaks, never hits AI)
  if (
    /^\s*(bye|by|buy|goodbye|good\s*bye|go to sleep|sleep|stop listening|shut up)\b[\s,]*(sun[\s-]?day|sanday|sunde|sundae|son[\s-]?day|jarv[iea]s|jervis|darby|jeremy|service)?[.!\s]*$/i.test(
      lower
    )
  ) {
    const msg = appendMessage({
      role: "assistant",
      text: 'Standby · Silent until you say "Hey Sunday".',
      model: "wake-gate",
      mode: before.mode,
      silent: true,
    });
    return { message: msg, sleepNow: true, mode: before.mode, shouldSpeak: false };
  }

  // 2. Away / class recap (check before mode switch so "while I was in class?" isn't misrouted)
  if (
    lower.includes("what happened") ||
    lower.includes("while i was in class") ||
    lower.includes("catch me up")
  ) {
    const reply = summarizeAwayActivity(loadState());
    const msg = appendMessage({
      role: "assistant",
      text: reply,
      model: "jarvis-recap",
      mode: before.mode,
      silent: isSilentMode,
    });
    return { message: msg, mode: before.mode, shouldSpeak: !isSilentMode };
  }

  // 2. Mode switches
  const nextMode = detectModeSwitch(lower);
  if (nextMode) {
    setMode(nextMode);
    const silentNow = nextMode === "class" || nextMode === "meeting";
    const reply = `Switched to ${nextMode.toUpperCase()} mode.${
      silentNow
        ? " Voice & audio alerts are muted; all work will log silently here."
        : ""
    }`;
    const msg = appendMessage({
      role: "assistant",
      text: reply,
      model: "jarvis-mode",
      mode: nextMode,
      silent: silentNow,
    });
    return { message: msg, mode: nextMode, shouldSpeak: !silentNow };
  }

  // 3. Second Brain save / sync / search
  if (lower.startsWith("remember ") || lower.startsWith("save note ")) {
    const body = prompt.replace(/^(remember|save note)\s+/i, "").trim();
    const saved = saveMemoryNote({
      folder: "00-Inbox",
      title: body.slice(0, 50),
      body,
      source: "jarvis-voice",
      tags: ["voice-note"],
    });
    addTaskLog({ title: "Saved Obsidian memory", detail: saved.fileName, agent: "second-brain" });
    const reply = `Saved to Obsidian Second Brain: ${saved.fileName}`;
    const msg = appendMessage({
      role: "assistant",
      text: reply,
      model: "second-brain",
      mode: before.mode,
      silent: isSilentMode,
      artifacts: [saved.filePath],
    });
    return { message: msg, mode: before.mode, shouldSpeak: !isSilentMode };
  }

  if (lower.includes("sync chrome bookmarks")) {
    const res = syncChromeBookmarks();
    const reply = res.ok
      ? `Synced ${res.count} Chrome bookmarks into your Obsidian vault.`
      : `Could not sync Chrome bookmarks: ${res.reason}`;
    addTaskLog({ title: "Chrome bookmarks sync", status: res.ok ? "done" : "failed", detail: reply });
    const msg = appendMessage({
      role: "assistant",
      text: reply,
      model: "second-brain",
      mode: before.mode,
      silent: isSilentMode,
    });
    return { message: msg, mode: before.mode, shouldSpeak: !isSilentMode };
  }

  if (lower.includes("learn my laptop") || lower.includes("scan my laptop")) {
    const profile = await scanLaptopProfile({ saveToVault: true });
    const reply = `Learned your Mac: ${profile.arch}, ${profile.totalRamGb} GB RAM, ${profile.diskFreeGb ?? "?"} GB free SSD, ${profile.installedApps.length} apps, and ${profile.installedClis.length} automation CLIs (${profile.installedClis.join(", ")}). Saved to Obsidian Second Brain.`;
    addTaskLog({ title: "Learned laptop profile", detail: `${profile.installedApps.length} apps`, agent: "laptop-profiler" });
    const msg = appendMessage({
      role: "assistant",
      text: reply,
      model: "laptop-profiler",
      mode: before.mode,
      silent: isSilentMode,
    });
    return { message: msg, mode: before.mode, shouldSpeak: !isSilentMode };
  }

  // 4. Direct voice/text/Telegram approval/rejection ("/approve", "approve 3", "approve it", "confirm")
  const approveMatch = lower.match(
    /^\s*\/?(?:yes[\s,]+)?(approve|reject|confirm|cancel)(?:\s+#?([a-z0-9_-]+))?[.!\s]*$/i
  );
  if (approveMatch) {
    const verb = approveMatch[1].toLowerCase();
    const decision = verb === "approve" || verb === "confirm" ? "approved" : "rejected";
    const rawTarget = (approveMatch[2] || "").toLowerCase();
    let targetId = rawTarget;
    if (!rawTarget || ["it", "this", "that", "latest", "last", "now"].includes(rawTarget)) {
      const latestPending = (before.approvals || []).find((a) => a.status === "pending");
      targetId = latestPending ? latestPending.id : "";
    }
    const item = targetId ? decideApproval(targetId, decision) : null;
    if (item) {
      let execRes = null;
      if (decision === "approved") {
        execRes = await executeApprovedPayload(item);
      }
      addTaskLog({
        title: `Voice ${decision}: #${item.id}`,
        status: decision === "approved" ? "done" : "cancelled",
        detail: execRes?.detail || item.summary,
        agent: "safety-gate",
      });
      const reply =
        decision === "approved"
          ? execRes?.detail || `Approved #${item.id}: "${item.summary}".`
          : `Rejected #${item.id}. Nothing was sent.`;
      const msg = appendMessage({
        role: "assistant",
        text: reply,
        model: "safety-gate",
        mode: before.mode,
        silent: isSilentMode,
      });
      return { message: msg, item, execRes, mode: before.mode, shouldSpeak: !isSilentMode };
    }
  }

  // 5. Approval gate for external writes (sending messages / emails / deleting)
  if (isExternalWriteIntent(lower)) {
    const item = queueApproval({
      actionType: lower.includes("whatsapp")
        ? "whatsapp_send"
        : lower.includes("mail") || lower.includes("email")
        ? "email_send"
        : "external_action",
      summary: prompt,
      payload: { rawPrompt: prompt },
    });
    addTaskLog({ title: "Queued approval", status: "pending", detail: prompt, agent: "safety-gate" });
    const reply = `Approval required (#${item.id}): "${prompt}". Tap Approve on your phone (or reply "approve ${item.id}") to execute.`;
    const msg = appendMessage({
      role: "assistant",
      text: reply,
      model: "safety-gate",
      mode: before.mode,
      silent: isSilentMode,
    });
    return { message: msg, approval: item, mode: before.mode, shouldSpeak: !isSilentMode };
  }

  // 6. AI-First Multi-Step Agent Brain (no hardcoded mac-bridge regex intercepts!)
  const keyStatus = getAiKeysStatus();
  const brainRes = await runAgentBrain({
    prompt,
    recentMessages: activeThread.messages.slice(-10),
    rollingSummary: activeThread.rollingSummary || "",
    includeScreenshot: Boolean(
      seeScreen || keyStatus.hasGemini || keyStatus.hasGroq || keyStatus.hasOpenRouter
    ),
  });

  if (brainRes.ok) {
    if (brainRes.needsApproval) {
      const item = queueApproval({
        actionType: brainRes.approvalType || "external_action",
        summary: prompt,
        payload: brainRes.approvalPayload || { rawPrompt: prompt },
      });
      const msg = appendMessage({
        role: "assistant",
        text: `${brainRes.reply} (Queued approval #${item.id})`,
        model: brainRes.model,
        mode: before.mode,
        silent: isSilentMode,
        chatId: targetChatId,
      });
      return { message: msg, approval: item, mode: before.mode, shouldSpeak: !isSilentMode, chatId: targetChatId };
    }
    if (brainRes.executed?.length) {
      addTaskLog({
        title: `AI Brain (${brainRes.executed.map((e) => e.tool).join(" -> ")})`,
        detail: brainRes.executed
          .map((e) => `${e.tool}: ${JSON.stringify(e.result).slice(0, 80)}`)
          .join(" | "),
        agent: brainRes.model,
      });
    }
    const msg = appendMessage({
      role: "assistant",
      text: brainRes.reply,
      model: brainRes.model,
      mode: before.mode,
      silent: isSilentMode,
      chatId: targetChatId,
    });
    void updateRealtimeContextSummary(
      targetChatId,
      activeThread.rollingSummary || "",
      prompt,
      brainRes.reply
    );
    return {
      message: msg,
      executed: brainRes.executed,
      mode: before.mode,
      shouldSpeak: !isSilentMode,
      chatId: targetChatId,
    };
  }

  const vaultStats = getVaultStats();
  const fallbackReply = [
    `AI Brain could not reach an API provider (${brainRes.reason}).`,
    `Open the Brain tab in Sunday Hub and add a free Google Gemini API key (aistudio.google.com) or Groq key to unlock full AI Vision & Mac control (${vaultStats.totalNotes} Obsidian notes ready).`,
  ].join(" ");
  const msg = appendMessage({
    role: "assistant",
    text: fallbackReply,
    model: "jarvis-fallback",
    mode: before.mode,
    silent: isSilentMode,
  });
  return { message: msg, mode: before.mode, shouldSpeak: !isSilentMode };
}
