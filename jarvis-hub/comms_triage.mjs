/**
 * F10: Gmail & WhatsApp Triage + Attachment File-to-AI Pipeline.
 * - Gmail: reads & triages via already signed-in Google Chrome (Allow JS from Apple Events).
 * - WhatsApp: reads local WhatsApp Desktop SQLite (read-only) first, with web.whatsapp.com fallback.
 * - Attachments: scans Downloads, Documents, and WhatsApp Message Media for .pdf/.docx/.txt/.md.
 * - Outbound sends: ONLY executed via sendApprovedCommsMessage() after explicit F7 approval.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_WA_CONTAINER = path.join(
  os.homedir(),
  "Library",
  "Group Containers",
  "group.net.whatsapp.WhatsApp.shared"
);

const ATTACHMENT_EXTS = new Set([".pdf", ".docx", ".txt", ".md", ".csv"]);
const BLOCKED_SEGMENTS = /(\.jarvis|\.ssh|\.gnupg|\.env|hub-token|omniroute-key|ai-keys\.json|oauth_creds)/i;

function getWhatsAppDbPath(overridePath) {
  return overridePath || process.env.JARVIS_WA_SQLITE_PATH || path.join(DEFAULT_WA_CONTAINER, "ChatStorage.sqlite");
}

function getWhatsAppMessageRoot(overrideRoot) {
  return overrideRoot || process.env.JARVIS_WA_MESSAGE_ROOT || path.join(DEFAULT_WA_CONTAINER, "Message");
}

async function runOsascript(lines) {
  const args = lines.flatMap((line) => ["-e", line]);
  const { stdout } = await execFileAsync("/usr/bin/osascript", args, { timeout: 25_000 });
  return String(stdout || "").trim();
}

async function runChromeTabJs({ matchUrlSubstr, fallbackOpenUrl, jsBody, waitSec = 2.0 }) {
  const b64 = Buffer.from(`(() => { ${jsBody} })()`, "utf8").toString("base64");
  const script = [
    'tell application "Google Chrome"',
    "  activate",
    "  if (count of windows) = 0 then make new window",
    "  set targetTab to missing value",
    "  repeat with w in windows",
    "    repeat with ti from 1 to (count of tabs of w)",
    "      set t to tab ti of w",
    `      if (URL of t as text) contains "${matchUrlSubstr}" then`,
    "        set targetTab to t",
    "        set active tab index of w to ti",
    "        exit repeat",
    "      end if",
    "    end repeat",
    "    if targetTab is not missing value then exit repeat",
    "  end repeat",
    "  if targetTab is missing value then",
    `    set targetTab to make new tab at end of tabs of front window with properties {URL:"${fallbackOpenUrl}"}`,
    `    delay ${waitSec}`,
    "  end if",
    `  set jsCode to "eval(atob('${b64}'))"`,
    "  set res to execute targetTab javascript jsCode",
    "  return res",
    "end tell",
  ];
  try {
    const raw = await runOsascript(script);
    try {
      return JSON.parse(raw);
    } catch {
      return { ok: true, raw };
    }
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    if (/Allow JavaScript from Apple Events/i.test(msg)) {
      return {
        ok: false,
        needsChromeJsPermission: true,
        reason: "Enable Chrome -> View -> Developer -> Allow JavaScript from Apple Events.",
      };
    }
    return { ok: false, reason: msg.slice(0, 240) };
  }
}

export async function gmailInbox({
  query = "",
  unreadOnly = false,
  limit = 12,
  accountIndex = 0,
  openIfMissing = true,
} = {}) {
  const acct = Math.max(0, Math.min(5, Number(accountIndex) || 0));
  const maxRows = Math.min(Math.max(Number(limit) || 12, 1), 30);
  const q = unreadOnly && !query ? "is:unread" : query;
  const targetUrl = q
    ? `https://mail.google.com/mail/u/${acct}/#search/${encodeURIComponent(q)}`
    : `https://mail.google.com/mail/u/${acct}/#inbox`;

  const jsBody = `
    const href = location.href || "";
    if (href.includes("accounts.google.com") || href.includes("workspace.google.com/intl")) {
      return JSON.stringify({ ok: false, needsLogin: true, accountIndex: ${acct}, url: href, reason: "Gmail u/${acct} is not signed in yet in Google Chrome." });
    }
    const accountEmail = (document.querySelector("a[aria-label*='Google Account'] img, [aria-label*='@']")?.getAttribute("aria-label") || "").match(/[\\w.+-]+@[\\w.-]+/)?.[0] || "u/${acct}";
    const rows = Array.from(document.querySelectorAll("tr.zA")).slice(0, ${maxRows});
    const emails = rows.map((tr, index) => {
      const unread = tr.classList.contains("zE");
      const senderEl = tr.querySelector(".yW span[email], .yW .yP, .yW .zF");
      const sender = (senderEl?.getAttribute("name") || senderEl?.textContent || "").trim();
      const senderEmail = (senderEl?.getAttribute("email") || "").trim();
      const subject = (tr.querySelector(".bog, .y6 span")?.textContent || "").trim();
      const snippet = (tr.querySelector(".y2")?.textContent || "").replace(/^\\s*-\\s*/, "").trim();
      const time = (tr.querySelector(".xW span")?.getAttribute("title") || tr.querySelector(".xW span")?.textContent || "").trim();
      const hasAttachment = Boolean(tr.querySelector(".yf img, [alt*='Attachment'], .brd"));
      return { index, accountIndex: ${acct}, accountEmail, unread, sender, senderEmail, subject, snippet, time, hasAttachment };
    });
    return JSON.stringify({ ok: true, mode: "gmail-chrome", accountIndex: ${acct}, accountEmail, url: href, count: emails.length, emails });
  `;

  return runChromeTabJs({
    matchUrlSubstr: `mail.google.com/mail/u/${acct}`,
    fallbackOpenUrl: openIfMissing ? targetUrl : "",
    jsBody,
    waitSec: 4.5,
  });
}

function getAllowedGmailAccounts() {
  if (process.env.JARVIS_ALLOWED_GMAILS) {
    return new Set(
      process.env.JARVIS_ALLOWED_GMAILS.split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
  }
  const cfgPath = path.join(os.homedir(), ".jarvis", "gmail-accounts.json");
  if (fs.existsSync(cfgPath)) {
    try {
      const list = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      if (Array.isArray(list) && list.length > 0) {
        return new Set(list.map((s) => String(s).trim().toLowerCase()).filter(Boolean));
      }
    } catch {}
  }
  return null;
}

async function readAllOpenGmailTabs({ maxRows = 10, q = "" } = {}) {
  const jsBody = `
    const href = location.href || "";
    if (!href.includes("mail.google.com") || href.includes("accounts.google.com")) {
      return JSON.stringify({ ok: false });
    }
    const accountEmail = (document.querySelector("a[aria-label*='Google Account'] img, [aria-label*='@']")?.getAttribute("aria-label") || "").match(/[\\w.+-]+@[\\w.-]+/)?.[0]?.toLowerCase() || "";
    const rows = Array.from(document.querySelectorAll("tr.zA")).slice(0, ${maxRows});
    const emails = rows.map((tr, index) => {
      const unread = tr.classList.contains("zE");
      const senderEl = tr.querySelector(".yW span[email], .yW .yP, .yW .zF");
      const sender = (senderEl?.getAttribute("name") || senderEl?.textContent || "").trim();
      const senderEmail = (senderEl?.getAttribute("email") || "").trim();
      const subject = (tr.querySelector(".bog, .y6 span")?.textContent || "").trim();
      const snippet = (tr.querySelector(".y2")?.textContent || "").replace(/^\\s*-\\s*/, "").trim();
      const time = (tr.querySelector(".xW span")?.getAttribute("title") || tr.querySelector(".xW span")?.textContent || "").trim();
      const hasAttachment = Boolean(tr.querySelector(".yf img, [alt*='Attachment'], .brd"));
      return { index, accountEmail, unread, sender, senderEmail, subject, snippet, time, hasAttachment };
    });
    return JSON.stringify({ ok: true, accountEmail, url: href, emails });
  `;
  const b64 = Buffer.from(`(() => { ${jsBody} })()`, "utf8").toString("base64");
  const script = [
    'tell application "Google Chrome"',
    "  set outList to {}",
    "  repeat with w in windows",
    "    repeat with ti from 1 to (count of tabs of w)",
    "      set t to tab ti of w",
    '      if (URL of t as text) contains "mail.google.com" then',
    `        set res to execute t javascript "eval(atob('${b64}'))"`,
    "        set end of outList to res",
    "      end if",
    "    end repeat",
    "  end repeat",
    '  set AppleScript\'s text item delimiters to "\\n===TAB===\\n"',
    "  return outList as text",
    "end tell",
  ];
  try {
    const raw = await runOsascript(script);
    if (!raw) return [];
    return raw
      .split("\n===TAB===\n")
      .map((s) => { try { return JSON.parse(s); } catch { return null; } })
      .filter((x) => x && x.ok);
  } catch {
    return [];
  }
}

export async function gmailInboxAll({ query = "", unreadOnly = false, limit = 8, openMissingTabs = false } = {}) {
  const maxRows = Math.min(Math.max(Number(limit) || 8, 1), 30);
  const combined = [];
  const accounts = [];
  const seenAccts = new Set();

  const allowed = getAllowedGmailAccounts();

  // 1. Check any already-open Gmail tabs across ALL Chrome windows/profiles
  const openTabs = await readAllOpenGmailTabs({ maxRows, q: query });
  for (const tab of openTabs) {
    const email = String(tab.accountEmail || "").toLowerCase();
    if ((allowed && !allowed.has(email)) || seenAccts.has(email)) continue;
    seenAccts.add(email);
    accounts.push(email);
    combined.push(...(tab.emails || []));
  }

  // 2. Only check u/0..u/4 if explicitly requested with openMissingTabs=true (prevents background tab spam)
  if (openMissingTabs) {
    for (const idx of [0, 1, 2, 3, 4]) {
      if (allowed && seenAccts.size >= allowed.size) break;
      const res = await gmailInbox({ query, unreadOnly, limit: maxRows, accountIndex: idx, openIfMissing: true });
      const email = String(res?.accountEmail || "").toLowerCase();
      if (res?.ok && (!allowed || allowed.has(email)) && !seenAccts.has(email)) {
        seenAccts.add(email);
        accounts.push(email);
        combined.push(...(res.emails || []));
      }
    }
  }
  return {
    ok: combined.length > 0 || accounts.length > 0,
    accounts,
    count: combined.length,
    emails: combined,
  };
}

export async function gmailRead({
  index = 0,
  query = "",
  downloadAttachments = false,
  accountIndex = 0,
} = {}) {
  const acct = Math.max(0, Math.min(5, Number(accountIndex) || 0));
  const idx = Math.max(0, Number(index) || 0);
  const safeQuery = JSON.stringify(String(query || "").toLowerCase());
  const jsBody = `
    const href = location.href || "";
    if (href.includes("accounts.google.com")) {
      return JSON.stringify({ ok: false, needsLogin: true, reason: "Gmail is not signed in yet in Chrome." });
    }
    const q = ${safeQuery};
    const rows = Array.from(document.querySelectorAll("tr.zA"));
    let targetRow = rows[${idx}] || null;
    if (q && rows.length) {
      const matched = rows.find((r) => (r.innerText || "").toLowerCase().includes(q));
      if (matched) targetRow = matched;
    }
    if (targetRow && !document.querySelector(".hP")) {
      targetRow.click();
    }
    const subject = (document.querySelector(".hP")?.textContent || "").trim();
    const sender = (document.querySelector(".gD")?.getAttribute("email") || document.querySelector(".gD")?.textContent || "").trim();
    const bodies = Array.from(document.querySelectorAll(".a3s.aiL, .a3s")).map((el) => (el.innerText || "").trim()).filter(Boolean);
    const attachments = Array.from(document.querySelectorAll(".aZo, [data-tooltip*='Download'], a[download]")).map((el, i) => ({
      index: i,
      name: (el.getAttribute("aria-label") || el.textContent || "attachment").trim().slice(0, 120),
    }));
    let downloadTriggered = false;
    if (${Boolean(downloadAttachments)} && attachments.length > 0) {
      const dlBtn = document.querySelector(".aZo [data-tooltip*='Download'], .aZo a, [data-tooltip*='Download']");
      if (dlBtn) { dlBtn.click(); downloadTriggered = true; }
    }
    return JSON.stringify({
      ok: true,
      mode: "gmail-chrome",
      subject,
      sender,
      body: bodies.join("\\n---\\n").slice(0, 6000),
      attachments,
      downloadTriggered,
      clickedRow: Boolean(targetRow),
    });
  `;

  return runChromeTabJs({
    matchUrlSubstr: "mail.google.com",
    fallbackOpenUrl: "https://mail.google.com/mail/u/0/#inbox",
    jsBody,
    waitSec: 2.5,
  });
}

async function querySqliteJson(dbPath, sql) {
  const { stdout } = await execFileAsync("/usr/bin/sqlite3", ["-readonly", "-json", dbPath, sql], {
    timeout: 8_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const text = String(stdout || "").trim();
  return text ? JSON.parse(text) : [];
}

export async function whatsappChats({ unreadOnly = false, limit = 15, sqlitePath } = {}) {
  const dbPath = getWhatsAppDbPath(sqlitePath);
  const maxRows = Math.min(Math.max(Number(limit) || 15, 1), 40);

  if (fs.existsSync(dbPath)) {
    const sql = `
      SELECT
        s.Z_PK AS chatId,
        COALESCE(s.ZPARTNERNAME, s.ZCONTACTJID) AS name,
        s.ZCONTACTJID AS jid,
        COALESCE(s.ZUNREADCOUNT, 0) AS unreadCount,
        datetime(s.ZLASTMESSAGEDATE + 978307200, 'unixepoch', 'localtime') AS lastMessageAt,
        (
          SELECT m.ZTEXT
          FROM ZWAMESSAGE m
          WHERE m.ZCHATSESSION = s.Z_PK
          ORDER BY m.ZMESSAGEDATE DESC
          LIMIT 1
        ) AS lastMessage
      FROM ZWACHATSESSION s
      WHERE s.ZLASTMESSAGEDATE IS NOT NULL
      ORDER BY s.ZLASTMESSAGEDATE DESC
      LIMIT 60;
    `;
    const rows = await querySqliteJson(dbPath, sql);
    const filtered = (unreadOnly ? rows.filter((r) => Number(r.unreadCount) > 0) : rows).slice(0, maxRows);
    return {
      ok: true,
      mode: "whatsapp-desktop-sqlite",
      count: filtered.length,
      chats: filtered.map((r) => ({
        chatId: r.chatId,
        name: r.name || "Unknown",
        jid: r.jid || "",
        unreadCount: Number(r.unreadCount || 0),
        lastMessageAt: r.lastMessageAt || "",
        lastMessage: String(r.lastMessage || "").slice(0, 220),
      })),
    };
  }

  // Fallback to web.whatsapp.com in signed-in Chrome
  const jsBody = `
    if (document.querySelector("canvas[aria-label*='Scan'], [data-ref]")) {
      return JSON.stringify({ ok: false, needsLogin: true, reason: "WhatsApp Web is not linked in Chrome yet." });
    }
    const items = Array.from(document.querySelectorAll("[role='listitem'], [data-testid='cell-frame-container']")).slice(0, ${maxRows});
    const chats = items.map((el) => ({
      name: (el.querySelector("span[title]")?.getAttribute("title") || el.innerText.split("\\n")[0] || "").trim(),
      lastMessage: (el.innerText || "").replace(/\\n+/g, " | ").slice(0, 200),
    }));
    return JSON.stringify({ ok: true, mode: "whatsapp-web-chrome", count: chats.length, chats });
  `;
  return runChromeTabJs({
    matchUrlSubstr: "web.whatsapp.com",
    fallbackOpenUrl: "https://web.whatsapp.com",
    jsBody,
    waitSec: 3.0,
  });
}

export async function whatsappRead({ chatName = "", limit = 20, sqlitePath, messageRoot } = {}) {
  const dbPath = getWhatsAppDbPath(sqlitePath);
  const msgRoot = getWhatsAppMessageRoot(messageRoot);
  const maxMsgs = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const queryLower = String(chatName || "").trim().toLowerCase();

  if (fs.existsSync(dbPath)) {
    const sessions = await querySqliteJson(
      dbPath,
      `SELECT Z_PK AS chatId, COALESCE(ZPARTNERNAME, ZCONTACTJID) AS name, ZCONTACTJID AS jid, COALESCE(ZUNREADCOUNT, 0) AS unreadCount
       FROM ZWACHATSESSION
       WHERE ZLASTMESSAGEDATE IS NOT NULL
       ORDER BY ZLASTMESSAGEDATE DESC
       LIMIT 120;`
    );
    const match = queryLower
      ? sessions.find(
          (s) =>
            String(s.name || "").toLowerCase().includes(queryLower) ||
            String(s.jid || "").toLowerCase().includes(queryLower)
        )
      : sessions[0];

    if (!match) {
      return { ok: false, mode: "whatsapp-desktop-sqlite", reason: `No WhatsApp chat matching "${chatName}".` };
    }

    const chatIdInt = Number(match.chatId);
    const msgs = await querySqliteJson(
      dbPath,
      `SELECT
        m.Z_PK AS id,
        m.ZISFROMME AS fromMe,
        m.ZTEXT AS text,
        datetime(m.ZMESSAGEDATE + 978307200, 'unixepoch', 'localtime') AS sentAt,
        mi.ZTITLE AS mediaTitle,
        mi.ZMEDIALOCALPATH AS mediaLocalPath
      FROM ZWAMESSAGE m
      LEFT JOIN ZWAMEDIAITEM mi ON mi.Z_PK = m.ZMEDIAITEM
      WHERE m.ZCHATSESSION = ${chatIdInt}
      ORDER BY m.ZMESSAGEDATE DESC
      LIMIT ${maxMsgs};`
    );

    const ordered = msgs.reverse().map((m) => {
      let attachmentPath = null;
      if (m.mediaLocalPath) {
        const candidate = path.resolve(msgRoot, String(m.mediaLocalPath));
        if (candidate.startsWith(path.resolve(msgRoot)) && fs.existsSync(candidate)) {
          attachmentPath = candidate;
        }
      }
      return {
        fromMe: Boolean(m.fromMe),
        sentAt: m.sentAt || "",
        text: m.text || "",
        attachmentTitle: m.mediaTitle || null,
        attachmentPath,
      };
    });

    return {
      ok: true,
      mode: "whatsapp-desktop-sqlite",
      chatName: match.name,
      jid: match.jid,
      unreadCount: Number(match.unreadCount || 0),
      messages: ordered,
    };
  }

  return { ok: false, reason: "WhatsApp local database not found; use whatsapp_chats via web.whatsapp.com." };
}

function walkAttachments(dir, depth, maxDepth, results, queryLower) {
  if (depth > maxDepth || !fs.existsSync(dir)) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (BLOCKED_SEGMENTS.test(full)) continue;
    if (entry.isDirectory()) {
      walkAttachments(full, depth + 1, maxDepth, results, queryLower);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!ATTACHMENT_EXTS.has(ext)) continue;
      if (queryLower && !entry.name.toLowerCase().includes(queryLower)) continue;
      try {
        const st = fs.statSync(full);
        results.push({
          name: entry.name,
          path: full,
          ext,
          sizeBytes: st.size,
          modifiedAt: new Date(st.mtimeMs).toISOString(),
          mtimeMs: st.mtimeMs,
        });
      } catch {}
    }
  }
}

export function scanAttachments({ query = "", limit = 15, extraRoots = [] } = {}) {
  const home = os.homedir();
  const roots = process.env.JARVIS_TEST_ASSIGNMENT_ROOT
    ? [path.resolve(process.env.JARVIS_TEST_ASSIGNMENT_ROOT)]
    : [
        path.join(home, "Downloads"),
        path.join(home, "Documents"),
        path.join(getWhatsAppMessageRoot(), "Media"),
        ...extraRoots,
      ];

  const queryLower = String(query || "").trim().toLowerCase();
  const results = [];
  for (const root of roots) {
    walkAttachments(root, 0, 3, results, queryLower);
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const sliced = results.slice(0, Math.min(Math.max(Number(limit) || 15, 1), 30)).map(({ mtimeMs, ...rest }) => rest);
  return { ok: true, count: sliced.length, attachments: sliced };
}

export async function sendApprovedCommsMessage({ channel, to, subject = "", body = "" }) {
  const ch = String(channel || "").toLowerCase();
  const target = String(to || "").trim();
  const msgBody = String(body || "").trim();
  if (!target || !msgBody) {
    return { ok: false, reason: "Recipient (to) and message body are required." };
  }

  if (ch === "gmail" || ch === "email") {
    const composeUrl = `https://mail.google.com/mail/u/0/?view=cm&fs=1&to=${encodeURIComponent(
      target
    )}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(msgBody)}`;
    const jsBody = `
      const sendBtn = document.querySelector("[data-tooltip*='Send'], [aria-label*='Send']");
      if (!sendBtn) return JSON.stringify({ ok: false, reason: "Compose Send button not ready yet in Gmail." });
      sendBtn.click();
      return JSON.stringify({ ok: true, sentVia: "gmail-chrome", to: ${JSON.stringify(target)} });
    `;
    return runChromeTabJs({
      matchUrlSubstr: "view=cm",
      fallbackOpenUrl: composeUrl,
      jsBody,
      waitSec: 3.5,
    });
  }

  if (ch === "whatsapp") {
    const digits = target.replace(/[^\d]/g, "");
    if (!digits) {
      return { ok: false, reason: "Approved WhatsApp send requires a phone number with country code." };
    }
    const waUrl = `https://web.whatsapp.com/send?phone=${digits}&text=${encodeURIComponent(msgBody)}`;
    const jsBody = `
      const sendBtn = document.querySelector("[data-testid='compose-btn-send'], button[aria-label='Send'], span[data-icon='send']");
      if (!sendBtn) return JSON.stringify({ ok: false, reason: "WhatsApp Web send button not ready yet." });
      sendBtn.click();
      return JSON.stringify({ ok: true, sentVia: "whatsapp-web-chrome", to: ${JSON.stringify(digits)} });
    `;
    return runChromeTabJs({
      matchUrlSubstr: `phone=${digits}`,
      fallbackOpenUrl: waUrl,
      jsBody,
      waitSec: 4.5,
    });
  }

  return { ok: false, reason: `Unsupported comms channel: ${channel}` };
}
