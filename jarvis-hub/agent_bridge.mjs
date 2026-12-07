/**
 * Bridge connecting Jarvis Hub Brain to local OpenClaw Gateway (127.0.0.1:18789)
 * and Hermes Agent CLI (`hermes -z ...`).
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function resolveBin(envVar, candidates) {
  const override = process.env[envVar];
  if (override) return override;
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[candidates.length - 1];
}

function getOpenClawBin() {
  return resolveBin("JARVIS_OPENCLAW_BIN", [
    "/opt/homebrew/bin/openclaw",
    "/usr/local/bin/openclaw",
    "openclaw",
  ]);
}

function getHermesBin() {
  const home = os.homedir();
  return resolveBin("JARVIS_HERMES_BIN", [
    path.join(home, ".local", "bin", "hermes"),
    "/opt/homebrew/bin/hermes",
    "/usr/local/bin/hermes",
    "hermes",
  ]);
}

function checkPortOpen(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const done = (ok) => {
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

export async function getAgentBridgeStatus() {
  const openclawBin = getOpenClawBin();
  const hermesBin = getHermesBin();
  const gatewayUp = await checkPortOpen("127.0.0.1", 18789);
  return {
    ok: true,
    openclaw: {
      bin: openclawBin,
      installed: openclawBin === "openclaw" || fs.existsSync(openclawBin),
      gatewayUp,
      gatewayAddr: "127.0.0.1:18789",
    },
    hermes: {
      bin: hermesBin,
      installed: hermesBin === "hermes" || fs.existsSync(hermesBin),
    },
  };
}

export async function delegateToExternalAgent({
  agent = "openclaw",
  prompt = "",
  timeoutMs = 45_000,
} = {}) {
  const taskPrompt = String(prompt || "").trim();
  if (!taskPrompt) {
    return { ok: false, reason: "Prompt is required for agent_delegate." };
  }

  const target = String(agent || "openclaw").toLowerCase();
  const safeTimeout = Math.min(Math.max(Number(timeoutMs) || 45_000, 5_000), 120_000);

  if (target === "hermes") {
    const bin = getHermesBin();
    try {
      const { stdout, stderr } = await execFileAsync(bin, ["-z", taskPrompt], {
        timeout: safeTimeout,
        maxBuffer: 2 * 1024 * 1024,
      });
      const text = String(stdout || stderr || "").trim();
      return {
        ok: true,
        agent: "hermes",
        output: text.slice(0, 4000),
      };
    } catch (err) {
      return {
        ok: false,
        agent: "hermes",
        reason: String(err?.stderr || err?.message || err).slice(0, 400),
      };
    }
  }

  if (target === "openclaw") {
    const bin = getOpenClawBin();
    try {
      const { stdout, stderr } = await execFileAsync(
        bin,
        ["agent", "-m", taskPrompt, "--json"],
        {
          timeout: safeTimeout,
          maxBuffer: 2 * 1024 * 1024,
        }
      );
      const raw = String(stdout || stderr || "").trim();
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {}
      const reply =
        parsed?.reply ||
        parsed?.text ||
        parsed?.message ||
        parsed?.result?.text ||
        raw;
      return {
        ok: true,
        agent: "openclaw",
        output: String(reply || "").slice(0, 4000),
      };
    } catch (err) {
      return {
        ok: false,
        agent: "openclaw",
        reason: String(err?.stderr || err?.message || err).slice(0, 400),
      };
    }
  }

  return { ok: false, reason: `Unsupported agent: ${agent}. Use "openclaw" or "hermes".` };
}
