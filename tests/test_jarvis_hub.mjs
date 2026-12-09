/**
 * End-to-end automated integration test for jarvis-hub + Obsidian Second Brain.
 * Uses an isolated temp directory and ephemeral port so real user state is untouched.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-"));
const dataDir = path.join(tempRoot, "hub-data");
const vaultDir = path.join(tempRoot, "vault");
const aiKeysPath = path.join(tempRoot, "ai-keys.json");
const omniKeyPath = path.join(tempRoot, "omniroute-key");
const assignmentDir = path.join(tempRoot, "assignments");
const browserProfileDir = path.join(tempRoot, "chrome-profile");
fs.mkdirSync(assignmentDir, { recursive: true });
fs.writeFileSync(path.join(assignmentDir, "topic.txt"), "Topic: Explain Quantum Computing", "utf8");
const port = 18899;
const mockAiPort = 18901;
const mockPortalPort = 18902;
const token = "test-secret-token";
const baseUrl = `http://127.0.0.1:${port}`;

const mockPortalServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html><title>Assignment Portal</title><body>
    <input id="q" placeholder="Ask topic" />
    <button id="go" onclick="document.getElementById('answer').textContent='Answer: ' + document.getElementById('q').value">Submit</button>
    <div id="answer">Waiting</div>
  </body></html>`);
});
await new Promise((r) => mockPortalServer.listen(mockPortalPort, "127.0.0.1", r));

let mockAiStep = 0;
let assignStep = 0;
const mockAiCalls = [];
const mockAiServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const promptText =
    typeof body.messages?.[0]?.content === "string"
      ? body.messages[0].content
      : body.messages?.[0]?.content?.find((p) => p.type === "text")?.text || "";
  mockAiCalls.push(promptText);
  const userReq = promptText.split("Uday's current request: ").pop() || "";

  let replyObj;
  if (userReq.includes("multi-step test")) {
    mockAiStep += 1;
    if (mockAiStep === 1) {
      replyObj = {
        done: false,
        needs_approval: false,
        tool: { name: "shell_read", args: { bin: "uptime", args: [] } },
        reply: "Checking Mac uptime.",
      };
    } else {
      replyObj = {
        done: true,
        needs_approval: false,
        tool: { name: "none", args: {} },
        reply: "Verified Mac uptime via shell_read.",
      };
    }
  } else if (userReq.includes("do assignment browser flow")) {
    assignStep += 1;
    if (assignStep === 1) {
      replyObj = {
        done: false,
        tool: { name: "find_files", args: { query: "topic" } },
        reply: "Finding assignment file.",
      };
    } else if (assignStep === 2) {
      replyObj = {
        done: false,
        tool: { name: "browser", args: { action: "open", url: `http://127.0.0.1:${mockPortalPort}/` } },
        reply: "Opening portal.",
      };
    } else if (assignStep === 3) {
      replyObj = {
        done: false,
        tool: { name: "browser", args: { action: "type", selector: "#q", value: "Quantum Computing" } },
        reply: "Typed topic.",
      };
    } else if (assignStep === 4) {
      replyObj = {
        done: false,
        tool: { name: "browser", args: { action: "click", selector: "#go" } },
        reply: "Submitted.",
      };
    } else if (assignStep === 5) {
      replyObj = {
        done: false,
        tool: { name: "browser", args: { action: "screenshot" } },
        reply: "Verified screenshot.",
      };
    } else if (assignStep === 6) {
      replyObj = {
        done: false,
        tool: { name: "write_deliverable", args: { fileName: "quantum_assignment.docx", content: "Quantum Computing Assignment\nVerified via Playwright Chrome." } },
        reply: "Writing DOCX.",
      };
    } else {
      replyObj = {
        done: true,
        tool: { name: "browser", args: { action: "close" } },
        reply: "Completed assignment via Chrome and saved quantum_assignment.docx.",
      };
    }
  } else if (userReq.includes("lock screen test")) {
    replyObj = {
      done: true,
      tool: { name: "mac_power", args: { action: "lock_screen" } },
      reply: "Locked Mac display.",
    };
  } else if (userReq.includes("shutdown power test")) {
    replyObj = {
      done: false,
      tool: { name: "mac_power", args: { action: "shutdown" } },
      reply: "Confirm shutdown.",
    };
  } else if (userReq.includes("malformed json test")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        model: "mock-ai-brain",
        choices: [
          {
            message: {
              content: '```json\n{\n  "done": true,\n  "reply": "Clean reply only."\n```\nExtra note.',
            },
          },
        ],
      })
    );
    return;
  } else {
    replyObj = {
      done: true,
      needs_approval: false,
      tool: { name: "none", args: {} },
      reply: `AI Brain handled: ${promptText.split("Uday's current request: ").pop()}`,
    };
  }

  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      model: "mock-ai-brain",
      choices: [{ message: { content: JSON.stringify(replyObj) } }],
    })
  );
});
await new Promise((r) => mockAiServer.listen(mockAiPort, "127.0.0.1", r));

const child = spawn("node", ["jarvis-hub/server.mjs"], {
  env: {
    ...process.env,
    JARVIS_HUB_HOST: "127.0.0.1",
    JARVIS_HUB_PORT: String(port),
    JARVIS_HUB_TOKEN: token,
    JARVIS_DATA_DIR: dataDir,
    JARVIS_VAULT_DIR: vaultDir,
    JARVIS_AI_KEYS_PATH: aiKeysPath,
    JARVIS_OMNIROUTE_KEY_PATH: omniKeyPath,
    JARVIS_TEST_ASSIGNMENT_ROOT: assignmentDir,
    JARVIS_BROWSER_PROFILE_DIR: browserProfileDir,
    JARVIS_BROWSER_HEADLESS: "1",
    JARVIS_POWER_DRY_RUN: "1",
    JARVIS_DISABLE_TELEGRAM_POLLER: "1",
    JARVIS_DISABLE_AUTOPILOT: "1",
    OMNIROUTE_URL: `http://127.0.0.1:${mockAiPort}/v1/chat/completions`,
    GEMINI_API_KEY: "",
    GROQ_API_KEY: "",
    OPENROUTER_API_KEY: "",
    OMNIROUTE_API_KEY: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

async function waitForHealth() {
  for (let i = 0; i < 25; i++) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return res.json();
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error("jarvis-hub did not become healthy in time");
}

try {
  const health = await waitForHealth();
  assert.equal(health.ok, true);

  // 1. Auth check: unauthenticated API must fail 401
  const unauth = await fetch(`${baseUrl}/api/state`);
  assert.equal(unauth.status, 401);

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };

  // 2. Class mode silences shouldSpeak
  const modeRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Switch to class mode" }),
  }).then((r) => r.json());
  assert.equal(modeRes.mode, "class");
  assert.equal(modeRes.shouldSpeak, false);

  // 3. Obsidian Second Brain memory save & search
  const saveRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Remember project deadline is Monday 9am" }),
  }).then((r) => r.json());
  assert.ok(saveRes.message.text.includes("Saved to Obsidian Second Brain"));

  const searchRes = await fetch(
    `${baseUrl}/api/vault/search?q=${encodeURIComponent("Monday deadline")}`,
    { headers }
  ).then((r) => r.json());
  assert.ok(searchRes.results.length >= 1, "Expected saved Obsidian note in search");

  // 4. Approval gate blocks unapproved WhatsApp send, then approves cleanly
  const writeRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Send whatsapp message to Raj saying hello" }),
  }).then((r) => r.json());
  assert.equal(writeRes.approval.status, "pending");

  const approveRes = await fetch(
    `${baseUrl}/api/approvals/${writeRes.approval.id}/decision`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ decision: "approved" }),
    }
  ).then((r) => r.json());
  assert.equal(approveRes.ok, true);
  assert.equal(approveRes.item.status, "approved");

  // 5. Away / Class recap works
  const recapRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "What happened while I was in class?" }),
  }).then((r) => r.json());
  assert.ok(recapRes.message.text.includes("Current mode: CLASS"));

  // 6. Bulk Second Brain importers (WhatsApp txt + YouTube links)
  const waPath = path.join(tempRoot, "wa_sample.txt");
  fs.writeFileSync(waPath, "06/12/26, 10:00 - Raj: Send the AI deck tomorrow\n", "utf8");
  const waRes = await fetch(`${baseUrl}/api/vault/import-whatsapp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ filePath: waPath, chatName: "Raj" }),
  }).then((r) => r.json());
  assert.equal(waRes.ok, true);
  assert.equal(waRes.lineCount, 1);

  const ytRes = await fetch(`${baseUrl}/api/vault/import-youtube`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      entries: [{ title: "Local AI Agent Architecture", url: "https://youtu.be/test123" }],
    }),
  }).then((r) => r.json());
  assert.equal(ytRes.ok, true);
  assert.equal(ytRes.savedCount, 1);

  // 7. Laptop profiler learns hardware, apps & CLIs
  const learnRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Learn my laptop" }),
  }).then((r) => r.json());
  assert.equal(learnRes.message.model, "laptop-profiler");
  assert.ok(learnRes.message.text.includes("GB RAM"));

  const profileRes = await fetch(`${baseUrl}/api/laptop/profile`, { headers }).then((r) =>
    r.json()
  );
  assert.ok(Array.isArray(profileRes.installedApps) && profileRes.installedApps.length > 0);
  assert.ok(Array.isArray(profileRes.installedClis) && profileRes.installedClis.includes("node"));

  // 8. DC2: Secure 0600 multi-provider AI key store & masked status response (no secret leaks)
  const secretTestVal = "test-omni-secret-value-xyz";
  const saveKeysRes = await fetch(`${baseUrl}/api/config/ai-keys`, {
    method: "POST",
    headers,
    body: JSON.stringify({ omniroute: secretTestVal }),
  }).then((r) => r.json());
  assert.equal(saveKeysRes.ok, true);
  assert.equal(saveKeysRes.hasOmniRoute, true);
  assert.equal(saveKeysRes.hasGemini, false);
  assert.ok(!JSON.stringify(saveKeysRes).includes(secretTestVal), "API must not leak secret keys");
  const modeBits = fs.statSync(aiKeysPath).mode & 0o777;
  assert.equal(modeBits, 0o600);

  // 9. DC1: AI-First routing sends "Open YouTube." & "Search for Song Despacito." to AI Brain (no mac-bridge regex hijack)
  const ytPromptRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Open YouTube." }),
  }).then((r) => r.json());
  assert.notEqual(ytPromptRes.message.model, "mac-bridge");
  assert.equal(ytPromptRes.message.model, "mock-ai-brain");
  assert.ok(!ytPromptRes.message.text.includes('searching for "."'));

  const songRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Search for Song Despacito." }),
  }).then((r) => r.json());
  assert.notEqual(songRes.message.model, "mac-bridge");
  assert.equal(songRes.message.model, "mock-ai-brain");
  assert.ok(!songRes.message.text.includes("Searched Google"));

  // 10. DC3: Multi-step Observe -> Tool (shell_read) -> Verify loop
  const multiRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Run multi-step test on my Mac" }),
  }).then((r) => r.json());
  assert.equal(mockAiStep, 2);
  assert.equal(multiRes.executed.length, 1);
  assert.equal(multiRes.executed[0].tool, "shell_read");
  assert.equal(multiRes.executed[0].result.ok, true);
  assert.ok(multiRes.message.text.includes("Verified Mac uptime"));
  assert.ok(
    mockAiCalls.some((c) => c.includes("Actions already taken in this turn:")),
    "Second AI turn must observe stepHistory tool output"
  );

  // 11. DC4: PWA HTML serves v=25 and Standby ("Hey Jarvis") button
  const html = await fetch(`${baseUrl}/`).then((r) => r.text());
  assert.ok(html.includes("app.js?v=25"));
  assert.ok(html.includes('id="liveStandbyBtn"'));
  assert.ok(html.includes('id="geminiKeyInput"'));

  // 12. Regression: malformed fenced JSON without closing brace still extracts clean reply
  const badJsonRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Run malformed json test" }),
  }).then((r) => r.json());
  assert.equal(badJsonRes.message.text, "Clean reply only.");

  // 13. Server-side "Bye Jarvis" gate returns sleepNow=true and shouldSpeak=false
  const byeRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Bye Jarvis." }),
  }).then((r) => r.json());
  assert.equal(byeRes.sleepNow, true);
  assert.equal(byeRes.shouldSpeak, false);
  assert.equal(byeRes.message.model, "wake-gate");

  // 14. F9: Autonomous Playwright Chrome + Assignment DOCX workflow + path boundary security
  const assignRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "do assignment browser flow" }),
  }).then((r) => r.json());
  assert.equal(assignStep, 7);
  assert.equal(assignRes.executed.length, 7);
  assert.ok(assignRes.executed[3].result.textPreview.includes("Answer: Quantum Computing"));
  assert.ok(fs.existsSync(path.join(dataDir, "last-browser.jpg")));
  assert.ok(fs.existsSync(path.join(assignmentDir, "quantum_assignment.docx")));

  const { resolveSafePath } = await import("../jarvis-hub/assignment_tools.mjs");
  assert.throws(() => resolveSafePath("~/.jarvis/hub-token"), /Access denied/);

  // 15. Mac power control: lock_screen runs directly; shutdown queues & executes on approval
  const lockRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Run lock screen test" }),
  }).then((r) => r.json());
  assert.equal(lockRes.executed[0].tool, "mac_power");
  assert.equal(lockRes.executed[0].result.action, "lock_screen");

  const shutRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "Run shutdown power test" }),
  }).then((r) => r.json());
  assert.equal(shutRes.approval.actionType, "mac_power");
  assert.equal(shutRes.approval.status, "pending");

  const voiceApprove = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: `/approve` }),
  }).then((r) => r.json());
  assert.equal(voiceApprove.item.status, "approved");
  assert.equal(voiceApprove.execRes.action, "shutdown");

  // 16. F10: WhatsApp SQLite triage + attachment scan + File-to-AI deliverable pipeline
  const waRoot = path.join(tempRoot, "wa-mock");
  const waMsgRoot = path.join(waRoot, "Message");
  const waMediaDir = path.join(waMsgRoot, "Media");
  fs.mkdirSync(waMediaDir, { recursive: true });
  fs.writeFileSync(
    path.join(waMediaDir, "lab_notes.txt"),
    "Assignment Topic: Distributed Consensus (Raft vs Paxos)\nDeadline: Friday 5 PM\n",
    "utf8"
  );
  const waDb = path.join(waRoot, "ChatStorage.sqlite");
  const nowCoreDataSec = Math.floor(Date.now() / 1000) - 978307200;
  execFileSync("/usr/bin/sqlite3", [
    waDb,
    `CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZPARTNERNAME VARCHAR, ZCONTACTJID VARCHAR, ZUNREADCOUNT INTEGER, ZLASTMESSAGEDATE TIMESTAMP);
     CREATE TABLE ZWAMEDIAITEM (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZMEDIALOCALPATH VARCHAR);
     CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZTEXT VARCHAR, ZMESSAGEDATE TIMESTAMP, ZMEDIAITEM INTEGER);
     INSERT INTO ZWACHATSESSION VALUES (1, 'Prof Sharma', '919999999999@s.whatsapp.net', 2, ${nowCoreDataSec});
     INSERT INTO ZWAMEDIAITEM VALUES (10, 'lab_notes.txt', 'Media/lab_notes.txt');
     INSERT INTO ZWAMESSAGE VALUES (100, 1, 0, 'Please submit the summary before Friday.', ${nowCoreDataSec}, 10);`,
  ]);

  const { whatsappChats, whatsappRead, scanAttachments } = await import(
    "../jarvis-hub/comms_triage.mjs"
  );
  const chatsRes = await whatsappChats({ unreadOnly: true, sqlitePath: waDb });
  assert.equal(chatsRes.ok, true);
  assert.equal(chatsRes.chats[0].name, "Prof Sharma");
  assert.equal(chatsRes.chats[0].unreadCount, 2);

  const readWa = await whatsappRead({
    chatName: "Sharma",
    sqlitePath: waDb,
    messageRoot: waMsgRoot,
  });
  assert.equal(readWa.ok, true);
  assert.equal(readWa.messages.length, 1);
  assert.ok(readWa.messages[0].attachmentPath.endsWith("lab_notes.txt"));

  const attScan = scanAttachments({ extraRoots: [waMediaDir], query: "lab_notes" });
  assert.ok(attScan.attachments.some((a) => a.name === "lab_notes.txt"));

  // 17. F10: Phone UI quick triage pills present
  assert.ok(html.includes("Gmail Triage"));
  assert.ok(html.includes("WhatsApp Triage"));
  assert.ok(html.includes("Attachments"));

  // 18. F8: Bulk Second Brain importers via POST /api/vault/import + GET /api/vault/search
  const chatGptFile = path.join(tempRoot, "conversations.json");
  fs.writeFileSync(
    chatGptFile,
    JSON.stringify([
      {
        id: "conv-raft-1",
        title: "Raft Consensus Study",
        mapping: {
          n1: { message: { author: { role: "user" }, content: { parts: ["Explain Raft leader election"] } } },
          n2: { message: { author: { role: "assistant" }, content: { parts: ["Raft elects a leader using randomized election timeouts."] } } },
        },
      },
    ]),
    "utf8"
  );
  const gptImport = await fetch(`${baseUrl}/api/vault/import`, {
    method: "POST",
    headers,
    body: JSON.stringify({ source: "chatgpt_export", filePath: chatGptFile }),
  }).then((r) => r.json());
  assert.equal(gptImport.ok, true);
  assert.equal(gptImport.savedCount, 1);

  const gptSearchRes = await fetch(`${baseUrl}/api/vault/search?q=Randomized`, {
    headers,
  }).then((r) => r.json());
  assert.ok(gptSearchRes.results.some((r) => r.file.includes("chatgpt-raft-consensus-study")));

  // 19. Proactive Task & Deadline Radar: Personal vs Group + Lead-time 48h/24h/12h/6h reminders
  const {
    classifyWhatsAppChatType,
    clusterWhatsAppMessages,
    heuristicExtractTasks,
    evaluateLeadTimeReminders,
    scanForTasksAndDeadlines,
  } = await import("../jarvis-hub/proactive_tasks.mjs");

  const clusters = clusterWhatsAppMessages([
    { sentAt: "2026-12-08 10:00:00", text: "DVS class test at 12:30 for who missed" },
    { sentAt: "2026-12-08 10:05:00", text: "Bring ID card for DVS test" },
    { sentAt: "2026-12-08 14:30:00", text: "Video meeting from 3:50 to 6:00" },
  ]);
  assert.equal(clusters.length, 2, "Messages hours apart must stay separate clusters");
  assert.ok(clusters[0].lines.length === 2 && clusters[1].lines.length === 1);

  assert.equal(classifyWhatsAppChatType("919999999999@s.whatsapp.net"), "whatsapp_personal");
  assert.equal(classifyWhatsAppChatType("120363000000@g.us"), "whatsapp_group");

  const prevDataDir = process.env.JARVIS_DATA_DIR;
  process.env.JARVIS_DATA_DIR = dataDir;

  const extracted = heuristicExtractTasks([
    { chatType: "whatsapp_personal", senderOrGroup: "Rahul", text: "haha ok bro" },
    {
      chatType: "whatsapp_group",
      senderOrGroup: "Sem-7 CS",
      text: "Submit Distributed Systems lab report in 2 days",
    },
    {
      chatType: "whatsapp_group",
      senderOrGroup: "LPW Group",
      sentAt: new Date(Date.now() - 30 * 3600_000).toISOString(),
      text: "Submit LPW3 and 4 deadline today 11:59 PM",
    },
  ]);
  assert.equal(extracted.length, 2);
  assert.ok(extracted[0].task.includes("Distributed Systems"));
  assert.ok(extracted[0].dueAt);
  assert.ok(Date.parse(extracted[1].dueAt) < Date.now(), "Yesterday's 'today' deadline must be expired");

  // Scan the mock SQLite DB (which has 'Please submit the summary before Friday.')
  const radarScan = await scanForTasksAndDeadlines({
    includeGmail: false,
    sqlitePath: waDb,
    messageRoot: waMsgRoot,
  });
  assert.equal(radarScan.ok, true);
  assert.ok(radarScan.openTasks.length >= 1);

  // Verify lead-time milestones fire cleanly (48h -> 24h -> 12h -> 6h) without duplicates
  const taskId = radarScan.openTasks[0].id;
  const dueMs = Date.parse(radarScan.openTasks[0].dueAt || new Date(Date.now() + 72 * 3600_000).toISOString());
  const r48 = evaluateLeadTimeReminders(dueMs - 40 * 3600_000);
  const r24 = evaluateLeadTimeReminders(dueMs - 20 * 3600_000);
  const r12 = evaluateLeadTimeReminders(dueMs - 10 * 3600_000);
  const r6 = evaluateLeadTimeReminders(dueMs - 4 * 3600_000);
  const r6Repeat = evaluateLeadTimeReminders(dueMs - 3.5 * 3600_000);
  const r2 = evaluateLeadTimeReminders(dueMs - 1.5 * 3600_000);
  const r1 = evaluateLeadTimeReminders(dueMs - 0.5 * 3600_000);
  const rPastDue = evaluateLeadTimeReminders(dueMs + 6 * 3600_000);
  assert.equal(r48[0]?.stage, "48h");
  assert.equal(r24[0]?.stage, "24h");
  assert.equal(r12[0]?.stage, "12h");
  assert.equal(r6[0]?.stage, "dyn_0");
  assert.equal(r6Repeat.length, 0);
  assert.equal(r2[0]?.stage, "dyn_1");
  assert.equal(r1[0]?.stage, "dyn_2");
  assert.equal(rPastDue[0]?.stage, "past_due");
  assert.equal(rPastDue[0]?.label, "deadline has passed");

  const listIntel = await fetch(`${baseUrl}/api/tasks/intel?status=open`, { headers }).then((r) =>
    r.json()
  );
  assert.ok(listIntel.tasks.some((t) => t.id === taskId));

  const markDone = await fetch(`${baseUrl}/api/tasks/intel/${taskId}/status`, {
    method: "POST",
    headers,
    body: JSON.stringify({ status: "done" }),
  }).then((r) => r.json());
  assert.equal(markDone.ok, true);
  assert.equal(markDone.task.status, "done");

  if (prevDataDir === undefined) delete process.env.JARVIS_DATA_DIR;
  else process.env.JARVIS_DATA_DIR = prevDataDir;

  // 20. F11: OpenClaw/Hermes agent bridge + Overnight Queue + Morning Briefing
  const agentStatus = await fetch(`${baseUrl}/api/agents/status`, { headers }).then((r) => r.json());
  assert.equal(agentStatus.ok, true);
  assert.ok("openclaw" in agentStatus && "hermes" in agentStatus);

  const mockHermes = path.join(tempRoot, "mock-hermes.sh");
  const mockOpenClaw = path.join(tempRoot, "mock-openclaw.sh");
  fs.writeFileSync(mockHermes, "#!/bin/sh\necho \"HERMES_OK:$2\"\n", { mode: 0o755 });
  fs.writeFileSync(mockOpenClaw, "#!/bin/sh\necho '{\"reply\":\"OPENCLAW_OK\"}'\n", { mode: 0o755 });

  const { delegateToExternalAgent } = await import("../jarvis-hub/agent_bridge.mjs");
  process.env.JARVIS_HERMES_BIN = mockHermes;
  process.env.JARVIS_OPENCLAW_BIN = mockOpenClaw;
  const hRes = await delegateToExternalAgent({ agent: "hermes", prompt: "solve test" });
  assert.equal(hRes.ok, true);
  assert.ok(hRes.output.includes("HERMES_OK:solve test"));
  const oRes = await delegateToExternalAgent({ agent: "openclaw", prompt: "hello" });
  assert.equal(oRes.ok, true);
  assert.equal(oRes.output, "OPENCLAW_OK");

  const queued = await fetch(`${baseUrl}/api/overnight/queue`, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Raft Notes", prompt: "Summarize Raft", agent: "openclaw" }),
  }).then((r) => r.json());
  assert.equal(queued.ok, true);
  assert.equal(queued.job.status, "queued");

  const brief = await fetch(`${baseUrl}/api/briefing/morning`, {
    method: "POST",
    headers,
    body: JSON.stringify({ sendTelegram: false }),
  }).then((r) => r.json());
  assert.equal(brief.ok, true);
  assert.ok(brief.briefing.includes("Jarvis Morning Briefing"));

  // 21. F12: Creative Studio & Web Deploy connectors
  const creativeStatus = await fetch(`${baseUrl}/api/creative/status`, { headers }).then((r) =>
    r.json()
  );
  assert.equal(creativeStatus.ok, true);
  assert.equal(creativeStatus.local.stitchWeb.ready, true);
  assert.equal(creativeStatus.local.dyadWeb.ready, true);

  const { saveCreativeEndpoints, runCreativeAction } = await import(
    "../jarvis-hub/creative_studio.mjs"
  );
  process.env.JARVIS_CREATIVE_ENDPOINTS_PATH = path.join(tempRoot, "creative-endpoints.json");
  const unconfiguredComfy = await runCreativeAction({ action: "comfy_prompt", prompt: "cyberpunk" });
  assert.equal(unconfiguredComfy.ok, false);
  assert.equal(unconfiguredComfy.needsEndpoint, "comfyui");

  const savedEp = saveCreativeEndpoints({ comfyui: "http://192.168.1.50:8188" });
  assert.equal(savedEp.ok, true);
  assert.equal(savedEp.endpoints.comfyui, "http://192.168.1.50:8188");

  // 22. Upgrade #1: Two-way Telegram Bot owner auth + /help + /briefing
  const { processTelegramUpdate } = await import("../jarvis-hub/telegram_bot.mjs");
  const tgUnauth = await processTelegramUpdate(
    { message: { chat: { id: 99999 }, text: "/tasks" } },
    { ownerChatId: 12345 }
  );
  assert.equal(tgUnauth.handled, false);
  assert.equal(tgUnauth.reason, "unauthorized_chat");

  let tgSent = "";
  const authHelp = await processTelegramUpdate(
    { message: { chat: { id: 12345 }, text: "/help" } },
    { ownerChatId: 12345, replyFn: async (t) => { tgSent = t; } }
  );
  assert.equal(authHelp.handled, true);
  assert.ok(tgSent.includes("/briefing") && tgSent.includes("/tasks") && tgSent.includes("/suggest"));

  let tgSuggest = "";
  const authSuggest = await processTelegramUpdate(
    { message: { chat: { id: 12345 }, text: "suggest" } },
    { ownerChatId: 12345, replyFn: async (t) => { tgSuggest = t; } }
  );
  assert.equal(authSuggest.handled, true);
  assert.ok(tgSuggest.includes("Deadlines & Comms") && tgSuggest.includes("Queue overnight research"));

  // 23. Upgrade #2: Scheduled Morning (08:00) & Evening (21:00) Autopilot once-per-day dedupe
  process.env.JARVIS_DATA_DIR = dataDir;
  const { runAutopilotTick } = await import("../jarvis-hub/autopilot_scheduler.mjs");
  const morning1 = await runAutopilotTick(new Date(2026, 11, 7, 8, 30, 0), { dryRun: true });
  const morning2 = await runAutopilotTick(new Date(2026, 11, 7, 9, 0, 0), { dryRun: true });
  const evening1 = await runAutopilotTick(new Date(2026, 11, 7, 21, 15, 0), { dryRun: true });
  assert.deepEqual(morning1.actions, ["morning_briefing"]);
  assert.deepEqual(morning2.actions, []);
  assert.deepEqual(evening1.actions, ["evening_checkin"]);

  // 24. Async /api/chat?async=true + GET /api/chat/job/:id dynamic completion
  const asyncAccepted = await fetch(`${baseUrl}/api/chat?async=true`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "what is my status", seeScreen: false }),
  }).then((r) => r.json());
  assert.equal(asyncAccepted.ok, true);
  assert.ok(asyncAccepted.jobId?.startsWith("job_"));
  let jobState = null;
  for (let i = 0; i < 40; i++) {
    jobState = await fetch(`${baseUrl}/api/chat/job/${asyncAccepted.jobId}`, { headers }).then((r) => r.json());
    if (jobState.status !== "running") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(jobState?.status, "done");
  assert.ok(jobState?.result?.message?.text);

  console.log("ALL JARVIS-HUB INTEGRATION TESTS PASSED");
} finally {
  child.kill("SIGTERM");
  mockAiServer.close();
  mockPortalServer.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
