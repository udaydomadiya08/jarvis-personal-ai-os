#!/usr/bin/env node
/**
 * macOS & JARVIS Personal AI OS Continuous Security Auditor.
 * Checks OS protections, persistence mechanisms (LaunchAgents/Daemons/cron),
 * infostealer IOCs, SSH/hosts integrity, non-localhost listening ports,
 * and file permissions.
 *
 * Usage:
 *   node scripts/mac_security_audit.mjs [--fix-perms] [--notify] [--json]
 */

import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const ARGS = new Set(process.argv.slice(2));
const FIX_PERMS = ARGS.has("--fix-perms");
const NOTIFY = ARGS.has("--notify");
const AS_JSON = ARGS.has("--json");

const findings = [];
const checks = [];

function addCheck(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) {
    findings.push({ severity: "HIGH", check: name, detail });
  }
}

function addWarn(name, detail) {
  checks.push({ name, ok: false, severity: "WARN", detail });
  findings.push({ severity: "WARN", check: name, detail });
}

function run(cmd) {
  try {
    return execSync(cmd, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }).trim();
  } catch (err) {
    return `${err.stdout || ""}${err.stderr || ""}`.trim();
  }
}

// 1. macOS core protections
const sip = run("csrutil status");
addCheck("macOS SIP", /enabled/i.test(sip), sip);

const gk = run("spctl --status");
addCheck("Gatekeeper", /assessments enabled/i.test(gk), gk);

const fw = run("/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate");
addCheck("Application Firewall", /State = 1/i.test(fw), fw);

const stealth = run("/usr/libexec/ApplicationFirewall/socketfilterfw --getstealthmode");
addCheck("Firewall Stealth Mode", /on/i.test(stealth), stealth);

const fv = run("fdesetup status");
addCheck("FileVault Disk Encryption", /FileVault is On/i.test(fv), fv);

// 2. Scan LaunchAgents & LaunchDaemons for obfuscated payloads or suspicious drops
const SUSPICIOUS_PATTERNS = [
  /base64\s+(-d|-D|--decode)/i,
  /\|\s*osascript/i,
  /curl\b[^|\n]*\|\s*(sh|bash|zsh|python|osascript)/i,
  /\(ASCII character \d+\)/i,
  /eth_call.*0x[a-f0-9]{40}/i,
  /txid=/i,
];

const agentDirs = [
  path.join(HOME, "Library/LaunchAgents"),
  "/Library/LaunchAgents",
  "/Library/LaunchDaemons",
];

let obfuscatedPlists = [];
for (const dir of agentDirs) {
  if (!fs.existsSync(dir)) continue;
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".plist")) continue;
    const full = path.join(dir, file);
    try {
      const text = fs.readFileSync(full, "utf8");
      for (const rx of SUSPICIOUS_PATTERNS) {
        if (rx.test(text)) {
          obfuscatedPlists.push(`${full} (matched ${rx})`);
          break;
        }
      }
    } catch {}
  }
}
addCheck(
  "LaunchAgent/Daemon Payload Scan",
  obfuscatedPlists.length === 0,
  obfuscatedPlists.length === 0 ? "Clean (0 obfuscated/C2 plists)" : obfuscatedPlists.join("; ")
);

// 3. Infostealer IOC files in ~
const iocCandidates = [
  path.join(HOME, ".txid"),
  path.join(HOME, ".passphrase"),
  ...fs.readdirSync(HOME)
    .filter((n) => /^tempFolder/i.test(n))
    .map((n) => path.join(HOME, n)),
];
const foundIocs = iocCandidates.filter((p) => fs.existsSync(p));
addCheck(
  "Infostealer Marker Scan (~/.txid, ~/.passphrase, tempFolder*)",
  foundIocs.length === 0,
  foundIocs.length === 0 ? "Clean" : `Found: ${foundIocs.join(", ")}`
);

// 4. SSH authorized_keys & /etc/hosts
const authKeysPath = path.join(HOME, ".ssh/authorized_keys");
const hasAuthKeys = fs.existsSync(authKeysPath) && fs.readFileSync(authKeysPath, "utf8").trim().length > 0;
if (hasAuthKeys) {
  addWarn("SSH authorized_keys present", `Verify keys in ${authKeysPath}`);
} else {
  addCheck("SSH authorized_keys", true, "None present");
}

const hostsRaw = fs.readFileSync("/etc/hosts", "utf8");
const nonLocalHosts = hostsRaw
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"))
  .filter((l) => !/^(127\.0\.0\.1\s+localhost|::1\s+localhost|255\.255\.255\.255\s+broadcasthost)$/i.test(l));
addCheck(
  "/etc/hosts Integrity",
  nonLocalHosts.length === 0,
  nonLocalHosts.length === 0 ? "Clean (default localhost entries only)" : nonLocalHosts.join("; ")
);

// 5. Listening TCP ports bound outside 127.0.0.1 / ::1
const ALLOWED_WILDCARD_PROCS = new Set(["rapportd", "ControlCe"]);
const listenOut = run("lsof -nP -iTCP -sTCP:LISTEN");
const nonLocalListeners = [];
for (const line of listenOut.split("\n").slice(1)) {
  const cols = line.trim().split(/\s+/);
  if (cols.length < 9) continue;
  const cmd = cols[0];
  const addr = cols[cols.length - 2];
  if (addr.startsWith("127.0.0.1:") || addr.startsWith("[::1]:")) continue;
  if (ALLOWED_WILDCARD_PROCS.has(addr.startsWith("*:") ? cmd : "")) continue;
  if (!ALLOWED_WILDCARD_PROCS.has(cmd)) {
    nonLocalListeners.push(`${cmd} listening on ${addr}`);
  }
}
addCheck(
  "Non-Localhost TCP Listeners",
  nonLocalListeners.length === 0,
  nonLocalListeners.length === 0
    ? "All user/JARVIS services strictly bound to 127.0.0.1"
    : nonLocalListeners.join("; ")
);

// 6. Permissions on ~/.jarvis and ~/.ssh
const permTargets = [
  { p: path.join(HOME, ".jarvis"), dirMode: 0o700, fileMode: 0o600 },
  { p: path.join(HOME, ".ssh"), dirMode: 0o700, fileMode: 0o600 },
];
const permIssues = [];
for (const target of permTargets) {
  if (!fs.existsSync(target.p)) continue;
  const st = fs.statSync(target.p);
  const mode = st.mode & 0o777;
  if ((mode & 0o077) !== 0) {
    if (FIX_PERMS) {
      fs.chmodSync(target.p, target.dirMode);
    } else {
      permIssues.push(`${target.p} mode ${mode.toString(8)}`);
    }
  }
  for (const child of fs.readdirSync(target.p)) {
    if (child === "app" || child === "tts-venv") continue;
    const cp = path.join(target.p, child);
    try {
      const cst = fs.statSync(cp);
      if (cst.isFile()) {
        const cmode = cst.mode & 0o777;
        if ((cmode & 0o077) !== 0) {
          if (FIX_PERMS) {
            fs.chmodSync(cp, target.fileMode);
          } else {
            permIssues.push(`${cp} mode ${cmode.toString(8)}`);
          }
        }
      }
    } catch {}
  }
}
addCheck(
  "Sensitive Folder Permissions (~/.jarvis, ~/.ssh)",
  permIssues.length === 0,
  permIssues.length === 0 ? "0700/0600 enforced" : permIssues.join("; ")
);

const highFindings = findings.filter((f) => f.severity === "HIGH");
const report = {
  ok: highFindings.length === 0,
  scannedAt: new Date().toISOString(),
  highCount: highFindings.length,
  warnCount: findings.length - highFindings.length,
  checks,
};

if (NOTIFY && highFindings.length > 0) {
  const msg = highFindings.map((f) => `${f.check}: ${f.detail}`).join(" | ").slice(0, 180);
  try {
    execFileSync("osascript", [
      "-e",
      `display notification ${JSON.stringify(msg)} with title "JARVIS Security Alert" sound name "Basso"`,
    ]);
  } catch {}
}

if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`MAC SECURITY AUDIT — ${report.ok ? "ALL CHECKS PASSED" : `${highFindings.length} HIGH FINDINGS`}`);
  for (const c of checks) {
    console.log(`- [${c.ok ? "PASS" : c.severity || "FAIL"}] ${c.name}: ${c.detail}`);
  }
}

if (highFindings.length > 0) process.exit(1);
