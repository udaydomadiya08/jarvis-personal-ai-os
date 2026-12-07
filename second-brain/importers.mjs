/**
 * Second Brain bulk importers for Obsidian Markdown vault (~/JarvisVault).
 * Supports WhatsApp chat exports (.txt), YouTube links/playlists/transcripts (yt-dlp),
 * GitHub repos & stars (gh CLI), Apple Notes (osascript), ChatGPT conversations.json,
 * and Chrome bookmarks.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ensureVault, saveMemoryNote, syncChromeBookmarks } from "./vault.mjs";

const execFileAsync = promisify(execFile);

/**
 * Import a WhatsApp exported chat .txt file into 20-Comms/ as a clean Markdown digest.
 */
export function importWhatsAppExport(filePath, chatName = "") {
  if (!fs.existsSync(filePath)) {
    return { ok: false, reason: `File not found: ${filePath}` };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const title = chatName || path.basename(filePath, path.extname(filePath));
  const previewLines = lines.slice(-250);
  const saved = saveMemoryNote({
    folder: "20-Comms",
    title: `WhatsApp - ${title}`,
    body: [
      `Imported ${lines.length} total lines (showing latest ${previewLines.length}).`,
      "",
      ...previewLines.map((l) => `- ${l}`),
    ].join("\n"),
    source: "whatsapp-export",
    tags: ["whatsapp", "comms"],
    reference: filePath,
  });
  return { ok: true, lineCount: lines.length, ...saved };
}

/**
 * Import a YouTube URL or Watch Later JSON/CSV list into 10-YouTube/.
 */
export function importYouTubeLinks(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let savedCount = 0;
  for (const item of list) {
    const url = typeof item === "string" ? item : item?.url;
    if (!url) continue;
    const title = (typeof item === "object" && item?.title) || url;
    const notes = (typeof item === "object" && item?.notes) || "";
    saveMemoryNote({
      folder: "10-YouTube",
      title,
      body: [`URL: ${url}`, "", notes].filter(Boolean).join("\n"),
      source: "youtube",
      tags: ["youtube", "watch-later"],
      reference: url,
    });
    savedCount += 1;
  }
  return { ok: true, savedCount };
}

function findYtDlpBin() {
  const candidates = [
    process.env.JARVIS_YTDLP_BIN,
    "/Library/Frameworks/Python.framework/Versions/3.13/bin/yt-dlp",
    "/opt/homebrew/bin/yt-dlp",
    "yt-dlp",
  ].filter(Boolean);
  for (const c of candidates) {
    if (c === "yt-dlp" || fs.existsSync(c)) return c;
  }
  return null;
}

function stripVtt(vttText) {
  const lines = String(vttText || "").split(/\r?\n/);
  const kept = [];
  let prev = "";
  for (const raw of lines) {
    const line = raw.replace(/<[^>]+>/g, "").trim();
    if (
      !line ||
      line === "WEBVTT" ||
      line.startsWith("Kind:") ||
      line.startsWith("Language:") ||
      /^\d{2}:\d{2}/.test(line)
    ) {
      continue;
    }
    if (line !== prev) {
      kept.push(line);
      prev = line;
    }
  }
  return kept.join(" ").slice(0, 12000);
}

/**
 * Import a YouTube video or playlist (metadata + English auto-sub transcript when available).
 */
export async function importYouTubeUrl({ url, limit = 10 } = {}) {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) {
    return { ok: false, reason: "Valid YouTube URL is required." };
  }
  const ytDlp = findYtDlpBin();
  if (!ytDlp) {
    return { ok: false, reason: "yt-dlp not found on Mac." };
  }

  const maxItems = Math.min(Math.max(Number(limit) || 10, 1), 25);
  const { stdout } = await execFileAsync(
    ytDlp,
    ["--skip-download", "--dump-single-json", "--flat-playlist", "--playlist-end", String(maxItems), target],
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
  );
  const info = JSON.parse(String(stdout || "{}"));
  const entries = Array.isArray(info.entries) ? info.entries.slice(0, maxItems) : [info];

  let savedCount = 0;
  let transcriptCount = 0;
  const savedFiles = [];

  for (const entry of entries) {
    const videoUrl = entry.webpage_url || entry.url || target;
    const title = entry.title || videoUrl;
    let transcript = "";

    // For single videos (or first 3 entries), try pulling English auto-subtitles cleanly in a temp dir
    if (entries.length === 1 || savedCount < 2) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-yt-"));
      try {
        await execFileAsync(
          ytDlp,
          [
            "--skip-download",
            "--write-auto-sub",
            "--write-sub",
            "--sub-lang",
            "en",
            "--sub-format",
            "vtt",
            "-o",
            path.join(tmpDir, "sub.%(ext)s"),
            videoUrl,
          ],
          { timeout: 20_000 }
        );
        const vttFile = fs.readdirSync(tmpDir).find((f) => f.endsWith(".vtt"));
        if (vttFile) {
          transcript = stripVtt(fs.readFileSync(path.join(tmpDir, vttFile), "utf8"));
          if (transcript) transcriptCount += 1;
        }
      } catch {
        // Metadata still saves even if subtitles aren't available
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const body = [
      `URL: ${videoUrl}`,
      entry.channel || entry.uploader ? `Channel: ${entry.channel || entry.uploader}` : "",
      entry.description ? `\n## Description\n${String(entry.description).slice(0, 1200)}` : "",
      transcript ? `\n## Transcript\n${transcript}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const saved = saveMemoryNote({
      folder: "10-YouTube",
      title,
      body,
      source: "youtube-ytdlp",
      tags: ["youtube", transcript ? "transcript" : "bookmark"],
      reference: videoUrl,
    });
    savedCount += 1;
    savedFiles.push(saved.fileName);
  }

  return { ok: true, savedCount, transcriptCount, savedFiles };
}

/**
 * Import Uday's GitHub repositories & starred projects via `gh` CLI into 30-Knowledge/GitHub-Knowledge.md.
 */
export async function importGitHubKnowledge({ limit = 25, ghBin = "/opt/homebrew/bin/gh" } = {}) {
  const bin = fs.existsSync(ghBin) ? ghBin : "gh";
  const maxRows = Math.min(Math.max(Number(limit) || 25, 1), 60);

  let repos = [];
  let starred = [];
  try {
    const { stdout: repoOut } = await execFileAsync(
      bin,
      ["repo", "list", "--limit", String(maxRows), "--json", "nameWithOwner,description,url,stargazerCount,primaryLanguage"],
      { timeout: 15_000 }
    );
    repos = JSON.parse(String(repoOut || "[]"));
  } catch (err) {
    return { ok: false, reason: `gh repo list failed: ${err.message}` };
  }

  try {
    const { stdout: starOut } = await execFileAsync(
      bin,
      ["api", `user/starred?per_page=${Math.min(maxRows, 30)}`],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
    );
    const parsed = JSON.parse(String(starOut || "[]"));
    if (Array.isArray(parsed)) {
      starred = parsed.map((r) => ({
        nameWithOwner: r.full_name,
        description: r.description || "",
        url: r.html_url,
        language: r.language || "",
      }));
    }
  } catch {
    // Starred list is optional
  }

  const root = ensureVault();
  const outPath = path.join(root, "30-Knowledge", "GitHub-Knowledge.md");
  const lines = [
    "---",
    'title: "GitHub Repositories & Stars"',
    'source: "gh-cli"',
    `synced_at: "${new Date().toISOString()}"`,
    `repos_count: ${repos.length}`,
    `starred_count: ${starred.length}`,
    "---",
    "",
    "# My GitHub Repositories",
    "",
    ...repos.map(
      (r) =>
        `- [${r.nameWithOwner}](${r.url}) (${r.primaryLanguage?.name || "text"}, ★${r.stargazerCount ?? 0})${
          r.description ? ` — ${r.description}` : ""
        }`
    ),
    "",
    "# Starred Projects",
    "",
    ...starred.map(
      (r) =>
        `- [${r.nameWithOwner}](${r.url})${r.language ? ` (${r.language})` : ""}${
          r.description ? ` — ${r.description}` : ""
        }`
    ),
    "",
  ];
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
  return { ok: true, outPath, reposCount: repos.length, starredCount: starred.length };
}

/**
 * Import recent Apple Notes into 30-Knowledge/ via macOS osascript.
 */
export async function importAppleNotes({ limit = 20 } = {}) {
  const maxNotes = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const jxa = `
    const app = Application("Notes");
    const notes = app.notes();
    const out = [];
    for (let i = 0; i < Math.min(notes.length, ${maxNotes}); i++) {
      try {
        out.push({
          title: String(notes[i].name() || "Apple Note"),
          body: String(notes[i].plaintext() || "").slice(0, 8000),
          modified: String(notes[i].modificationDate() || "")
        });
      } catch (e) {}
    }
    JSON.stringify(out);
  `;
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const list = JSON.parse(String(stdout || "[]"));
    let savedCount = 0;
    for (const n of list) {
      if (!n.body && !n.title) continue;
      saveMemoryNote({
        folder: "30-Knowledge",
        title: n.title || "Apple Note",
        body: n.body || "",
        source: "apple-notes",
        tags: ["apple-notes"],
        reference: n.modified || "",
      });
      savedCount += 1;
    }
    return { ok: true, savedCount };
  } catch (err) {
    return { ok: false, reason: `Apple Notes import failed: ${err.message}` };
  }
}

/**
 * Import ChatGPT `conversations.json` export into 30-Knowledge/ Markdown notes.
 */
export function importChatGptExport({ filePath, limit = 30 } = {}) {
  const resolved = String(filePath || "").trim();
  if (!resolved || !fs.existsSync(resolved)) {
    return { ok: false, reason: `ChatGPT export file not found: ${resolved}` };
  }
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  const convos = Array.isArray(raw) ? raw.slice(0, Math.min(Math.max(Number(limit) || 30, 1), 100)) : [];
  let savedCount = 0;

  for (const c of convos) {
    const title = String(c.title || "ChatGPT Conversation").trim();
    const mapping = c.mapping || {};
    const turns = [];
    for (const node of Object.values(mapping)) {
      const msg = node?.message;
      const role = msg?.author?.role;
      const parts = msg?.content?.parts;
      if (!msg || !Array.isArray(parts) || (role !== "user" && role !== "assistant")) continue;
      const text = parts.filter((p) => typeof p === "string").join("\n").trim();
      if (text) {
        turns.push(`**${role === "user" ? "Uday" : "ChatGPT"}:** ${text.slice(0, 1500)}`);
      }
    }
    if (turns.length === 0) continue;
    saveMemoryNote({
      folder: "30-Knowledge",
      title: `ChatGPT - ${title}`,
      body: turns.slice(0, 30).join("\n\n"),
      source: "chatgpt-export",
      tags: ["chatgpt", "knowledge"],
      reference: c.id || resolved,
    });
    savedCount += 1;
  }
  return { ok: true, savedCount };
}

export async function runVaultImporter({ source, url, filePath, limit } = {}) {
  const src = String(source || "").toLowerCase();
  if (src === "chrome_bookmarks" || src === "bookmarks") {
    return syncChromeBookmarks();
  }
  if (src === "youtube") {
    return importYouTubeUrl({ url, limit });
  }
  if (src === "github") {
    return importGitHubKnowledge({ limit });
  }
  if (src === "apple_notes" || src === "notes") {
    return importAppleNotes({ limit });
  }
  if (src === "whatsapp") {
    return importWhatsAppExport(filePath);
  }
  if (src === "chatgpt_export" || src === "chatgpt") {
    return importChatGptExport({ filePath, limit });
  }
  return { ok: false, reason: `Unsupported importer source: ${source}` };
}
