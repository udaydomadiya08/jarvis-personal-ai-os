/**
 * Proactive Task & Deadline Radar for Project JARVIS.
 * Reads recent WhatsApp (Personal vs Group) & Gmail messages, intelligently extracts
 * actionable tasks/assignments/deadlines using AI (with deterministic fallback),
 * and proactively asks Uday "Sir, did you complete ...?" — NEVER auto-executing tasks.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadAiKeys } from "./ai_keys.mjs";
import { gmailInboxAll, whatsappChats, whatsappRead } from "./comms_triage.mjs";

function getIntelFilePath() {
  const dataDir =
    process.env.JARVIS_DATA_DIR || path.join(os.homedir(), ".jarvis", "hub-data");
  fs.mkdirSync(dataDir, { recursive: true });
  return path.join(dataDir, "tasks-intel.json");
}

function loadIntelStore() {
  const file = getIntelFilePath();
  if (!fs.existsSync(file)) {
    return { tasks: [], lastScannedAt: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      lastScannedAt: parsed.lastScannedAt || null,
    };
  } catch {
    return { tasks: [], lastScannedAt: null };
  }
}

function saveIntelStore(store) {
  const file = getIntelFilePath();
  fs.writeFileSync(file, JSON.stringify(store, null, 2), "utf8");
}

export function classifyWhatsAppChatType(jid) {
  return String(jid || "").toLowerCase().endsWith("@g.us")
    ? "whatsapp_group"
    : "whatsapp_personal";
}

const ACTION_TASK_REGEX =
  /\b(submit|submission|assignment|homework|deadline|due\b|viva|exam|quiz|test\b|lab\s*report|project|ppt|slides|send\s+me|complete|finish|upload|register|form|fees|practical|tomorrow|by\s+\d|tonight)\b/i;
const CASUAL_NOISE_REGEX =
  /^\s*(ok+|okay|haha+|lol+|gn|gm|good\s*(morning|night)|thanks|thank\s*you|bro+|hm+|k|nice|cool|👍|😂|❤️)+\s*[!.]*\s*$/i;

export function heuristicExtractTasks(snippets) {
  const extracted = [];
  for (let i = 0; i < snippets.length; i++) {
    const s = snippets[i];
    const text = String(s.text || "").trim();
    if (text.length < 10 || CASUAL_NOISE_REGEX.test(text)) continue;
    if (!ACTION_TASK_REGEX.test(text)) continue;

    const refMs = s.sentAt && Number.isFinite(Date.parse(s.sentAt.replace(" ", "T")))
      ? Date.parse(s.sentAt.replace(" ", "T"))
      : Date.now();
    const deadlineMatch = text.match(
      /\b(by\s+[^.,;\n]{2,28}|due\s+[^.,;\n]{2,28}|in\s+\d+\s*(?:days?|hours?|hrs?)|tomorrow|tonight|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i
    );
    const deadlineText = deadlineMatch ? deadlineMatch[0].trim() : "unspecified";
    const isUrgent = /\b(today|tonight|tomorrow|urgent|asap|viva|exam|deadline)\b/i.test(text);
    const cleanSummary = text.replace(/\s+/g, " ").slice(0, 120);
    extracted.push({
      sourceIndex: i,
      task: cleanSummary,
      deadline: deadlineText,
      dueAt: inferDueAtIso(deadlineText, refMs),
      urgency: isUrgent ? "high" : "medium",
      category: /\b(assignment|lab|viva|exam|quiz|homework|report)\b/i.test(text)
        ? "assignment"
        : "task",
    });
  }
  return extracted;
}

function parseAiJson(raw) {
  const text = String(raw || "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function classifyWithAi(snippets, { allowHeuristic = false } = {}) {
  if (!snippets.length) return [];
  const prompt = [
    "You are Sunday Task & Deadline Intelligence for Uday.",
    "Analyze these recent WhatsApp (Personal DM vs Group) and Gmail snippets.",
    "Extract ONLY real actionable tasks, assignments, submissions, exams, or direct requests that UDAY personally needs to do.",
    "Ignore casual chat, jokes, greetings, spam, promotional emails, and other people's own problems.",
    "Return ONLY valid JSON: {\"items\":[{\"sourceIndex\":0,\"task\":\"short clear task\",\"deadline\":\"e.g. Friday 5 PM or unspecified\",\"dueAt\":\"ISO-8601 timestamp or null\",\"isPast\":false,\"urgency\":\"high|medium|low\",\"category\":\"assignment|task|meeting|reply\"}]}",
    "CRITICAL RULES:",
    "1. Always resolve relative dates ('today', 'tonight', 'tomorrow') relative to each snippet's [sent: ...] timestamp, NOT Current local date/time. If already past Current local date/time, set isPast: true.",
    "2. NEVER mix times, subjects, or details from one message into another. Each timestamped line may be a separate topic.",
    "3. PRESERVE CONDITIONS & AUDIENCE: If a message says 'for those who missed', 'absent students', 'Batch A', or 'optional', include that exact condition in the task (e.g. 'If you missed DVS test: scheduled at 12:30 PM').",
    "4. Keep exact time ranges (e.g. '3:50 PM - 6:00 PM').",
    "5. SPEAKER, PERSPECTIVE & THREAD RESOLUTION (CRITICAL): Messages labeled 'Uday (me):' are written by Uday; all other lines are written by the external sender. Understand the full two-way conversation: (a) if an external sender describes their own issue/situation without asking Uday to do something, it is NOT Uday's task; (b) if they ask Uday for help, name the sender and say 'their' device/request, never 'Uday's'; (c) if 'Uday (me):' already replied, answered, or resolved it in the thread, do NOT extract it as an open task.",
    `Current local date/time: ${new Date().toISOString()}`,
    "",
    "Snippets:",
    ...snippets.map(
      (s, idx) =>
        `[${idx}] (${s.chatType} | ${s.senderOrGroup}${s.sentAt ? ` | sent: ${s.sentAt}` : ""})\n${String(s.text || "").slice(0, 800)}`
    ),
  ].join("\n");

  const keys = loadAiKeys();
  const testAiUrl = process.env.JARVIS_TEST_AI_URL;
  const endpoints = [];

  if (testAiUrl) {
    endpoints.push({ kind: "openai", url: testAiUrl, key: "test", model: "test-model" });
  } else {
    if (keys.gemini) {
      endpoints.push({ kind: "gemini", key: keys.gemini });
    }
    if (keys.groq) {
      endpoints.push({
        kind: "openai",
        url: "https://api.groq.com/openai/v1/chat/completions",
        key: keys.groq,
        model: "llama-3.3-70b-versatile",
      });
    }
    if (keys.openrouter) {
      endpoints.push({
        kind: "openai",
        url: "https://openrouter.ai/api/v1/chat/completions",
        key: keys.openrouter,
        model: "nvidia/nemotron-3.5-lightning:free",
      });
    }
    if (keys.omniroute) {
      endpoints.push({
        kind: "openai",
        url: process.env.OMNIROUTE_URL || "http://127.0.0.1:20128/v1/chat/completions",
        key: keys.omniroute,
        model: "jarvis-free",
      });
    }
    if (process.env.JARVIS_OLLAMA_MODEL) {
      endpoints.push({
        kind: "openai",
        url: "http://127.0.0.1:11434/v1/chat/completions",
        key: "ollama",
        model: process.env.JARVIS_OLLAMA_MODEL,
      });
    }
  }

  for (const ep of endpoints) {
    try {
      let content = "";
      if (ep.kind === "gemini") {
        let contentText = "";
        for (const gModel of ["gemini-3.8-flash", "gemini-flash-latest", "gemini-3-flash-preview", "gemini-2.5-flash"]) {
          const resp = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${gModel}:generateContent?key=${encodeURIComponent(
              ep.key
            )}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                  temperature: 0.1,
                  maxOutputTokens: 2048,
                  responseMimeType: "application/json",
                },
              }),
              signal: AbortSignal.timeout(15_000),
            }
          );
          if (!resp.ok) continue;
          const data = await resp.json();
          contentText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          if (contentText) break;
        }
        if (!contentText) continue;
        content = contentText;
      } else {
        const resp = await fetch(ep.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ep.key}`,
          },
          body: JSON.stringify({
            model: ep.model,
            messages: [{ role: "user", content: prompt }],
            temperature: 0.1,
            max_tokens: 1500,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!resp.ok) continue;
        const data = await resp.json();
        content = data?.choices?.[0]?.message?.content || "";
      }

      const parsed = parseAiJson(content);
      if (parsed && Array.isArray(parsed.items)) {
        return parsed.items;
      }
    } catch {
      // Try next provider or heuristic fallback
    }
  }

  return allowHeuristic ? heuristicExtractTasks(snippets) : [];
}

export function listIntelTasks(statusFilter = "") {
  const store = loadIntelStore();
  const tasks = statusFilter
    ? store.tasks.filter((t) => t.status === statusFilter)
    : store.tasks;
  return {
    ok: true,
    lastScannedAt: store.lastScannedAt,
    tasks,
  };
}

export function updateIntelTaskStatus(taskId, status) {
  const allowed = new Set(["open", "done", "dismissed"]);
  if (!allowed.has(status)) {
    return { ok: false, reason: "Status must be open, done, or dismissed" };
  }
  const store = loadIntelStore();
  const item = store.tasks.find((t) => t.id === taskId);
  if (!item) return { ok: false, reason: `Task not found: ${taskId}` };
  item.status = status;
  item.updatedAt = new Date().toISOString();
  saveIntelStore(store);
  return { ok: true, task: item };
}

export function inferDueAtIso(deadlineText, nowMs = Date.now()) {
  const s = String(deadlineText || "").toLowerCase().trim();
  if (!s || s === "unspecified") return null;

  const isoDirect = Date.parse(deadlineText);
  if (Number.isFinite(isoDirect) && isoDirect > nowMs - 86400_000) {
    return new Date(isoDirect).toISOString();
  }

  const inMatch = s.match(/in\s+(\d+)\s*(day|days|hour|hours|hr|hrs)/i);
  if (inMatch) {
    const n = Number(inMatch[1]);
    const mult = /day/i.test(inMatch[2]) ? 86400_000 : 3600_000;
    return new Date(nowMs + n * mult).toISOString();
  }

  const base = new Date(nowMs);
  if (/\btomorrow\b/.test(s)) {
    base.setDate(base.getDate() + 1);
    base.setHours(17, 0, 0, 0);
    return base.toISOString();
  }
  if (/\b(today|tonight)\b/.test(s)) {
    base.setHours(/\btonight\b/.test(s) ? 21 : 18, 0, 0, 0);
    return base.toISOString();
  }

  const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  for (let d = 0; d < weekdays.length; d++) {
    if (s.includes(weekdays[d])) {
      let diff = (d - base.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      base.setDate(base.getDate() + diff);
      base.setHours(17, 0, 0, 0);
      return base.toISOString();
    }
  }
  return null;
}

const LEAD_MILESTONES = [
  { key: "48h", maxHours: 48, minHours: 24, label: "2 days left" },
  { key: "24h", maxHours: 24, minHours: 12, label: "1 day left" },
  { key: "12h", maxHours: 12, minHours: 6, label: "12 hours left" },
  { key: "6h", maxHours: 6, minHours: 2, label: "6 hours left" },
  { key: "2h", maxHours: 2, minHours: 1, label: "2 hours left (urgent)" },
  { key: "1h", maxHours: 1, minHours: 0, label: "less than 1 hour left (FINAL)" },
];

export function evaluateLeadTimeReminders(nowMs = Date.now()) {
  const store = loadIntelStore();
  const dueReminders = [];
  let dirty = false;

  for (const task of store.tasks) {
    if (task.status !== "open") continue;
    const reminded = Array.isArray(task.remindedStages) ? task.remindedStages : [];
    const dueMs = task.dueAt ? Date.parse(task.dueAt) : NaN;

    if (Number.isFinite(dueMs)) {
      const hoursLeft = (dueMs - nowMs) / 3600_000;
      if (hoursLeft < -48) {
        task.status = "expired";
        dirty = true;
        continue;
      }
      if (hoursLeft < 0 && !reminded.includes("past_due")) {
        reminded.push("past_due");
        task.remindedStages = reminded;
        dirty = true;
        dueReminders.push({
          task,
          stage: "past_due",
          label: "deadline has passed",
          hoursLeft: Math.round(hoursLeft),
        });
        continue;
      }
      // Dynamic gap scheduling when deadline is very near (<= 6h): 2-3 evenly spaced alerts
      if (hoursLeft > 0 && hoursLeft <= 6) {
        if (!Array.isArray(task.urgentCheckpoints)) {
          const remMs = dueMs - nowMs;
          task.urgentCheckpoints =
            remMs >= 15 * 60_000
              ? [nowMs, Math.round(nowMs + 0.45 * remMs), Math.round(nowMs + 0.8 * remMs)]
              : [nowMs, Math.round(nowMs + 0.5 * remMs)];
          dirty = true;
        }
        let firedDyn = false;
        for (let idx = task.urgentCheckpoints.length - 1; idx >= 0; idx--) {
          const cp = task.urgentCheckpoints[idx];
          const stageKey = `dyn_${idx}`;
          if (nowMs >= cp && !reminded.includes(stageKey)) {
            reminded.push(stageKey);
            task.remindedStages = reminded;
            dirty = true;
            const minsLeft = Math.max(1, Math.round((dueMs - nowMs) / 60_000));
            const isFinal = idx === task.urgentCheckpoints.length - 1;
            const label =
              minsLeft >= 90
                ? `${Math.ceil(minsLeft / 60)} hours left${isFinal ? " (FINAL)" : ""}`
                : `${minsLeft} mins left${isFinal ? " (FINAL)" : ""}`;
            dueReminders.push({ task, stage: stageKey, label, hoursLeft: Math.round(hoursLeft) });
            firedDyn = true;
            break;
          }
        }
        if (firedDyn) continue;
      }

      for (const m of LEAD_MILESTONES) {
        if (hoursLeft > 6 && hoursLeft <= m.maxHours && hoursLeft > m.minHours && !reminded.includes(m.key)) {
          reminded.push(m.key);
          task.remindedStages = reminded;
          dirty = true;
          const exactLabel =
            m.key === "6h" && hoursLeft < 5.5
              ? hoursLeft < 1
                ? "less than 1 hour left"
                : `${Math.ceil(hoursLeft)} hours left`
              : m.label;
          dueReminders.push({ task, stage: m.key, label: exactLabel, hoursLeft: Math.round(hoursLeft) });
          break;
        }
      }
    } else if (!reminded.includes("discovered")) {
      reminded.push("discovered");
      task.remindedStages = reminded;
      dirty = true;
      dueReminders.push({ task, stage: "discovered", label: "upcoming", hoursLeft: null });
    }
  }

  if (dirty) saveIntelStore(store);
  return dueReminders;
}

export function formatGentleReminder(openTasks, dueReminders = []) {
  if (dueReminders.length > 0) {
    const first = dueReminders[0];
    const t = first.task;
    const sourceLabel =
      t.chatType === "whatsapp_group"
        ? `${t.senderOrGroup} (WhatsApp Group)`
        : t.chatType === "whatsapp_personal"
        ? `${t.senderOrGroup} (WhatsApp)`
        : `${t.senderOrGroup} (Gmail)`;
    const duePart = t.deadline && t.deadline !== "unspecified" ? ` (due ${t.deadline})` : "";
    const leadPrefix =
      first.stage === "past_due"
        ? "Sir, the deadline has passed"
        : first.stage === "discovered"
        ? "New task spotted"
        : `Sir, ${first.label}`;
    const question =
      first.stage === "past_due" ? "Did you complete it?" : "Did you complete it yet?";
    const extra =
      openTasks.length > 1
        ? ` (${openTasks.length - 1} more open item${openTasks.length > 2 ? "s" : ""})`
        : "";
    return `${leadPrefix}: "${t.task}" from ${sourceLabel}${duePart}. ${question}${extra} Say "mark done" or tell me if you want help.`;
  }
  if (!openTasks || openTasks.length === 0) {
    return "You're all caught up — no pending WhatsApp or Gmail deadlines found right now.";
  }
  const top = openTasks[0];
  const sourceLabel =
    top.chatType === "whatsapp_group"
      ? `${top.senderOrGroup} (WhatsApp Group)`
      : top.chatType === "whatsapp_personal"
      ? `${top.senderOrGroup} (WhatsApp)`
      : `${top.senderOrGroup} (Gmail)`;
  const duePart =
    top.deadline && top.deadline !== "unspecified" ? ` due ${top.deadline}` : "";
  const extra =
    openTasks.length > 1
      ? ` You also have ${openTasks.length - 1} other pending item${openTasks.length > 2 ? "s" : ""}.`
      : "";
  return `Sir, did you complete "${top.task}" from ${sourceLabel}${duePart}?${extra} Say "mark done" or tell me if you want help with it.`;
}

export function clusterWhatsAppMessages(messages, maxGapMinutes = 25, senderLabel = "Contact") {
  const clusters = [];
  let current = null;
  for (const m of messages || []) {
    const body = m.text || (m.attachmentTitle ? `[Attachment: ${m.attachmentTitle}]` : "");
    if (!body) continue;
    const speaker = m.fromMe ? "Uday (me)" : (m.senderName || senderLabel);
    const line = `[${m.sentAt || ""}] ${speaker}: ${body}`;
    const tsMs = m.sentAt ? Date.parse(String(m.sentAt).replace(" ", "T")) : NaN;
    const prevMs = current?.lastMs;
    const gapMins =
      Number.isFinite(tsMs) && Number.isFinite(prevMs) ? Math.abs(tsMs - prevMs) / 60_000 : Infinity;

    if (!current || gapMins > maxGapMinutes) {
      current = {
        sentAt: m.sentAt || "",
        lastMs: tsMs,
        hasIncoming: !m.fromMe,
        lines: [line],
      };
      clusters.push(current);
    } else {
      current.sentAt = m.sentAt || current.sentAt;
      current.lastMs = Number.isFinite(tsMs) ? tsMs : current.lastMs;
      if (!m.fromMe) current.hasIncoming = true;
      current.lines.push(line);
    }
  }
  return clusters.filter((c) => c.hasIncoming);
}

export async function scanForTasksAndDeadlines({
  includeGmail = false,
  sqlitePath,
  messageRoot,
} = {}) {
  const snippets = [];

  try {
    const wa = await whatsappChats({ limit: 8, sqlitePath });
    if (wa.ok && Array.isArray(wa.chats)) {
      for (const chat of wa.chats) {
        const chatType = classifyWhatsAppChatType(chat.jid);
        const detail = await whatsappRead({
          chatName: chat.name,
          limit: 8,
          sqlitePath,
          messageRoot,
        });
        const threadMsgs = (detail.messages || []).filter(
          (m) => m.text || m.attachmentTitle
        );
        const clusters = clusterWhatsAppMessages(threadMsgs, 25, chat.name);
        for (const cl of clusters) {
          snippets.push({
            chatType,
            senderOrGroup: chat.name,
            sentAt: cl.sentAt,
            text: cl.lines.join("\n"),
          });
        }
      }
    }
  } catch {
    // Continue even if WhatsApp unavailable
  }

  if (includeGmail && !sqlitePath) {
    try {
      const gm = await gmailInboxAll({ unreadOnly: false, limit: 6, openMissingTabs: false });
      if (gm.ok && Array.isArray(gm.emails)) {
        for (const e of gm.emails) {
          snippets.push({
            chatType: "gmail",
            senderOrGroup: `${e.sender || e.senderEmail || "Gmail"} [${e.accountEmail || "Gmail"}]`,
            sentAt: e.time || "",
            text: `${e.subject || ""} — ${e.snippet || ""}`,
          });
        }
      }
    } catch {
      // Gmail Chrome tab optional
    }
  }

  const extracted = await classifyWithAi(snippets, { allowHeuristic: Boolean(sqlitePath) });
  const store = loadIntelStore();
  const existingKeys = new Set(store.tasks.map((t) => t.dedupeKey));
  const newlyAdded = [];

  for (const item of extracted) {
    const src = snippets[Number(item.sourceIndex)];
    if (!src || !item.task) continue;
    const dedupeKey = crypto
      .createHash("sha256")
      .update(`${src.chatType}|${src.senderOrGroup}|${String(item.task).toLowerCase().slice(0, 80)}`)
      .digest("hex")
      .slice(0, 16);

    if (existingKeys.has(dedupeKey)) continue;
    existingKeys.add(dedupeKey);

    const refMs =
      src.sentAt && Number.isFinite(Date.parse(src.sentAt.replace(" ", "T")))
        ? Date.parse(src.sentAt.replace(" ", "T"))
        : Date.now();
    const dueAt =
      (item.dueAt && Number.isFinite(Date.parse(item.dueAt)) ? new Date(item.dueAt).toISOString() : null) ||
      inferDueAtIso(item.deadline, refMs);
    const hoursFromNow = dueAt ? (Date.parse(dueAt) - Date.now()) / 3600_000 : null;
    if (Boolean(item.isPast) && hoursFromNow !== null && hoursFromNow < -48) continue;
    if (hoursFromNow !== null && hoursFromNow < -48) continue;

    const record = {
      id: `t_${dedupeKey.slice(0, 8)}`,
      dedupeKey,
      chatType: src.chatType,
      senderOrGroup: src.senderOrGroup,
      task: String(item.task).slice(0, 180),
      deadline: String(item.deadline || "unspecified").slice(0, 60),
      dueAt,
      remindedStages: [],
      urgency: item.urgency || "medium",
      category: item.category || "task",
      status: "open",
      createdAt: new Date().toISOString(),
    };
    store.tasks.unshift(record);
    newlyAdded.push(record);
  }

  store.tasks = store.tasks.slice(0, 100);
  store.lastScannedAt = new Date().toISOString();
  saveIntelStore(store);

  const openTasks = store.tasks.filter((t) => t.status === "open");
  const dueReminders = evaluateLeadTimeReminders();
  return {
    ok: true,
    scannedSnippets: snippets.length,
    newlyAdded,
    dueReminders,
    openTasks,
    reminderText: formatGentleReminder(openTasks, dueReminders),
  };
}
