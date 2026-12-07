/**
 * Persistent Cloudflare Quick Tunnel supervisor for Project JARVIS.
 * Runs under launchd (com.jarvis.tunnel), captures the live trycloudflare.com URL,
 * writes ~/.jarvis/tunnel-url, and updates the public-URL-only GitHub Gist pointer
 * so mobile clients auto-heal with zero manual re-pairing after Mac reboots.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const JARVIS_DIR = path.join(os.homedir(), ".jarvis");
const URL_FILE = path.join(JARVIS_DIR, "tunnel-url");
const GIST_ID_FILE = path.join(JARVIS_DIR, "tunnel-gist-id");
const CLOUDFLARED_BIN = fs.existsSync("/opt/homebrew/bin/cloudflared")
  ? "/opt/homebrew/bin/cloudflared"
  : "cloudflared";
const GH_BIN = fs.existsSync("/opt/homebrew/bin/gh")
  ? "/opt/homebrew/bin/gh"
  : "gh";

let lastPublishedUrl = "";

async function publishTunnelUrl(url) {
  if (!url || url === lastPublishedUrl) return;
  lastPublishedUrl = url;
  fs.mkdirSync(JARVIS_DIR, { recursive: true });
  fs.writeFileSync(URL_FILE, `${url}\n`, "utf8");
  console.log(`[tunnel_daemon] Active URL: ${url}`);

  if (fs.existsSync(GIST_ID_FILE)) {
    const gistId = fs.readFileSync(GIST_ID_FILE, "utf8").trim();
    if (gistId) {
      try {
        await execFileAsync(GH_BIN, ["gist", "edit", gistId, URL_FILE], {
          timeout: 15000,
        });
        console.log(`[tunnel_daemon] Updated Gist pointer ${gistId}`);
      } catch (err) {
        console.error(`[tunnel_daemon] Gist update failed: ${err.message}`);
      }
    }
  }
}

const child = spawn(
  CLOUDFLARED_BIN,
  ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:8787"],
  { stdio: ["ignore", "pipe", "pipe"] }
);

const urlRe = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
function handleChunk(chunk) {
  const txt = chunk.toString("utf8");
  process.stdout.write(txt);
  const m = txt.match(urlRe);
  if (m) {
    publishTunnelUrl(m[0]);
  }
}

child.stdout.on("data", handleChunk);
child.stderr.on("data", handleChunk);

function shutdown() {
  if (child.exitCode === null && !child.killed) {
    child.kill("SIGTERM");
  }
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

child.on("exit", (code) => {
  process.exit(code ?? 1);
});
