/**
 * Persistent state store for jarvis-hub.
 * Stores conversation history, active mode (Normal/Class/Meeting/Focus/Night),
 * pending human-in-the-loop approvals, and background task logs in ~/.jarvis/hub-data.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_DATA_DIR = path.join(os.homedir(), ".jarvis", "hub-data");

export const VALID_MODES = new Set([
  "normal",
  "class",
  "meeting",
  "focus",
  "night",
]);

export function getDataDir() {
  return process.env.JARVIS_DATA_DIR || DEFAULT_DATA_DIR;
}

function stateFilePath() {
  return path.join(getDataDir(), "state.json");
}

function defaultState() {
  return {
    mode: "normal",
    modeChangedAt: new Date().toISOString(),
    activeChatId: "default",
    chats: {
      default: {
        id: "default",
        title: "General",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        rollingSummary: "",
        messages: [],
      },
    },
    messages: [],
    approvals: [],
    tasks: [],
  };
}

function ensureChatInState(state, chatId = "default", title = null) {
  if (!state.chats || typeof state.chats !== "object") {
    state.chats = {};
  }
  const cleanId = String(chatId || "default").trim() || "default";
  if (!state.chats[cleanId]) {
    state.chats[cleanId] = {
      id: cleanId,
      title: title || (cleanId === "default" ? "General" : cleanId),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      rollingSummary: "",
      messages: [],
    };
  } else if (title && state.chats[cleanId].title === cleanId) {
    state.chats[cleanId].title = title;
  }
  return state.chats[cleanId];
}

export function loadState() {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = stateFilePath();
  if (!fs.existsSync(file)) {
    const initial = defaultState();
    saveState(initial);
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return { ...defaultState(), ...parsed };
  } catch {
    return defaultState();
  }
}

export function saveState(state) {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = stateFilePath();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function appendMessage({
  role,
  text,
  model = "jarvis-router",
  mode = "normal",
  silent = false,
  artifacts = [],
  chatId = null,
}) {
  const state = loadState();
  const targetChatId = String(chatId || state.activeChatId || "default").trim() || "default";
  const thread = ensureChatInState(state, targetChatId);
  const entry = {
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    role,
    text,
    model,
    mode,
    silent,
    artifacts,
    chatId: targetChatId,
  };
  thread.messages.push(entry);
  if (thread.messages.length > 300) {
    thread.messages = thread.messages.slice(-300);
  }
  thread.updatedAt = entry.ts;

  if (targetChatId === (state.activeChatId || "default") || !chatId) {
    state.messages.push(entry);
    if (state.messages.length > 500) {
      state.messages = state.messages.slice(-500);
    }
  }
  saveState(state);
  return entry;
}

export function listChats() {
  const state = loadState();
  ensureChatInState(state, "default", "General");
  const activeId = state.activeChatId || "default";
  const list = Object.values(state.chats).map((c) => ({
    id: c.id,
    title: c.title || c.id,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    rollingSummary: c.rollingSummary || "",
    messageCount: Array.isArray(c.messages) ? c.messages.length : 0,
    active: c.id === activeId,
  }));
  list.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  return { activeChatId: activeId, chats: list };
}

export function createOrSelectChat({ chatId, title, select = true }) {
  const state = loadState();
  const id =
    String(chatId || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9:_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || `chat-${crypto.randomUUID().slice(0, 6)}`;
  const thread = ensureChatInState(state, id, title || id);
  if (select) {
    state.activeChatId = id;
    state.messages = (thread.messages || []).slice(-500);
  }
  saveState(state);
  return { activeChatId: state.activeChatId, chat: thread };
}

export function getChatThread(chatId = null) {
  const state = loadState();
  const id = String(chatId || state.activeChatId || "default").trim() || "default";
  const thread = ensureChatInState(state, id);
  return thread;
}

export function updateChatRollingSummary(chatId, summary) {
  if (!summary || !String(summary).trim()) return null;
  const state = loadState();
  const thread = ensureChatInState(state, chatId || state.activeChatId || "default");
  thread.rollingSummary = String(summary).trim().slice(0, 2500);
  thread.updatedAt = new Date().toISOString();
  saveState(state);
  return thread.rollingSummary;
}

export function setMode(mode) {
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Invalid mode: ${mode}`);
  }
  const state = loadState();
  state.mode = mode;
  state.modeChangedAt = new Date().toISOString();
  saveState(state);
  return state;
}

export function queueApproval({ actionType, summary, payload }) {
  const state = loadState();
  const item = {
    id: crypto.randomUUID().slice(0, 8),
    ts: new Date().toISOString(),
    actionType,
    summary,
    payload,
    status: "pending",
  };
  state.approvals.unshift(item);
  if (state.approvals.length > 100) {
    state.approvals = state.approvals.slice(0, 100);
  }
  saveState(state);
  return item;
}

export function decideApproval(id, decision, note = "") {
  if (decision !== "approved" && decision !== "rejected") {
    throw new Error(`Unsupported decision: ${decision}`);
  }
  const state = loadState();
  const item = state.approvals.find((a) => a.id === id);
  if (!item) {
    return null;
  }
  if (item.status !== "pending") {
    return item;
  }
  item.status = decision;
  item.decidedAt = new Date().toISOString();
  item.note = note;
  saveState(state);
  return item;
}

export function addTaskLog({ title, status = "done", detail = "", agent = "jarvis" }) {
  const state = loadState();
  const entry = {
    id: crypto.randomUUID().slice(0, 8),
    ts: new Date().toISOString(),
    title,
    status,
    detail,
    agent,
  };
  state.tasks.unshift(entry);
  if (state.tasks.length > 200) {
    state.tasks = state.tasks.slice(0, 200);
  }
  saveState(state);
  return entry;
}

export function getOrCreateHubToken() {
  if (process.env.JARVIS_HUB_TOKEN) {
    return process.env.JARVIS_HUB_TOKEN;
  }
  const dir = path.dirname(getDataDir());
  fs.mkdirSync(dir, { recursive: true });
  const tokenFile = path.join(dir, "hub-token");
  if (fs.existsSync(tokenFile)) {
    const existing = fs.readFileSync(tokenFile, "utf8").trim();
    if (existing) {
      return existing;
    }
  }
  const generated = crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(tokenFile, generated + "\n", { mode: 0o600 });
  return generated;
}
