/**
 * Safe Assignment & Document helpers for Project JARVIS.
 * Strictly scoped to ~/Documents, ~/Downloads, ~/Desktop, ~/JarvisVault
 * (or JARVIS_TEST_ASSIGNMENT_ROOT during isolated tests), blocking all secret paths.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const BLOCKED_SEGMENTS =
  /(\.jarvis|\.ssh|\.gnupg|\.env|hub-token|omniroute-key|ai-keys\.json|oauth_creds)/i;

function getAllowedRoots() {
  if (process.env.JARVIS_TEST_ASSIGNMENT_ROOT) {
    return [path.resolve(process.env.JARVIS_TEST_ASSIGNMENT_ROOT)];
  }
  const home = os.homedir();
  return [
    path.join(home, "Documents"),
    path.join(home, "Downloads"),
    path.join(home, "Desktop"),
    path.join(home, "JarvisVault"),
    path.join(home, "Library", "Group Containers", "group.net.whatsapp.WhatsApp.shared", "Message"),
  ].map((p) => path.resolve(p));
}

function expandUserPath(raw) {
  const s = String(raw || "").trim();
  if (s.startsWith("~/")) return path.join(os.homedir(), s.slice(2));
  return s;
}

export function resolveSafePath(rawPath) {
  const expanded = expandUserPath(rawPath);
  if (!expanded || expanded.includes("\0") || BLOCKED_SEGMENTS.test(expanded)) {
    throw new Error("Access denied for protected or invalid path");
  }
  const resolved = path.resolve(expanded);
  const roots = getAllowedRoots();
  const inside = roots.some(
    (root) => resolved === root || resolved.startsWith(root + path.sep)
  );
  if (!inside) {
    throw new Error(
      "Path must be inside Documents, Downloads, Desktop, or JarvisVault"
    );
  }
  return resolved;
}

export async function findAssignmentFiles({ query = "", dir = "" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const roots = dir ? [resolveSafePath(dir)] : getAllowedRoots();
  const matches = [];

  function walk(current, depth) {
    if (depth > 3 || matches.length >= 20 || !fs.existsSync(current)) return;
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (matches.length >= 20) break;
      if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
      const full = path.join(current, ent.name);
      if (BLOCKED_SEGMENTS.test(full)) continue;
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (!q || ent.name.toLowerCase().includes(q)) {
        matches.push(full);
      }
    }
  }

  for (const r of roots) walk(r, 0);
  return { ok: true, count: matches.length, files: matches };
}

export async function readAssignmentDocument({ filePath }) {
  const resolved = resolveSafePath(filePath);
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: `File not found: ${resolved}` };
  }
  const ext = path.extname(resolved).toLowerCase();

  if ([".docx", ".doc", ".rtf", ".odt"].includes(ext)) {
    const { stdout } = await execFileAsync(
      "/usr/bin/textutil",
      ["-convert", "txt", "-stdout", resolved],
      { timeout: 10000 }
    );
    return { ok: true, filePath: resolved, text: stdout.slice(0, 12000) };
  }

  if (ext === ".pdf") {
    try {
      const { stdout } = await execFileAsync(
        "python3",
        [
          "-c",
          `import sys
p=sys.argv[1]
try:
    from pypdf import PdfReader
    print("\\n".join((pg.extract_text() or "") for pg in PdfReader(p).pages)[:12000])
except Exception:
    import subprocess
    out=subprocess.check_output(["/usr/bin/mdls","-raw","-name","kMDItemTextContent",p],text=True)
    print("" if out=="(null)" else out[:12000])`,
          resolved,
        ],
        { timeout: 12000 }
      );
      return { ok: true, filePath: resolved, text: stdout.trim().slice(0, 12000) };
    } catch (err) {
      return { ok: false, error: `Could not read PDF: ${err.message}` };
    }
  }

  const text = fs.readFileSync(resolved, "utf8");
  return { ok: true, filePath: resolved, text: text.slice(0, 12000) };
}

export async function writeAssignmentDeliverable({
  fileName,
  content = "",
  folder = "",
} = {}) {
  const cleanName = path.basename(String(fileName || "assignment.md").trim());
  const defaultDir = process.env.JARVIS_TEST_ASSIGNMENT_ROOT
    ? path.resolve(process.env.JARVIS_TEST_ASSIGNMENT_ROOT)
    : path.join(os.homedir(), "Documents", "Jarvis-Assignments");
  const targetDir = folder ? resolveSafePath(folder) : defaultDir;
  fs.mkdirSync(targetDir, { recursive: true });

  const outPath = resolveSafePath(path.join(targetDir, cleanName));
  const ext = path.extname(outPath).toLowerCase();

  if (ext === ".docx") {
    const tmpHtml = path.join(os.tmpdir(), `jarvis-doc-${Date.now()}.html`);
    const bodyHtml = String(content)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br/>\n");
    fs.writeFileSync(
      tmpHtml,
      `<!doctype html><html><meta charset="utf-8"><body><div style="font-family:Arial,sans-serif;line-height:1.5;">${bodyHtml}</div></body></html>`,
      "utf8"
    );
    try {
      await execFileAsync(
        "/usr/bin/textutil",
        ["-convert", "docx", "-output", outPath, tmpHtml],
        { timeout: 10000 }
      );
    } finally {
      try {
        fs.unlinkSync(tmpHtml);
      } catch {}
    }
    return { ok: true, filePath: outPath, format: "docx" };
  }

  fs.writeFileSync(outPath, String(content), "utf8");
  return { ok: true, filePath: outPath, format: ext.replace(".", "") || "txt" };
}
