/**
 * Autonomous Chrome browser agent for Project JARVIS using playwright-core.
 * Reuses /Applications/Google Chrome.app (zero duplicate Chromium download):
 *   1. Attaches over CDP (http://127.0.0.1:9222) if Chrome remote debugging is active.
 *   2. Otherwise launches a persistent Chrome profile (~/.jarvis/chrome-agent-profile)
 *      so logins (Gemini, ChatGPT, Google Docs, YouTube) persist across sessions.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { captureScreenJpeg, runAppleScript } from "./mac_bridge.mjs";

const execFileAsync = promisify(execFile);

const CHROME_BIN =
  process.env.JARVIS_CHROME_BIN ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

let browserHandle = null;
let contextHandle = null;
let pageHandle = null;
let isCdpMode = false;
let idleTimer = null;

function getProfileDir() {
  if (process.env.JARVIS_BROWSER_PROFILE_DIR) {
    return process.env.JARVIS_BROWSER_PROFILE_DIR;
  }
  const base = process.env.JARVIS_DATA_DIR
    ? path.dirname(process.env.JARVIS_DATA_DIR)
    : path.join(os.homedir(), ".jarvis");
  return path.join(base, "chrome-agent-profile");
}

function getScreenshotPath() {
  const dataDir =
    process.env.JARVIS_DATA_DIR || path.join(os.homedir(), ".jarvis", "hub-data");
  fs.mkdirSync(dataDir, { recursive: true });
  return path.join(dataDir, "last-browser.jpg");
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    closeBrowserSession().catch(() => {});
  }, 5 * 60 * 1000);
}

async function ensurePage() {
  resetIdleTimer();
  if (pageHandle && !pageHandle.isClosed()) {
    return pageHandle;
  }

  // 1. Try attaching to user's already-open Chrome via CDP (port 9222)
  const cdpUrl = process.env.JARVIS_CDP_URL || "http://127.0.0.1:9222";
  try {
    const probe = await fetch(`${cdpUrl}/json/version`, {
      signal: AbortSignal.timeout(700),
    });
    if (probe.ok) {
      browserHandle = await chromium.connectOverCDP(cdpUrl);
      isCdpMode = true;
      contextHandle = browserHandle.contexts()[0] || (await browserHandle.newContext());
      const pages = contextHandle.pages();
      pageHandle = pages[pages.length - 1] || (await contextHandle.newPage());
      return pageHandle;
    }
  } catch {
    // CDP not open; launch persistent agent Chrome
  }

  if (!fs.existsSync(CHROME_BIN)) {
    throw new Error(`Google Chrome not found at ${CHROME_BIN}`);
  }

  const profileDir = getProfileDir();
  fs.mkdirSync(profileDir, { recursive: true });
  isCdpMode = false;
  contextHandle = await chromium.launchPersistentContext(profileDir, {
    executablePath: CHROME_BIN,
    headless: process.env.JARVIS_BROWSER_HEADLESS === "1",
    viewport: { width: 1280, height: 800 },
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const pages = contextHandle.pages();
  pageHandle = pages[0] || (await contextHandle.newPage());
  return pageHandle;
}

async function extractPageSummary(page) {
  const title = await page.title().catch(() => "");
  const url = page.url();
  const snap = await page
    .evaluate(() => {
      const text = (document.body?.innerText || "")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, 3500);
      const items = [];
      const nodes = document.querySelectorAll(
        'a, button, input, textarea, [role="button"], [contenteditable="true"]'
      );
      for (const el of nodes) {
        if (items.length >= 22) break;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const tag = el.tagName.toLowerCase();
        const label = (
          el.innerText ||
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.getAttribute("name") ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 70);
        if (!label && tag !== "input" && tag !== "textarea") continue;
        items.push({
          tag,
          id: el.id || undefined,
          type: el.getAttribute("type") || undefined,
          label,
        });
      }
      return { text, items };
    })
    .catch(() => ({ text: "", items: [] }));

  return {
    title,
    url,
    textPreview: snap.text,
    interactive: snap.items,
  };
}

export async function closeBrowserSession() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  try {
    if (isCdpMode && browserHandle) {
      await browserHandle.close();
    } else if (contextHandle) {
      await contextHandle.close();
    }
  } catch {
    // Ignore close errors
  } finally {
    browserHandle = null;
    contextHandle = null;
    pageHandle = null;
    isCdpMode = false;
  }
  return { ok: true, closed: true };
}

async function canUseSignedInChrome() {
  if (process.env.JARVIS_BROWSER_HEADLESS === "1") return false;
  try {
    await runAppleScript(
      'tell application "Google Chrome" to execute active tab of front window javascript "1"'
    );
    return true;
  } catch {
    return false;
  }
}

async function execChromeJs(jsCode) {
  const b64 = Buffer.from(jsCode, "utf8").toString("base64");
  const script = `tell application "Google Chrome" to execute active tab of front window javascript "eval(atob('${b64}'))"`;
  const { stdout } = await execFileAsync("/usr/bin/osascript", ["-e", script], {
    timeout: 12000,
  });
  return stdout.trim();
}

async function runSignedInChromeAction(action, args = {}) {
  if (action === "open" || action === "navigate") {
    const url = String(args.url || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: "URL must start with http:// or https://" };
    }
    const safeUrl = url.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    await runAppleScript(`
tell application "Google Chrome"
  activate
  if (count of windows) = 0 then make new window
  set URL of active tab of front window to "${safeUrl}"
end tell`);
    await new Promise((r) => setTimeout(r, 1400));
  } else if (action === "click") {
    const sel = JSON.stringify(args.selector || "");
    const txt = JSON.stringify(args.text || "");
    const res = await execChromeJs(`(() => {
      const s = ${sel};
      const t = ${txt}.toLowerCase();
      let el = s ? document.querySelector(s) : null;
      if (!el && t) {
        const all = document.querySelectorAll('a, button, [role="button"], input[type="submit"]');
        for (const n of all) {
          if ((n.innerText || n.getAttribute('aria-label') || '').toLowerCase().includes(t)) {
            el = n; break;
          }
        }
      }
      if (!el) return JSON.stringify({ ok: false, error: 'Element not found' });
      el.scrollIntoView({ block: 'center' });
      el.click();
      return JSON.stringify({ ok: true });
    })()`);
    const parsed = JSON.parse(res || "{}");
    if (!parsed.ok) return parsed;
    await new Promise((r) => setTimeout(r, 700));
  } else if (action === "type") {
    const sel = JSON.stringify(args.selector || "");
    const ph = JSON.stringify(args.placeholder || "");
    const val = JSON.stringify(String(args.value ?? args.text ?? ""));
    const submit = Boolean(args.submit);
    const res = await execChromeJs(`(() => {
      const s = ${sel};
      const p = ${ph}.toLowerCase();
      let el = s ? document.querySelector(s) : null;
      if (!el && p) {
        for (const n of document.querySelectorAll('input, textarea, [contenteditable="true"]')) {
          if ((n.getAttribute('placeholder') || n.getAttribute('aria-label') || '').toLowerCase().includes(p)) {
            el = n; break;
          }
        }
      }
      if (!el) el = document.querySelector('[contenteditable="true"], textarea, input[type="text"], input[type="search"]');
      if (!el) return JSON.stringify({ ok: false, error: 'Input element not found' });
      el.focus();
      if (el.isContentEditable) {
        el.innerText = ${val};
        el.dispatchEvent(new InputEvent('input', { bubbles: true }));
      } else {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, ${val});
        else el.value = ${val};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (${submit}) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        const sendBtn = document.querySelector('button[type="submit"], button[aria-label*="Send" i], button[data-testid*="send" i]');
        if (sendBtn && !sendBtn.disabled) sendBtn.click();
      }
      return JSON.stringify({ ok: true });
    })()`);
    const parsed = JSON.parse(res || "{}");
    if (!parsed.ok) return parsed;
    await new Promise((r) => setTimeout(r, submit ? 1200 : 400));
  } else if (action === "scroll") {
    const dy = Number(args.deltaY ?? 600);
    await execChromeJs(`window.scrollBy(0, ${dy}); "ok"`);
    await new Promise((r) => setTimeout(r, 350));
  } else if (action === "wait") {
    const ms = Math.max(300, Math.min(8000, Number(args.ms || 1500)));
    await new Promise((r) => setTimeout(r, ms));
  } else if (action === "screenshot") {
    const jpg = await captureScreenJpeg(1024);
    const outPath = getScreenshotPath();
    fs.writeFileSync(outPath, jpg);
    const summary = JSON.parse(
      (await execChromeJs(`(() => JSON.stringify({ title: document.title, url: location.href, textPreview: (document.body?.innerText || '').trim().slice(0, 3500) }))()`)) || "{}"
    );
    return { ok: true, mode: "signed-in-chrome", action, screenshotPath: outPath, base64: jpg.toString("base64"), ...summary };
  }

  const snapRaw = await execChromeJs(`(() => {
    const items = [];
    for (const el of document.querySelectorAll('a, button, input, textarea, [role="button"], [contenteditable="true"]')) {
      if (items.length >= 22) break;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 70);
      if (!label && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') continue;
      items.push({ tag: el.tagName.toLowerCase(), id: el.id || undefined, label });
    }
    return JSON.stringify({
      title: document.title,
      url: location.href,
      textPreview: (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 3500),
      interactive: items
    });
  })()`);
  return { ok: true, mode: "signed-in-chrome", action, ...JSON.parse(snapRaw || "{}") };
}

export async function runBrowserAction(args = {}) {
  const action = String(args.action || "extract").toLowerCase();
  if (action === "close") {
    return closeBrowserSession();
  }

  if (await canUseSignedInChrome()) {
    return runSignedInChromeAction(action, args);
  }

  const page = await ensurePage();

  if (action === "open" || action === "navigate") {
    const url = String(args.url || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: "URL must start with http:// or https://" };
    }
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForTimeout(500);
    return { ok: true, action, ...(await extractPageSummary(page)) };
  }

  if (action === "extract") {
    return { ok: true, action, ...(await extractPageSummary(page)) };
  }

  if (action === "click") {
    if (args.selector) {
      await page.locator(String(args.selector)).first().click({ timeout: 8000 });
    } else if (args.text) {
      const target = String(args.text);
      const loc = page.getByText(target, { exact: false }).first();
      await loc.click({ timeout: 8000 });
    } else {
      return { ok: false, error: "click requires selector or text" };
    }
    await page.waitForTimeout(500);
    return { ok: true, action, ...(await extractPageSummary(page)) };
  }

  if (action === "type") {
    const value = String(args.value ?? args.text ?? "");
    let locator;
    if (args.selector) {
      locator = page.locator(String(args.selector)).first();
    } else if (args.placeholder) {
      locator = page.getByPlaceholder(String(args.placeholder), { exact: false }).first();
    } else {
      locator = page
        .locator('textarea, input[type="text"], input[type="search"], [contenteditable="true"]')
        .first();
    }
    await locator.click({ timeout: 8000 });
    const isEditable = await locator
      .evaluate((el) => el.isContentEditable)
      .catch(() => false);
    if (isEditable) {
      await locator.fill("").catch(() => {});
      await page.keyboard.type(value, { delay: 12 });
    } else {
      await locator.fill(value, { timeout: 8000 });
    }
    if (args.submit) {
      await page.keyboard.press("Enter");
      await page.waitForTimeout(800);
    }
    return { ok: true, action, typed: value.slice(0, 80), ...(await extractPageSummary(page)) };
  }

  if (action === "press") {
    const key = String(args.key || "Enter");
    await page.keyboard.press(key);
    await page.waitForTimeout(500);
    return { ok: true, action, key, ...(await extractPageSummary(page)) };
  }

  if (action === "scroll") {
    const dy = Number(args.deltaY ?? 600);
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(350);
    return { ok: true, action, deltaY: dy, ...(await extractPageSummary(page)) };
  }

  if (action === "wait") {
    const ms = Math.max(300, Math.min(8000, Number(args.ms || 1500)));
    await page.waitForTimeout(ms);
    return { ok: true, action, waitedMs: ms, ...(await extractPageSummary(page)) };
  }

  if (action === "screenshot") {
    const outPath = getScreenshotPath();
    const buf = await page.screenshot({
      path: outPath,
      type: "jpeg",
      quality: 72,
      fullPage: false,
    });
    return {
      ok: true,
      action,
      screenshotPath: outPath,
      base64: buf.toString("base64"),
      ...(await extractPageSummary(page)),
    };
  }

  return { ok: false, error: `Unsupported browser action: ${action}` };
}
