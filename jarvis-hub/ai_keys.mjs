/**
 * Secure local multi-provider AI key store (0600) for Project JARVIS.
 * Supports free cloud AI APIs (Google Gemini, Groq, OpenRouter, OmniRoute)
 * without ever exposing secret values to UI, logs, or API status responses.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PROVIDER_FIELDS = ["gemini", "groq", "openrouter", "omniroute"];

export function getAiKeysPath() {
  if (process.env.JARVIS_AI_KEYS_PATH) {
    return process.env.JARVIS_AI_KEYS_PATH;
  }
  const dir = process.env.JARVIS_DATA_DIR
    ? path.dirname(process.env.JARVIS_DATA_DIR)
    : path.join(os.homedir(), ".jarvis");
  return path.join(dir, "ai-keys.json");
}

function getLegacyOmniKeyPath() {
  return process.env.JARVIS_OMNIROUTE_KEY_PATH || path.join(os.homedir(), ".jarvis", "omniroute-key");
}

export function loadAiKeys() {
  const keys = {
    gemini: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "",
    groq: process.env.GROQ_API_KEY || "",
    openrouter: process.env.OPENROUTER_API_KEY || "",
    omniroute: process.env.OMNIROUTE_API_KEY || "",
  };

  const filePath = getAiKeysPath();
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      for (const k of PROVIDER_FIELDS) {
        if (typeof parsed?.[k] === "string" && parsed[k].trim()) {
          keys[k] = parsed[k].trim();
        }
      }
    } catch {
      // Ignore malformed store; keep env/legacy values
    }
  }

  if (!keys.omniroute) {
    const legacy = getLegacyOmniKeyPath();
    if (fs.existsSync(legacy)) {
      const val = fs.readFileSync(legacy, "utf8").trim();
      if (val) keys.omniroute = val;
    }
  }

  return keys;
}

export function saveAiKeys(input = {}) {
  const filePath = getAiKeysPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  let existing = {};
  if (fs.existsSync(filePath)) {
    try {
      existing = JSON.parse(fs.readFileSync(filePath, "utf8")) || {};
    } catch {
      existing = {};
    }
  }

  const next = { ...existing };
  for (const field of PROVIDER_FIELDS) {
    if (typeof input[field] === "string" && input[field].trim()) {
      next[field] = input[field].trim();
    }
  }
  if (Array.isArray(input.clear)) {
    for (const field of input.clear) {
      if (PROVIDER_FIELDS.includes(field)) delete next[field];
    }
  }

  fs.writeFileSync(filePath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {}

  if (typeof input.omniroute === "string" && input.omniroute.trim()) {
    const legacy = getLegacyOmniKeyPath();
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, input.omniroute.trim() + "\n", { mode: 0o600 });
  }

  return getAiKeysStatus();
}

export function getAiKeysStatus() {
  const keys = loadAiKeys();
  const activeChain = [];
  if (keys.gemini) activeChain.push("gemini-2.5-flash (vision+tools)");
  if (keys.groq) activeChain.push("groq/llama-4-scout (fast vision+tools)");
  if (keys.openrouter) activeChain.push("openrouter/:free (vision+tools)");
  if (keys.omniroute) activeChain.push("omniroute/jarvis-free");
  activeChain.push("ollama/local (offline fallback)");

  return {
    hasGemini: Boolean(keys.gemini),
    hasGroq: Boolean(keys.groq),
    hasOpenRouter: Boolean(keys.openrouter),
    hasOmniRoute: Boolean(keys.omniroute),
    activeChain,
  };
}
