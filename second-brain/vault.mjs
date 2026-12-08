/**
 * Portable Obsidian Markdown Second Brain manager.
 * Zero lock-in: every memory is plain human-readable Markdown with YAML frontmatter.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_VAULT_DIR = path.join(os.homedir(), "JarvisVault");
const SUBDIRS = [
  "00-Inbox",
  "10-YouTube",
  "20-Comms",
  "30-Knowledge",
  "40-Logs",
  "50-Audio-Memory",
];

export function getVaultDir() {
  return process.env.JARVIS_VAULT_DIR || DEFAULT_VAULT_DIR;
}

export function ensureVault() {
  const root = getVaultDir();
  for (const sub of SUBDIRS) {
    fs.mkdirSync(path.join(root, sub), { recursive: true });
  }
  const indexFile = path.join(root, "README.md");
  if (!fs.existsSync(indexFile)) {
    fs.writeFileSync(
      indexFile,
      [
        "# Jarvis Second Brain (Obsidian Vault)",
        "",
        "Portable Markdown memory owned 100% by you.",
        "- `00-Inbox/` — Voice ideas, file summaries, quick captures",
        "- `10-YouTube/` — Watch Later notes & video transcripts",
        "- `20-Comms/` — Triaged Email & WhatsApp summaries",
        "- `30-Knowledge/` — Chrome bookmarks, LinkedIn saves, GitHub notes",
        "- `40-Logs/` — Daily silent/class/overnight Jarvis activity logs",
        "- `50-Audio-Memory/` — Always-on ambient speech transcripts & live context",
        "",
      ].join("\n"),
      "utf8"
    );
  }
  return root;
}

function slugify(text) {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "note"
  );
}

export function saveMemoryNote({
  folder = "00-Inbox",
  title,
  body,
  source = "jarvis-voice",
  tags = [],
  reference = "",
}) {
  const root = ensureVault();
  const safeFolder = SUBDIRS.includes(folder) ? folder : "00-Inbox";
  const stamp = new Date().toISOString();
  const day = stamp.slice(0, 10);
  const hash = crypto
    .createHash("sha256")
    .update(`${title}|${source}|${reference}|${body.slice(0, 200)}`)
    .digest("hex")
    .slice(0, 10);

  const fileName = `${day}-${slugify(title)}-${hash}.md`;
  const filePath = path.join(root, safeFolder, fileName);

  const tagList = Array.from(new Set(["jarvis", ...tags]));
  const content = [
    "---",
    `title: "${title.replace(/"/g, '\\"')}"`,
    `source: "${source}"`,
    `reference: "${reference}"`,
    `created_at: "${stamp}"`,
    `dedupe_id: "${hash}"`,
    `tags: [${tagList.map((t) => `"${t}"`).join(", ")}]`,
    "---",
    "",
    `# ${title}`,
    "",
    body.trim(),
    "",
  ].join("\n");

  fs.writeFileSync(filePath, content, "utf8");
  return { filePath, fileName, dedupeId: hash };
}

function walkMarkdown(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdown(full, results);
    } else if (entry.name.endsWith(".md")) {
      results.push(full);
    }
  }
  return results;
}

export function getVaultStats() {
  const root = ensureVault();
  const files = walkMarkdown(root);
  return { vaultDir: root, totalNotes: files.length };
}

export function searchVault(query, limit = 8) {
  const root = ensureVault();
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (terms.length === 0) return [];

  const files = walkMarkdown(root);
  const scored = [];
  for (const file of files) {
    const raw = fs.readFileSync(file, "utf8");
    const lower = raw.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (path.basename(file).toLowerCase().includes(term)) score += 3;
      if (lower.includes(term)) score += 1;
    }
    if (score > 0) {
      const preview = raw
        .replace(/^---[\s\S]*?---\s*/, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 180);
      scored.push({
        file: path.relative(root, file),
        score,
        preview,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export function syncChromeBookmarks() {
  const chromeFile = path.join(
    os.homedir(),
    "Library",
    "Application Support",
    "Google",
    "Chrome",
    "Default",
    "Bookmarks"
  );
  if (!fs.existsSync(chromeFile)) {
    return { ok: false, reason: "Chrome Bookmarks file not found", count: 0 };
  }
  const parsed = JSON.parse(fs.readFileSync(chromeFile, "utf8"));
  const items = [];
  function visit(node, folderPath) {
    if (!node) return;
    if (node.type === "url" && node.url) {
      items.push({ name: node.name || node.url, url: node.url, folder: folderPath });
    }
    if (Array.isArray(node.children)) {
      const next = node.name ? `${folderPath}/${node.name}` : folderPath;
      for (const child of node.children) visit(child, next);
    }
  }
  for (const key of Object.keys(parsed.roots || {})) {
    visit(parsed.roots[key], key);
  }
  const root = ensureVault();
  const outPath = path.join(root, "30-Knowledge", "Chrome-Bookmarks.md");
  const lines = [
    "---",
    'title: "Chrome Bookmarks"',
    'source: "google-chrome-local"',
    `synced_at: "${new Date().toISOString()}"`,
    `total_bookmarks: ${items.length}`,
    "---",
    "",
    "# Chrome Bookmarks",
    "",
    ...items.slice(0, 500).map((b) => `- [${b.name.replace(/[\[\]]/g, "")}](${b.url}) _(${b.folder})_`),
    "",
  ];
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
  return { ok: true, outPath, count: items.length };
}
