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
    messages: [],
    approvals: [],
    tasks: [],
  };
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
}) {
  const state = loadState();
  const entry = {
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    role,
    text,
    model,
    mode,
    silent,
    artifacts,
  };
  state.messages.push(entry);
  if (state.messages.length > 500) {
    state.messages = state.messages.slice(-500);
  }
  saveState(state);
  return entry;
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
