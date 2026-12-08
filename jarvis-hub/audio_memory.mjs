/**
 * Always-On Ambient Audio Memory -> Obsidian Brain + Live RAG Context.
 * Stores daily timestamped transcripts in ~/JarvisVault/50-Audio-Memory/YYYY-MM-DD.md
 * and maintains LIVE_CONTEXT.md for instant real-time retrieval across all chats.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureVault, getVaultDir, searchVault } from "../second-brain/vault.mjs";

const SEEN_FILE = "seen-hashes.json";
const LIVE_FILE = "LIVE_CONTEXT.md";

function audioDir() {
  const root = ensureVault();
  const dir = path.join(root, "50-Audio-Memory");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function loadSeenHashes() {
  const file = path.join(audioDir(), SEEN_FILE);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSeenHashes(hashes) {
  const file = path.join(audioDir(), SEEN_FILE);
  fs.writeFileSync(file, JSON.stringify(hashes.slice(-1000)), "utf8");
}

function formatIstParts(isoTs) {
  const dt = isoTs ? new Date(isoTs) : new Date();
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
    .formatToParts(safe)
    .reduce((acc, p) => {
      acc[p.type] = p.value;
      return acc;
    }, {});
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  return { day, time, iso: safe.toISOString() };
}

export function ingestAudioTranscript({
  text,
  recordedAt,
  durationSec = 180,
  device = "samsung-m35",
  source = "phone-ambient-mic",
}) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean || clean.length < 3) {
    return { ok: false, skipped: true, reason: "empty-transcript" };
  }

  const { day, time, iso } = formatIstParts(recordedAt);
  const hash = crypto
    .createHash("sha256")
    .update(`${day}|${time.slice(0, 5)}|${clean.slice(0, 120)}`)
    .digest("hex")
    .slice(0, 16);

  const seen = loadSeenHashes();
  if (seen.includes(hash)) {
    return { ok: true, duplicate: true, hash };
  }
  seen.push(hash);
  saveSeenHashes(seen);

  const dir = audioDir();
  const dailyPath = path.join(dir, `${day}.md`);
  if (!fs.existsSync(dailyPath)) {
    const header = [
      "---",
      `title: "Audio Memory ${day}"`,
      `source: "${source}"`,
      `device: "${device}"`,
      `date: "${day}"`,
      'tags: ["jarvis", "audio-memory", "rag"]',
      "---",
      "",
      `# Ambient Audio Memory (${day})`,
      "",
    ].join("\n");
    fs.writeFileSync(dailyPath, header, "utf8");
  }

  const line = `- **[${time} IST | ${Math.round(Number(durationSec) || 0)}s | ${device}]** ${clean}\n`;
  fs.appendFileSync(dailyPath, line, "utf8");

  updateLiveContextFile({ day, time, iso, device, clean });

  return {
    ok: true,
    hash,
    dailyPath,
    vaultRelative: path.relative(getVaultDir(), dailyPath),
    chars: clean.length,
  };
}

function updateLiveContextFile({ day, time, device, clean }) {
  const livePath = path.join(audioDir(), LIVE_FILE);
  let existingLines = [];
  if (fs.existsSync(livePath)) {
    existingLines = fs
      .readFileSync(livePath, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("- **["));
  }
  existingLines.push(`- **[${day} ${time} IST | ${device}]** ${clean}`);
  const recent = existingLines.slice(-25);
  const content = [
    "---",
    'title: "Live Ambient Audio Context"',
    'source: "phone-ambient-mic"',
    `updated_at: "${new Date().toISOString()}"`,
    'tags: ["jarvis", "live-context", "audio-memory"]',
    "---",
    "",
    "# Live Ambient Audio Context (Rolling Window)",
    "",
    ...recent,
    "",
  ].join("\n");
  fs.writeFileSync(livePath, content, "utf8");
}

export function getLiveAudioContext(maxEntries = 10) {
  const livePath = path.join(audioDir(), LIVE_FILE);
  if (!fs.existsSync(livePath)) return [];
  const lines = fs
    .readFileSync(livePath, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("- **["));
  return lines.slice(-maxEntries);
}

export function buildRagContext(query, limit = 6) {
  const liveLines = getLiveAudioContext(8);
  const vaultHits = query && String(query).trim().length >= 2 ? searchVault(String(query), limit) : [];

  const sections = [];
  if (liveLines.length > 0) {
    sections.push(`Recent ambient audio (from phone mic):\n${liveLines.join("\n")}`);
  }
  if (vaultHits.length > 0) {
    const formatted = vaultHits
      .map((h) => `- [${h.file}] (score=${h.score}): ${h.preview}`)
      .join("\n");
    sections.push(`Obsidian Brain RAG matches:\n${formatted}`);
  }
  return {
    liveCount: liveLines.length,
    vaultMatchCount: vaultHits.length,
    vaultHits,
    text: sections.join("\n\n"),
  };
}

export async function syncAudioMemoryFromCloud(workerUrl, secret) {
  if (!workerUrl) return { ok: false, reason: "no-worker-url" };
  try {
    const resp = await fetch(`${workerUrl.replace(/\/$/, "")}/audio-memory?limit=30`, {
      headers: secret ? { "x-nirma-secret": secret } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return { ok: false, status: resp.status };
    const data = await resp.json();
    const items = Array.isArray(data?.items) ? data.items : [];
    let added = 0;
    for (const item of items) {
      const res = ingestAudioTranscript(item);
      if (res.ok && !res.duplicate && !res.skipped) added += 1;
    }
    return { ok: true, fetched: items.length, added };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
