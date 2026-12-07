/**
 * Screen-aware & resource-optimal task planner for Project JARVIS.
 * Chooses the fastest, lowest-resource execution path (direct AppleScript/URL ->
 * CLI/Second Brain -> Multimodal Vision GUI actions) while gating risky writes.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { captureScreenJpeg, sendScreenInput } from "./mac_bridge.mjs";
import { getCachedLaptopProfile, getLiveScreenContext } from "./laptop_profiler.mjs";

const execFileAsync = promisify(execFile);

const OMNIROUTE_URL =
  process.env.OMNIROUTE_URL || "http://127.0.0.1:20128/v1/chat/completions";
const OLLAMA_URL =
  process.env.OLLAMA_URL || "http://127.0.0.1:11434/api/chat";

function getOmniRouteKey() {
  if (process.env.OMNIROUTE_API_KEY) return process.env.OMNIROUTE_API_KEY;
  const kf = path.join(os.homedir(), ".jarvis", "omniroute-key");
  if (fs.existsSync(kf)) return fs.readFileSync(kf, "utf8").trim();
  return "";
}

function buildPlannerPrompt(prompt, profile, screenCtx, memoryContext) {
  return [
    "You are JARVIS, Uday's screen-aware Mac automation brain.",
    `Laptop hardware: ${profile.arch}, ${profile.totalRamGb} GB RAM, ${profile.diskFreeGb ?? "?"} GB free SSD (prefer fast, lightweight actions).`,
    `Installed apps sample: ${(profile.installedApps || []).slice(0, 35).join(", ")}`,
    `Available CLIs: ${(profile.installedClis || []).join(", ")}`,
    `Live Mac screen right now: frontApp="${screenCtx.frontApp}", window="${screenCtx.winTitle}", chromeTitle="${screenCtx.chromeTitle}", chromeUrl="${screenCtx.chromeUrl}"`,
    memoryContext ? `Second Brain notes:\n${memoryContext}` : "",
    "",
    "Respond ONLY with a valid JSON object (no markdown fences):",
    '{',
    '  "strategy": "direct_mac | answer | needs_approval",',
    '  "actions": [',
    '    {"type": "open_app", "app": "Google Chrome"},',
    '    {"type": "open_url", "url": "https://..."},',
    '    {"type": "click", "normX": 0.5, "normY": 0.5},',
    '    {"type": "key", "text": "hello"},',
    '    {"type": "special", "specialKey": "Return"},',
    '    {"type": "scroll", "deltaY": 1}',
    "  ],",
    '  "reply": "Short spoken reply to Uday"',
    "}",
    "Rules:",
    "- You CAN see Uday's screen (live screenshot if attached, plus frontApp/window/chromeUrl) AND you CAN control his Mac via actions.",
    "- Never claim you cannot see or control his Mac. Describe what is open or take the best minimal-step action.",
    "- Pick minimal steps & fastest method (open_url/open_app beats manual clicking; use click normX/normY 0..1 only when needed on screen).",
    "- Keep actions=[] if the user is just asking a question or talking about what is on screen.",
    "- Never run destructive deletes or send emails/messages without strategy=\"needs_approval\".",
    "",
    `User request: ${prompt}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function parseJsonPlan(rawText) {
  const cleaned = String(rawText || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function callOmniRouteOnce(omniKey, content) {
  try {
    const resp = await fetch(OMNIROUTE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${omniKey}`,
      },
      body: JSON.stringify({
        model: process.env.JARVIS_MODEL || "jarvis-free",
        messages: [{ role: "user", content }],
        max_tokens: 500,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const reply = data?.choices?.[0]?.message?.content;
    return reply ? { ok: true, content: reply, model: data.model || "omniroute/jarvis-free" } : null;
  } catch {
    return null;
  }
}

async function callPlannerModel({ textPrompt, imageBase64 }) {
  const omniKey = getOmniRouteKey();
  if (omniKey) {
    if (imageBase64) {
      const visionHit = await callOmniRouteOnce(omniKey, [
        { type: "text", text: textPrompt },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
      ]);
      if (visionHit) return visionHit;
    }
    const textHit = await callOmniRouteOnce(omniKey, textPrompt);
    if (textHit) return textHit;
  }

  // Fallback to local Ollama text model
  try {
    const tags = await fetch("http://127.0.0.1:11434/api/tags", {
      signal: AbortSignal.timeout(2000),
    }).then((r) => r.json());
    const firstModel = tags?.models?.[0]?.name;
    if (!firstModel) return { ok: false, reason: "No local Ollama model" };

    const resp = await fetch(OLLAMA_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: firstModel,
        stream: false,
        messages: [{ role: "user", content: textPrompt }],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (resp.ok) {
      const data = await resp.json();
      const content = data?.message?.content;
      if (content) return { ok: true, content, model: `ollama/${firstModel}` };
    }
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  return { ok: false, reason: "No AI provider available" };
}

async function executeSafeActionStep(step) {
  if (!step || typeof step !== "object") return;
  if (step.type === "open_app" && step.app) {
    await execFileAsync("/usr/bin/open", ["-a", String(step.app)], { timeout: 5000 });
    return `opened ${step.app}`;
  }
  if (step.type === "open_url" && /^https?:\/\//i.test(String(step.url || ""))) {
    await execFileAsync("/usr/bin/open", [String(step.url)], { timeout: 5000 });
    return `opened ${step.url}`;
  }
  if (["click", "double", "right", "move", "scroll", "key", "special"].includes(step.type)) {
    await sendScreenInput(step);
    return `executed ${step.type}`;
  }
  return null;
}

export async function runScreenAwarePlan({ prompt, memoryContext = "", includeScreenshot = false }) {
  const [profile, screenCtx] = await Promise.all([
    getCachedLaptopProfile(),
    getLiveScreenContext(),
  ]);

  let imageBase64 = "";
  let sawPixels = false;
  if (includeScreenshot && getOmniRouteKey()) {
    try {
      const jpg = await captureScreenJpeg(800);
      imageBase64 = jpg.toString("base64");
      sawPixels = true;
    } catch {}
  }

  const textPrompt = buildPlannerPrompt(prompt, profile, screenCtx, memoryContext);
  const ai = await callPlannerModel({ textPrompt, imageBase64 });
  if (!ai.ok) {
    return { ok: false, reason: ai.reason, screenCtx, profile };
  }

  const plan = parseJsonPlan(ai.content);
  if (!plan || typeof plan.reply !== "string") {
    return {
      ok: true,
      reply: ai.content.trim(),
      model: ai.model,
      screenCtx,
      sawPixels,
      executed: [],
    };
  }

  if (plan.strategy === "needs_approval") {
    return {
      ok: true,
      needsApproval: true,
      reply: plan.reply,
      model: ai.model,
      screenCtx,
      sawPixels,
      executed: [],
    };
  }

  const executed = [];
  if (plan.strategy === "direct_mac" && Array.isArray(plan.actions)) {
    for (const step of plan.actions.slice(0, 4)) {
      try {
        const res = await executeSafeActionStep(step);
        if (res) executed.push(res);
      } catch {}
    }
  }

  return {
    ok: true,
    reply: plan.reply,
    model: ai.model,
    screenCtx,
    sawPixels,
    executed,
  };
}
