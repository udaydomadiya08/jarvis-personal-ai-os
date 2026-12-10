/**
 * jarvis-hub HTTP + SSE server.
 * Serves the unified Mobile PWA and authenticated API endpoints for voice routing,
 * Class/Meeting silent modes, approvals, Obsidian Second Brain, and live Mac screen control.
 */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { getAiKeysStatus, loadAiKeys, saveAiKeys } from "./ai_keys.mjs";
import {
  createGeminiLiveSession,
  DEFAULT_LIVE_MODEL,
  DEFAULT_LIVE_VOICE,
  getLiveCooldownInfo,
  isLiveCoolingDown,
} from "./gemini_live.mjs";
import { runAgentBrain } from "./brain_engine.mjs";
import { captureScreenRegionJpeg, drawScreenOverlay } from "./screen_overlay.mjs";
import { deleteSkill, listSkills, saveSkill } from "../second-brain/skills.mjs";
import { delegateToExternalAgent, getAgentBridgeStatus } from "./agent_bridge.mjs";
import { startAutopilotScheduler } from "./autopilot_scheduler.mjs";
import { startTelegramBotPoller } from "./telegram_bot.mjs";
import {
  getCreativeConnectorsStatus,
  runCreativeAction,
  saveCreativeEndpoints,
} from "./creative_studio.mjs";
import { executeApprovedPayload, handleUserPrompt } from "./ai_router.mjs";
import {
  buildMorningBriefing,
  deliverTelegramBriefing,
  enqueueOvernightTask,
  listOvernightTasks,
  runNextOvernightTask,
} from "./overnight_briefing.mjs";
import { getCachedLaptopProfile, scanLaptopProfile } from "./laptop_profiler.mjs";
import {
  evaluateLeadTimeReminders,
  formatGentleReminder,
  listIntelTasks,
  scanForTasksAndDeadlines,
  updateIntelTaskStatus,
} from "./proactive_tasks.mjs";
import {
  captureScreenJpeg,
  checkScreenInputTrusted,
  executeMacVoiceAction,
  sendScreenInput,
  startScreenStream,
} from "./mac_bridge.mjs";
import {
  buildRagContext,
  getLiveAudioContext,
  ingestAudioTranscript,
} from "./audio_memory.mjs";
import {
  addTaskLog,
  appendMessage,
  createOrSelectChat,
  decideApproval,
  getOrCreateHubToken,
  listChats,
  loadState,
  setMode,
} from "./store.mjs";
import {
  getVaultStats,
  saveMemoryNote,
  searchVault,
  syncChromeBookmarks,
} from "../second-brain/vault.mjs";
import {
  importWhatsAppExport,
  importYouTubeLinks,
  runVaultImporter,
} from "../second-brain/importers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const HOST = process.env.JARVIS_HUB_HOST || "127.0.0.1";
const PORT = Number(process.env.JARVIS_HUB_PORT || 8787);
const HUB_TOKEN = getOrCreateHubToken();

const sseClients = new Set();
const chatJobs = new Map();

function pruneOldChatJobs() {
  const cutoff = Date.now() - 30 * 60_000;
  for (const [id, job] of chatJobs.entries()) {
    if (job.updatedAt < cutoff) chatJobs.delete(id);
  }
}

const WHISPER_HALLUCINATIONS = new Set([
  "thank you", "thanks", "thanks for watching", "thank you for watching",
  "hgtv", "you", "bye", "okay", "ok", "yes", "yeah", "yeah, well", "uh", "um",
  "the", "the end", "and approve", "and approve, and approve",
  "subtitles by", "amara.org", "mbc", "sbs", "subscribe", "like and subscribe",
  "hey jarvis bye jarvis", "hey jarvis, bye jarvis", "hey jarvis. bye jarvis",
]);

const SINGLE_WORD_COMMANDS = new Set([
  "stop", "pause", "resume", "play", "lock", "approve", "reject",
  "sleep", "standby", "status", "cancel",
]);

function filterWhisperSttText(rawText) {
  const cleaned = String(rawText || "").trim();
  const norm = cleaned
    .toLowerCase()
    .replace(/[.?!,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return { text: "", filtered: cleaned || undefined };
  if (
    WHISPER_HALLUCINATIONS.has(norm) ||
    (norm.includes("hey jarvis") && norm.includes("bye jarvis")) ||
    (norm.includes("uday") && norm.includes("whatsapp") && norm.includes("gmail"))
  ) {
    return { text: "", filtered: cleaned };
  }
  const words = norm.split(/\s+/).filter(Boolean);
  if (words.length === 1 && !SINGLE_WORD_COMMANDS.has(norm)) {
    return { text: "", filtered: cleaned };
  }
  return { text: cleaned };
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 1024) {
      throw new Error("Payload too large");
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

const authFailures = new Map();

function safeTokenEquals(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getClientIp(req) {
  return String(
    req.headers["cf-connecting-ip"] ||
      req.headers["x-forwarded-for"] ||
      req.socket?.remoteAddress ||
      "unknown"
  )
    .split(",")[0]
    .trim();
}

function isRateLimited(ip) {
  const entry = authFailures.get(ip);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    authFailures.delete(ip);
    return false;
  }
  return entry.count >= 10;
}

function recordAuthFailure(ip) {
  const now = Date.now();
  const entry = authFailures.get(ip);
  if (!entry || now > entry.resetAt) {
    authFailures.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}

function isAuthorized(req, urlObj) {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ") && safeTokenEquals(auth.slice(7).trim(), HUB_TOKEN)) {
    return true;
  }
  const qToken = urlObj.searchParams.get("token");
  return safeTokenEquals(qToken, HUB_TOKEN);
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return true;
    if (origin === "https://udaydomadiya08.github.io") return true;
    if (req.headers.host && u.host === req.headers.host) return true;
    return false;
  } catch {
    return false;
  }
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function serveStatic(res, reqPath) {
  const clean = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
  const resolved = path.resolve(PUBLIC_DIR, clean);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
    return;
  }
  const ext = path.extname(resolved);
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "frame-ancestors 'self' https://udaydomadiya08.github.io",
  });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = urlObj.pathname;

  if (pathname === "/health") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(JSON.stringify({ ok: true, service: "jarvis-hub", port: PORT }));
  }

  if (!pathname.startsWith("/api/")) {
    return serveStatic(res, pathname);
  }

  if (!isAllowedOrigin(req)) {
    return sendJson(res, 403, { error: "Forbidden — untrusted origin" });
  }

  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp)) {
    return sendJson(res, 429, { error: "Too many failed auth attempts — blocked for 5 minutes" });
  }

  if (!isAuthorized(req, urlObj)) {
    recordAuthFailure(clientIp);
    return sendJson(res, 401, { error: "Unauthorized — valid token required" });
  }
  authFailures.delete(clientIp);

  try {
    if (req.method === "GET" && pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(`event: connected\ndata: {"ok":true}\n\n`);
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    if (req.method === "GET" && pathname === "/api/state") {
      return sendJson(res, 200, {
        ...loadState(),
        vault: getVaultStats(),
      });
    }

    if (req.method === "GET" && pathname === "/api/mobile-info") {
      let tailscaleLoggedIn = false;
      let dnsName = "";
      let tailscaleIp = "";
      try {
        const { stdout } = await execFileAsync("tailscale", ["status", "--json"], {
          timeout: 4000,
        });
        const ts = JSON.parse(stdout);
        tailscaleLoggedIn = ts.BackendState === "Running";
        dnsName = (ts.Self?.DNSName || "").replace(/\.$/, "");
        tailscaleIp = ts.Self?.TailscaleIPs?.[0] || "";
      } catch {
        // Tailscale not logged in or unreachable
      }
      const httpsUrl = dnsName
        ? `https://${dnsName}/?token=${encodeURIComponent(HUB_TOKEN)}`
        : "";
      return sendJson(res, 200, {
        tailscaleLoggedIn,
        dnsName,
        tailscaleIp,
        httpsUrl,
      });
    }

    if (req.method === "POST" && pathname === "/api/mode") {
      const { mode } = await readJsonBody(req);
      const updated = setMode(mode);
      broadcast("state", updated);
      return sendJson(res, 200, updated);
    }

    if (req.method === "GET" && pathname === "/api/chats") {
      return sendJson(res, 200, listChats());
    }

    if (req.method === "POST" && pathname === "/api/chats") {
      const { chatId, title, select = true } = await readJsonBody(req);
      const updated = createOrSelectChat({ chatId, title, select: Boolean(select) });
      broadcast("state", loadState());
      return sendJson(res, 200, updated);
    }

    if (req.method === "POST" && pathname === "/api/chat") {
      const { prompt, seeScreen = false, chatId = null, async: asyncBody = false } = await readJsonBody(req);
      if (!prompt || !String(prompt).trim()) {
        return sendJson(res, 400, { error: "prompt is required" });
      }
      const isAsync = Boolean(asyncBody) || urlObj.searchParams.get("async") === "true";
      if (isAsync) {
        pruneOldChatJobs();
        const jobId = `job_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
        const job = { id: jobId, status: "running", updatedAt: Date.now(), result: null, error: null };
        chatJobs.set(jobId, job);
        void handleUserPrompt(prompt, {
          seeScreen: Boolean(seeScreen),
          chatId: chatId ? String(chatId) : null,
        })
          .then((result) => {
            job.status = "done";
            job.result = result;
            job.updatedAt = Date.now();
            broadcast("state", loadState());
          })
          .catch((err) => {
            job.status = "error";
            job.error = err?.message || "Failed to process prompt";
            job.updatedAt = Date.now();
          });
        return sendJson(res, 202, { ok: true, jobId, status: "running" });
      }
      const result = await handleUserPrompt(prompt, {
        seeScreen: Boolean(seeScreen),
        chatId: chatId ? String(chatId) : null,
      });
      broadcast("state", loadState());
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && pathname.startsWith("/api/chat/job/")) {
      const jobId = pathname.slice("/api/chat/job/".length).trim();
      const job = chatJobs.get(jobId);
      if (!job) {
        return sendJson(res, 404, { ok: false, error: "Job not found" });
      }
      return sendJson(res, 200, {
        ok: true,
        jobId: job.id,
        status: job.status,
        result: job.result,
        error: job.error,
      });
    }

    if (req.method === "GET" && pathname === "/api/audio-memory") {
      const q = urlObj.searchParams.get("q") || "";
      return sendJson(res, 200, {
        live: getLiveAudioContext(20),
        rag: q ? buildRagContext(q, 8) : null,
      });
    }

    if (req.method === "POST" && pathname === "/api/audio-memory") {
      const body = await readJsonBody(req);
      const result = ingestAudioTranscript({
        text: body.text,
        recordedAt: body.recordedAt || body.ts,
        durationSec: body.durationSec || 180,
        device: body.device || "samsung-m35",
        source: body.source || "phone-ambient-mic",
      });
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && pathname === "/api/laptop/profile") {
      return sendJson(res, 200, await getCachedLaptopProfile());
    }

    if (req.method === "POST" && pathname === "/api/laptop/scan") {
      return sendJson(res, 200, await scanLaptopProfile({ saveToVault: true }));
    }

    if (req.method === "POST" && pathname.startsWith("/api/approvals/")) {
      const parts = pathname.split("/");
      const id = parts[3];
      const { decision } = await readJsonBody(req);
      const item = decideApproval(id, decision);
      if (!item) return sendJson(res, 404, { error: "Approval item not found" });

      let execRes = null;
      if (decision === "approved") {
        execRes = await executeApprovedPayload(item);
      }
      addTaskLog({
        title: `Approval ${decision}: #${item.id}`,
        status: decision === "approved" ? "done" : "cancelled",
        detail: execRes?.detail || item.summary,
        agent: "safety-gate",
      });
      appendMessage({
        role: "assistant",
        text:
          decision === "approved"
            ? execRes?.detail || `Approved #${item.id}: "${item.summary}" (ready for channel dispatch).`
            : `Rejected #${item.id}: "${item.summary}". Nothing was sent.`,
        model: "safety-gate",
      });
      broadcast("state", loadState());
      return sendJson(res, 200, { ok: true, item, execRes });
    }

    if (req.method === "GET" && pathname === "/api/screen.jpg") {
      try {
        const jpg = await captureScreenJpeg(1280);
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Cache-Control": "no-store",
        });
        return res.end(jpg);
      } catch (err) {
        return sendJson(res, 503, {
          error: "Screen capture unavailable (grant Screen Recording permission to Terminal/Node if needed)",
          detail: err.message,
        });
      }
    }

    if (req.method === "GET" && pathname === "/api/screen/status") {
      const status = await checkScreenInputTrusted();
      return sendJson(res, 200, { ok: true, status });
    }

    if (req.method === "POST" && pathname === "/api/screen/input") {
      const payload = await readJsonBody(req);
      const result = await sendScreenInput(payload);
      return sendJson(res, 200, result);
    }

    if (req.method === "POST" && pathname === "/api/mac/action") {
      const { command } = await readJsonBody(req);
      const result = await executeMacVoiceAction(String(command || ""));
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && pathname === "/api/vault/search") {
      const q = urlObj.searchParams.get("q") || "";
      return sendJson(res, 200, {
        vault: getVaultStats(),
        results: q ? searchVault(q) : [],
      });
    }

    if (req.method === "POST" && pathname === "/api/vault/note") {
      const { title, body, folder, tags } = await readJsonBody(req);
      if (!title || !body) {
        return sendJson(res, 400, { error: "title and body required" });
      }
      const saved = saveMemoryNote({ title, body, folder, tags });
      return sendJson(res, 200, { ok: true, saved });
    }

    if (req.method === "POST" && pathname === "/api/vault/sync-chrome") {
      return sendJson(res, 200, syncChromeBookmarks());
    }

    if (req.method === "POST" && pathname === "/api/vault/import-whatsapp") {
      const { filePath, chatName } = await readJsonBody(req);
      if (!filePath) return sendJson(res, 400, { error: "filePath is required" });
      return sendJson(res, 200, importWhatsAppExport(String(filePath), String(chatName || "")));
    }

    if (req.method === "POST" && pathname === "/api/vault/import-youtube") {
      const { entries } = await readJsonBody(req);
      return sendJson(res, 200, importYouTubeLinks(entries));
    }

    if (req.method === "POST" && pathname === "/api/vault/import") {
      const body = await readJsonBody(req);
      const result = await runVaultImporter(body);
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && pathname === "/api/tasks/intel") {
      const statusFilter = urlObj.searchParams.get("status") || "";
      return sendJson(res, 200, listIntelTasks(statusFilter));
    }

    if (req.method === "POST" && pathname === "/api/tasks/intel/scan") {
      const body = await readJsonBody(req);
      const resScan = await scanForTasksAndDeadlines({
        includeGmail: body.includeGmail === true,
      });
      if ((resScan.dueReminders || []).length > 0) {
        const st = loadState();
        const isSilent = st.mode === "class" || st.mode === "meeting" || st.mode === "night";
        appendMessage({
          role: "assistant",
          text: resScan.reminderText,
          model: "task-radar",
          mode: st.mode,
          silent: isSilent,
        });
        broadcast("state", loadState());
      }
      return sendJson(res, 200, resScan);
    }

    const intelMatch = pathname.match(/^\/api\/tasks\/intel\/([^/]+)\/status$/);
    if (req.method === "POST" && intelMatch) {
      const { status } = await readJsonBody(req);
      const updated = updateIntelTaskStatus(intelMatch[1], String(status || ""));
      return sendJson(res, updated.ok ? 200 : 400, updated);
    }

    if (req.method === "GET" && pathname === "/api/agents/status") {
      return sendJson(res, 200, await getAgentBridgeStatus());
    }

    if (req.method === "POST" && pathname === "/api/agents/delegate") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await delegateToExternalAgent(body));
    }

    if (req.method === "GET" && pathname === "/api/overnight/queue") {
      return sendJson(res, 200, listOvernightTasks());
    }

    if (req.method === "POST" && pathname === "/api/overnight/queue") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, enqueueOvernightTask(body));
    }

    if (req.method === "POST" && pathname === "/api/overnight/run-next") {
      return sendJson(res, 200, await runNextOvernightTask());
    }

    if (req.method === "POST" && pathname === "/api/briefing/morning") {
      const body = await readJsonBody(req);
      const brief = await buildMorningBriefing();
      let telegram = null;
      if (body.sendTelegram) {
        telegram = await deliverTelegramBriefing(brief.briefing);
      }
      return sendJson(res, 200, { ...brief, telegram });
    }

    if (req.method === "GET" && pathname === "/api/creative/status") {
      return sendJson(res, 200, await getCreativeConnectorsStatus());
    }

    if (req.method === "POST" && pathname === "/api/creative/endpoints") {
      const body = await readJsonBody(req);
      const saved = saveCreativeEndpoints(body);
      return sendJson(res, saved.ok ? 200 : 400, saved);
    }

    if (req.method === "POST" && pathname === "/api/creative/run") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await runCreativeAction(body));
    }

    if (req.method === "GET" && pathname === "/api/config/ai-keys") {
      return sendJson(res, 200, getAiKeysStatus());
    }

    if (req.method === "POST" && pathname === "/api/config/ai-keys") {
      const payload = await readJsonBody(req);
      const status = saveAiKeys(payload || {});
      return sendJson(res, 200, { ok: true, ...status });
    }

    if (req.method === "POST" && pathname === "/api/config/omniroute-key") {
      const { apiKey } = await readJsonBody(req);
      if (!apiKey || !String(apiKey).trim()) {
        return sendJson(res, 400, { error: "apiKey is required" });
      }
      const status = saveAiKeys({ omniroute: String(apiKey).trim() });
      return sendJson(res, 200, { ok: true, ...status });
    }

    if (req.method === "GET" && pathname === "/api/skills") {
      return sendJson(res, 200, {
        ok: true,
        skills: listSkills().map(({ slug, name, description, path: p }) => ({ slug, name, description, path: p })),
      });
    }

    if (req.method === "POST" && pathname === "/api/skills") {
      const body = await readJsonBody(req);
      const saved = saveSkill(body || {});
      return sendJson(res, saved.ok ? 200 : 400, saved);
    }

    if (req.method === "DELETE" && pathname.startsWith("/api/skills/")) {
      const slug = decodeURIComponent(pathname.slice("/api/skills/".length));
      const resDel = deleteSkill(slug);
      return sendJson(res, resDel.ok ? 200 : 404, resDel);
    }

    if (req.method === "POST" && pathname === "/api/screen/draw") {
      const body = await readJsonBody(req);
      const out = await drawScreenOverlay(body || {});
      return sendJson(res, out.ok ? 200 : 500, out);
    }

    if (req.method === "POST" && pathname === "/api/screen/area-ask") {
      const body = await readJsonBody(req);
      const cap = await captureScreenRegionJpeg(body || {});
      if (!cap.ok) return sendJson(res, 500, cap);
      await drawScreenOverlay({
        type: "box",
        x: body?.x ?? 0.25,
        y: body?.y ?? 0.25,
        w: body?.w ?? 0.3,
        h: body?.h ?? 0.3,
        label: "Inspecting area",
        color: "cyan",
        durationMs: 3500,
      }).catch(() => {});
      const q = String(body?.prompt || "Explain what is inside this highlighted screen area and what I should do next.").trim();
      const brain = await runAgentBrain({
        prompt: `[Area-Select Vision Question] ${q}`,
        includeScreenshot: false,
        overrideImageBase64: cap.base64,
      });
      return sendJson(res, 200, { ok: true, region: cap.region, reply: brain.reply, model: brain.model });
    }

    if (req.method === "GET" && pathname === "/api/live/status") {
      const keys = loadAiKeys();
      return sendJson(res, 200, {
        ok: true,
        available: Boolean(keys.gemini) && !isLiveCoolingDown(),
        hasGeminiKey: Boolean(keys.gemini),
        model: DEFAULT_LIVE_MODEL,
        voice: DEFAULT_LIVE_VOICE,
        ...getLiveCooldownInfo(),
      });
    }

    if (req.method === "POST" && pathname === "/api/tts") {
      const { text, voice = "am_fenrir", speed = 1.0 } = await readJsonBody(req);
      if (!text || !String(text).trim()) {
        return sendJson(res, 400, { error: "text is required" });
      }
      const ttsUrl = process.env.JARVIS_TTS_URL || "http://127.0.0.1:8788/tts";
      const ttsResp = await fetch(ttsUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: String(text), voice, speed }),
        signal: AbortSignal.timeout(15000),
      });
      if (!ttsResp.ok) {
        return sendJson(res, 502, { error: `Kokoro TTS error HTTP ${ttsResp.status}` });
      }
      const wav = Buffer.from(await ttsResp.arrayBuffer());
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
        "Content-Length": String(wav.length),
      });
      return res.end(wav);
    }

    if (req.method === "POST" && pathname === "/api/stt") {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 4 * 1024 * 1024) {
          return sendJson(res, 413, { error: "Audio clip too large" });
        }
        chunks.push(chunk);
      }
      const audioBuf = Buffer.concat(chunks);
      if (audioBuf.length === 0) {
        return sendJson(res, 400, { error: "Empty audio body" });
      }
      const ctype = String(req.headers["content-type"] || "audio/webm").split(";")[0].trim();
      const extMap = { "audio/mp4": "m4a", "audio/m4a": "m4a", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3" };
      const ext = extMap[ctype] || "webm";
      const groqKey = loadAiKeys().groq;
      if (groqKey && !process.env.JARVIS_STT_URL) {
        try {
          const fd = new FormData();
          fd.append("file", new Blob([audioBuf], { type: ctype }), `clip.${ext}`);
          fd.append("model", "whisper-large-v3-turbo");
          fd.append("language", "en");
          fd.append("temperature", "0");
          fd.append("prompt", "Hey Jarvis. Bye Jarvis.");
          const gResp = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
            method: "POST",
            headers: { Authorization: `Bearer ${groqKey}` },
            body: fd,
            signal: AbortSignal.timeout(12000),
          });
          if (gResp.ok) {
            const gData = await gResp.json();
            const filtered = filterWhisperSttText(gData?.text);
            return sendJson(res, 200, {
              ok: true,
              text: filtered.text,
              filtered: filtered.filtered,
              model: "groq/whisper-large-v3-turbo",
            });
          }
        } catch {}
      }
      const sttUrl = process.env.JARVIS_STT_URL || "http://127.0.0.1:8788/stt";
      const sttResp = await fetch(sttUrl, {
        method: "POST",
        headers: {
          "Content-Type": req.headers["content-type"] || "audio/webm",
        },
        body: audioBuf,
        signal: AbortSignal.timeout(15000),
      });
      const data = await sttResp.json();
      if (sttResp.ok && data && typeof data.text === "string") {
        const filtered = filterWhisperSttText(data.text);
        return sendJson(res, 200, { ...data, text: filtered.text, filtered: filtered.filtered });
      }
      return sendJson(res, sttResp.status, data);
    }

    return sendJson(res, 404, { error: "Unknown API route" });
  } catch (err) {
    return sendJson(res, 500, { error: "Internal server error" });
  }
});

function decodeWsFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const opcode = buffer[offset] & 0x0f;
    const masked = (buffer[offset + 1] & 0x80) !== 0;
    let len = buffer[offset + 1] & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      break;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.length) break;
    let payload = buffer.subarray(pos + maskLen, pos + maskLen + len);
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i % 4];
      payload = out;
    }
    offset = pos + maskLen + len;
    if (opcode === 0x8) return { messages, rest: Buffer.alloc(0), closed: true };
    if (opcode === 0x1) messages.push(payload.toString("utf8"));
  }
  return { messages, rest: buffer.subarray(offset), closed: false };
}

function encodeWsFrame(payload, firstByte = 0x82) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([firstByte, len]);
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = firstByte;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsBinaryFrame(payload) {
  return encodeWsFrame(payload, 0x82);
}

function encodeWsTextFrame(text) {
  return encodeWsFrame(Buffer.from(String(text || ""), "utf8"), 0x81);
}

function attachLiveVoiceClient(sock) {
  const sendWs = (obj) => {
    if (sock.destroyed || !sock.writable) return;
    try {
      sock.write(encodeWsTextFrame(JSON.stringify(obj)));
    } catch {}
  };
  const keys = loadAiKeys();
  if (!keys.gemini) {
    sendWs({ type: "fallback", reason: "key", message: "No Gemini API key configured." });
    try { sock.end(); } catch {}
    return;
  }

  const liveTools = [
    {
      functionDeclarations: [
        {
          name: "run_mac_task",
          description:
            "Execute any Mac action, open app/URL, check WhatsApp/Gmail/Second Brain/deadlines, or answer using Mac screen vision.",
          parameters: {
            type: "OBJECT",
            properties: {
              request: { type: "STRING", description: "Exact user task or question for Sunday Hub." },
            },
            required: ["request"],
          },
        },
        {
          name: "go_to_sleep",
          description: "Put Sunday Live into standby mode when Uday says Bye Sunday or go to sleep.",
          parameters: { type: "OBJECT", properties: {} },
        },
      ],
    },
  ];

  const liveSession = createGeminiLiveSession({
    apiKey: keys.gemini,
    model: DEFAULT_LIVE_MODEL,
    voice: DEFAULT_LIVE_VOICE,
    systemInstruction:
      "You are SUNDAY, Uday's real-time AI voice assistant on his MacBook. Keep spoken replies concise, natural, and conversational (1-2 sentences). Always call run_mac_task whenever Uday asks to control the Mac, check WhatsApp/Gmail/deadlines/Second Brain, or inspect his screen. Call go_to_sleep if he says Bye Sunday or stop listening.",
    tools: liveTools,
    onEvent: async (ev) => {
      if (ev.type === "toolCall") {
        const responses = [];
        for (const call of ev.calls || []) {
          if (call.name === "go_to_sleep") {
            sendWs({ type: "sleepNow" });
            responses.push({ id: call.id, name: call.name, response: { ok: true } });
            continue;
          }
          if (call.name === "run_mac_task") {
            try {
              const res = await handleUserPrompt(String(call.args?.request || ""), { seeScreen: true });
              responses.push({
                id: call.id,
                name: call.name,
                response: { reply: res?.message?.text || "Done." },
              });
            } catch (err) {
              responses.push({
                id: call.id,
                name: call.name,
                response: { error: err?.message || "Task failed" },
              });
            }
          }
        }
        if (responses.length > 0) liveSession.sendToolResponses(responses);
        return;
      }
      sendWs(ev);
      if (ev.type === "fallback" || ev.type === "closed") {
        try { sock.end(); } catch {}
      }
    },
  });

  let buf = Buffer.alloc(0);
  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const parsed = decodeWsFrames(buf);
    buf = parsed.rest;
    if (parsed.closed) {
      liveSession.close();
      sock.end();
      return;
    }
    for (const raw of parsed.messages) {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === "pcm" && msg.data) liveSession.sendPcm(msg.data);
        else if (msg.type === "text" && msg.text) liveSession.sendText(msg.text);
      } catch {}
    }
  });
  sock.on("close", () => liveSession.close());
  sock.on("error", () => liveSession.close());
}

const screenWsClients = new Map();
let stopFfmpegStream = null;
let latestScreenPacket = null;
let latestScreenSeq = 0;

function sendLatestToClient(sock, clientState) {
  if (!clientState.ready || !latestScreenPacket || clientState.lastSeq === latestScreenSeq) {
    return;
  }
  if (sock.destroyed || !sock.writable) {
    screenWsClients.delete(sock);
    return;
  }
  clientState.ready = false;
  clientState.lastSeq = latestScreenSeq;
  sock.write(latestScreenPacket);
}

function broadcastScreenFrame(jpegBuf) {
  latestScreenSeq += 1;
  latestScreenPacket = encodeWsBinaryFrame(jpegBuf);
  for (const [sock, clientState] of screenWsClients) {
    sendLatestToClient(sock, clientState);
  }
}

function attachScreenClient(sock) {
  const clientState = { ready: true, lastSeq: 0 };
  screenWsClients.set(sock, clientState);
  if (!stopFfmpegStream) {
    stopFfmpegStream = startScreenStream(broadcastScreenFrame);
  } else if (latestScreenPacket) {
    sendLatestToClient(sock, clientState);
  }
  let buf = Buffer.alloc(0);
  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const parsed = decodeWsFrames(buf);
    buf = parsed.rest;
    if (parsed.closed) {
      sock.end();
      return;
    }
    for (const msg of parsed.messages) {
      if (msg === "next") {
        clientState.ready = true;
        sendLatestToClient(sock, clientState);
      } else if (msg === "quality:hd") {
        stopFfmpegStream?.setQuality?.(1440, 72);
      } else if (msg === "quality:crisp") {
        stopFfmpegStream?.setQuality?.(1024, 58);
      } else if (msg === "quality:fast") {
        stopFfmpegStream?.setQuality?.(760, 42);
      }
    }
  });
  const cleanup = () => {
    screenWsClients.delete(sock);
    if (screenWsClients.size === 0 && stopFfmpegStream) {
      stopFfmpegStream();
      stopFfmpegStream = null;
      latestScreenPacket = null;
    }
  };
  sock.on("close", cleanup);
  sock.on("error", cleanup);
}

server.on("upgrade", (req, socket) => {
  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp)) {
    socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
    socket.destroy();
    return;
  }
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const isInput = urlObj.pathname === "/ws/input";
  const isScreen = urlObj.pathname === "/ws/screen";
  const isLive = urlObj.pathname === "/ws/live";
  if ((!isInput && !isScreen && !isLive) || !isAuthorized(req, urlObj)) {
    if (isInput || isScreen || isLive) recordAuthFailure(clientIp);
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  authFailures.delete(clientIp);
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n",
    ].join("\r\n")
  );

  if (isScreen) {
    attachScreenClient(socket);
    return;
  }
  if (isLive) {
    attachLiveVoiceClient(socket);
    return;
  }

  let buf = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const parsed = decodeWsFrames(buf);
    buf = parsed.rest;
    if (parsed.closed) {
      socket.end();
      return;
    }
    for (const msg of parsed.messages) {
      try {
        const payload = JSON.parse(msg);
        sendScreenInput(payload).catch(() => {});
      } catch {}
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`jarvis-hub listening at http://${HOST}:${PORT}`);
  console.log(`Auth token file: ~/.jarvis/hub-token`);
});

const stopTelegramPoller = startTelegramBotPoller();
const stopAutopilot = startAutopilotScheduler();

// Urgent dynamic deadline checkpoint tick every 5 mins (fires <= 6h dynamic intervals on time)
setInterval(() => {
  try {
    const dueReminders = evaluateLeadTimeReminders();
    if (dueReminders.length > 0) {
      const openTasks = listIntelTasks("open").tasks || [];
      const st = loadState();
      const isSilent = st.mode === "class" || st.mode === "meeting" || st.mode === "night";
      appendMessage({
        role: "assistant",
        text: formatGentleReminder(openTasks, dueReminders),
        model: "task-radar",
        mode: st.mode,
        silent: isSilent,
      });
      broadcast("state", loadState());
    }
  } catch {}
}, 5 * 60_000).unref();

// Gentle 30-min WhatsApp Task & Deadline Radar (respects silent modes; never auto-runs tasks)
setInterval(async () => {
  try {
    const resScan = await scanForTasksAndDeadlines({ includeGmail: false });
    if ((resScan.dueReminders || []).length > 0) {
      const st = loadState();
      const isSilent = st.mode === "class" || st.mode === "meeting" || st.mode === "night";
      appendMessage({
        role: "assistant",
        text: resScan.reminderText,
        model: "task-radar",
        mode: st.mode,
        silent: isSilent,
      });
      broadcast("state", loadState());
    }
  } catch {}
}, 30 * 60_000).unref();

function shutdownCleanly() {
  stopTelegramPoller();
  stopAutopilot();
  if (stopFfmpegStream) {
    stopFfmpegStream();
    stopFfmpegStream = null;
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
}

process.on("SIGTERM", shutdownCleanly);
process.on("SIGINT", shutdownCleanly);
