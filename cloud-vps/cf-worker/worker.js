const DEFAULT_GIST_ID = "";

const SUGGEST_TEXT = [
  "Sunday 24/7 Cloud Suggestions:",
  "• /status — Check if MacBook Hub is online or asleep",
  "• /tasks — Open WhatsApp & Gmail deadlines (when Mac online)",
  "• /briefing — Morning briefing now",
  "• /lock — Lock Mac screen (when Mac online)",
  "• /approve <id> or /reject <id>",
  "• Or ask anything — answered by Mac Hub when awake, or Cloud Gemini when asleep!",
].join("\n");

async function resolveMacHubUrl(env) {
  if (env?.JARVIS_TUNNEL_FEED_URL) {
    try {
      const resp = await fetch(`${env.JARVIS_TUNNEL_FEED_URL}?t=${Date.now()}`, {
        headers: { "User-Agent": "jarvis-cf-worker" },
        signal: AbortSignal.timeout(4500),
      });
      if (resp.ok) {
        const raw = (await resp.text()).trim();
        if (/^https:\/\//i.test(raw)) return raw.replace(/\/+$/, "");
      }
    } catch {}
  }
  const gistId = env?.JARVIS_GIST_ID || DEFAULT_GIST_ID;
  if (!gistId) return "";
  try {
    const resp = await fetch(`https://api.github.com/gists/${gistId}`, {
      headers: { "User-Agent": "jarvis-cf-worker" },
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) return "";
    const gist = await resp.json();
    const raw = (
      gist?.files?.["tunnel-url"]?.content ||
      gist?.files?.["jarvis-url.txt"]?.content ||
      Object.values(gist?.files || {})[0]?.content ||
      ""
    ).trim();
    return /^https:\/\//i.test(raw) ? raw.replace(/\/+$/, "") : "";
  } catch {
    return "";
  }
}

async function tryForwardToMac(promptText, env) {
  if (!env.JARVIS_HUB_TOKEN) return { macOnline: false, reply: null };
  const macUrl = await resolveMacHubUrl(env);
  if (!macUrl) return { macOnline: false, reply: null };
  try {
    const h = await fetch(`${macUrl}/health`, { signal: AbortSignal.timeout(4500) });
    if (!h.ok) return { macOnline: false, reply: null };
    const chat = await fetch(`${macUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.JARVIS_HUB_TOKEN}`,
      },
      body: JSON.stringify({ prompt: promptText, seeScreen: false }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!chat.ok) return { macOnline: true, reply: `Mac Hub returned HTTP ${chat.status}.` };
    const data = await chat.json();
    let reply = data?.message?.text || "Done on Mac.";
    if (data?.approval?.id) {
      reply += `\n\nReply "/approve ${data.approval.id}" or "/reject ${data.approval.id}".`;
    }
    return { macOnline: true, reply };
  } catch (err) {
    return { macOnline: true, reply: `Mac Hub timed out or errored: ${err.message}` };
  }
}

async function askGeminiCloud(promptText, env) {
  if (env.GEMINI_API_KEY) {
    const models = [
      "gemini-3.5-flash-lite",
      "gemini-flash-latest",
      "gemini-3-flash-preview",
      "gemini-3.1-flash-lite",
    ];
    for (const model of models) {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
            env.GEMINI_API_KEY
          )}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: promptText }] }],
            }),
            signal: AbortSignal.timeout(12_000),
          }
        );
        if (!resp.ok) continue;
        const data = await resp.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) return text;
      } catch {}
    }
  }
  if (env.GROQ_API_KEY) {
    try {
      const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: "openai/gpt-oss-120b",
          messages: [{ role: "user", content: promptText }],
          max_tokens: 600,
        }),
        signal: AbortSignal.timeout(12_000),
      });
      if (resp.ok) {
        const d = await resp.json();
        const t = d?.choices?.[0]?.message?.content?.trim();
        if (t) return t;
      }
    } catch {}
  }
  if (env.OPENROUTER_API_KEY) {
    try {
      const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
        },
        body: JSON.stringify({
          model: "nvidia/nemotron-3.5-lightning:free",
          messages: [{ role: "user", content: promptText }],
          max_tokens: 600,
        }),
        signal: AbortSignal.timeout(12_000),
      });
      if (resp.ok) {
        const d = await resp.json();
        const t = d?.choices?.[0]?.message?.content?.trim();
        if (t) return t;
      }
    } catch {}
  }
  return null;
}

async function sendTelegram(chatId, text, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !chatId || !text) return;
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 3900) }),
  }).catch(() => {});
}

function decodeBase64Utf8(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str || ""));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function cleanMojibake(str) {
  return String(str || "")
    .replace(/^(?:[ÃÂð][\x80-\xFF\s]*)+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function appendCloudDeadlineToVault(env, { chatType, senderOrGroup, task }) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_VAULT_REPO || !task) return;
  try {
    const apiUrl = `https://api.github.com/repos/${env.GITHUB_VAULT_REPO}/contents/40-Logs/active-deadlines.json`;
    const headers = {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "jarvis-cf-worker",
      "Content-Type": "application/json",
    };
    let sha = undefined;
    let store = { tasks: [] };
    const getResp = await fetch(apiUrl, { headers, signal: AbortSignal.timeout(6000) });
    if (getResp.ok) {
      const meta = await getResp.json();
      sha = meta.sha;
      if (meta.content) {
        const decoded = decodeBase64Utf8(meta.content);
        const parsed = JSON.parse(decoded);
        if (Array.isArray(parsed?.tasks)) store = parsed;
      }
    }
    const cleanTask = cleanMojibake(task).slice(0, 180);
    if (!cleanTask || store.tasks.some((t) => cleanMojibake(t.task) === cleanTask && t.status === "open")) return;
    store.tasks.unshift({
      id: `cloud_${Date.now().toString(36)}`,
      chatType,
      senderOrGroup: String(senderOrGroup || "Cloud").slice(0, 60),
      task: cleanTask,
      deadline: "check alert",
      status: "open",
      createdAt: new Date().toISOString(),
    });
    store.tasks = store.tasks.slice(0, 80);
    const encoded = encodeBase64Utf8(JSON.stringify(store, null, 2));
    await fetch(apiUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        message: `chore(cloud): record ${chatType} deadline`,
        content: encoded,
        ...(sha ? { sha } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {}
}

async function fetchCloudDeadlines(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_VAULT_REPO) return [];
  try {
    const resp = await fetch(
      `https://api.github.com/repos/${env.GITHUB_VAULT_REPO}/contents/40-Logs/active-deadlines.json`,
      {
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: "application/vnd.github.raw+json",
          "User-Agent": "jarvis-cf-worker",
        },
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!resp.ok) return [];
    const data = await resp.json();
    const list = Array.isArray(data?.tasks) ? data.tasks : [];
    return list
      .filter((t) => t.status === "open")
      .slice(0, 8)
      .map((t) => ({ ...t, task: cleanMojibake(t.task) }));
  } catch {
    return [];
  }
}

async function buildCloudBriefingText(env) {
  const openTasks = await fetchCloudDeadlines(env);
  if (openTasks.length === 0) {
    return "☁️ (Mac asleep) Sunday Cloud Briefing:\nNo open WhatsApp/Gmail deadlines synced in your vault right now.";
  }
  const lines = openTasks.map(
    (t) => `• [${t.senderOrGroup || t.chatType}] ${t.task} (due: ${t.deadline || "unspecified"})`
  );
  return `☁️ (Mac asleep) Sunday Cloud Briefing — ${openTasks.length} open deadline(s):\n${lines.join("\n")}`;
}

async function processMessage(msg, env) {
  const chatId = String(msg?.chat?.id || "");
  const text = String(msg?.text || "").trim();
  if (!chatId || !text) return;
  if (env.TELEGRAM_CHAT_ID && chatId !== String(env.TELEGRAM_CHAT_ID)) return;

  const lower = text.toLowerCase();
  if (lower === "/start" || lower === "/help" || lower === "/suggest" || lower === "suggest") {
    return sendTelegram(chatId, SUGGEST_TEXT, env);
  }
  if (lower === "/status") {
    const macUrl = await resolveMacHubUrl(env);
    const online = macUrl
      ? await fetch(`${macUrl}/health`, { signal: AbortSignal.timeout(3500) })
          .then((r) => r.ok)
          .catch(() => false)
      : false;
    return sendTelegram(
      chatId,
      online
        ? "MacBook Hub: ONLINE (full WhatsApp/Gmail/Chrome/Mac control active)"
        : "MacBook Hub: OFFLINE/ASLEEP (24/7 Cloud Gemini mode active)",
      env
    );
  }

  const normalized =
    lower === "/lock" || lower === "lock"
      ? "Lock my Mac screen"
      : lower === "/breiefing"
      ? "/briefing"
      : text.replace(/^\/(approve|reject)\b/i, "$1");
  const macRes = await tryForwardToMac(normalized, env);
  if (macRes.macOnline && macRes.reply) {
    return sendTelegram(chatId, macRes.reply, env);
  }

  if (lower === "/tasks" || lower === "/briefing" || lower === "/breiefing") {
    const cloudBrief = await buildCloudBriefingText(env);
    return sendTelegram(chatId, cloudBrief, env);
  }
  const cloudReply = await askGeminiCloud(
    `You are Sunday, Uday's 24/7 Cloud AI assistant (MacBook is currently asleep/offline). Answer concisely:\n\n${text}`,
    env
  );
  return sendTelegram(
    chatId,
    cloudReply ? `☁️ (Mac asleep) ${cloudReply}` : "☁️ (Mac asleep) Cloud AI is temporarily busy (503) — try again in a moment.",
    env
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/cf-health") {
      return Response.json({ ok: true, service: "jarvis-cf-worker" });
    }
    if (request.method === "POST" && url.pathname === "/webhook") {
      if (
        env.TELEGRAM_WEBHOOK_SECRET &&
        request.headers.get("x-telegram-bot-api-secret-token") !== env.TELEGRAM_WEBHOOK_SECRET
      ) {
        return new Response("Forbidden", { status: 403 });
      }
      const update = await request.json().catch(() => null);
      if (update?.message) {
        ctx.waitUntil(processMessage(update.message, env));
      }
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/nirma-email") {
      if (
        env.TELEGRAM_WEBHOOK_SECRET &&
        request.headers.get("x-nirma-secret") !== env.TELEGRAM_WEBHOOK_SECRET
      ) {
        return new Response("Forbidden", { status: 403 });
      }
      const email = await request.json().catch(() => null);
      const ALLOWED_GMAILS = new Set(["22bcm062@nirmauni.ac.in", "udaydomadiya08@gmail.com"]);
      const acct = String(email?.account || "").trim().toLowerCase();
      if (acct && !ALLOWED_GMAILS.has(acct)) {
        return Response.json({ ok: true, skipped: "unlisted_account" });
      }
      if (email && (email.subject || email.snippet)) {
        ctx.waitUntil(
          (async () => {
            const label = acct === "udaydomadiya08@gmail.com" ? "Personal Gmail" : "Nirma Email";
            const prompt = `Analyze this ${label} (${acct || "22bcm062@nirmauni.ac.in"}).\nFrom: ${email.sender || "Unknown"}\nSubject: ${email.subject || ""}\nBody: ${String(email.snippet || "").slice(0, 800)}\nDate: ${email.date || ""}\n\nExtract ONLY real university/academic/work deadlines, assignments, exams, forms, or direct personal requests for Uday. SKIP promotional/marketing emails (IPO offers, webinars, newsletters), automated security/password alerts, and spam. Reply in 2 crisp lines starting with "Email Alert:" (no mojibake/broken characters) including the exact deadline, OR reply ONLY "SKIP".`;
            let verdict = await askGeminiCloud(prompt, env);
            if (!verdict) {
              const combined = `${email.subject || ""} ${email.snippet || ""}`;
              if (/\b(assignment|deadline|exam|viva|submission|due|quiz|lab|urgent|important|schedule|tomorrow)\b/i.test(combined)) {
                verdict = `🎓 Nirma Email Alert:\nFrom: ${email.sender || "Nirma"}\nSubject: ${email.subject || "(no subject)"}`;
              }
            }
            if (verdict && !/^SKIP\b/i.test(verdict.trim())) {
              await sendTelegram(env.TELEGRAM_CHAT_ID, verdict, env);
              await appendCloudDeadlineToVault(env, {
                chatType: "gmail",
                senderOrGroup: email.sender || "University Email",
                task: verdict,
              });
            }
          })()
        );
      }
      return Response.json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/wa-notify") {
      const expectedWaSecret = env.JARVIS_WA_SECRET || env.TELEGRAM_WEBHOOK_SECRET;
      if (expectedWaSecret && request.headers.get("x-wa-secret") !== expectedWaSecret) {
        return new Response("Forbidden", { status: 403 });
      }
      const wa = await request.json().catch(() => null);
      if (wa && wa.text) {
        ctx.waitUntil(
          (async () => {
            const kind = wa.isGroup ? "WhatsApp Group" : "WhatsApp Personal";
            const prompt = `Analyze this incoming ${kind} message.\nFrom/Chat: ${wa.sender || "Unknown"}\nMessage:\n${String(wa.text || "").slice(0, 800)}\n\nRules:\n1. Never mix times or topics between separate lines.\n2. Preserve conditions carefully (e.g. if it says "for students who missed", write "If you haven't given it: ...").\n3. Keep exact time ranges (e.g. 3:50 PM - 6:00 PM).\n4. If it contains a real assignment, test, meeting, deadline, or actionable task for Uday, reply in 2 crisp lines starting with "💬 ${kind} Alert:". Otherwise reply ONLY "SKIP".`;
            let verdict = await askGeminiCloud(prompt, env);
            if (!verdict) {
              if (/\b(assignment|deadline|exam|viva|submission|due|quiz|lab|urgent|important|tomorrow|submit|complete|project|ppt|send\s+me)\b/i.test(wa.text)) {
                verdict = `💬 ${kind} Alert (${wa.sender || "WhatsApp"}):\n${String(wa.text).slice(0, 220)}`;
              }
            }
            if (verdict && !/^SKIP\b/i.test(verdict.trim())) {
              await sendTelegram(env.TELEGRAM_CHAT_ID, verdict, env);
              await appendCloudDeadlineToVault(env, {
                chatType: wa.isGroup ? "whatsapp_group" : "whatsapp_personal",
                senderOrGroup: wa.sender || "WhatsApp",
                task: verdict,
              });
            }
          })()
        );
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/audio-memory") {
      if (
        env.TELEGRAM_WEBHOOK_SECRET &&
        request.headers.get("x-nirma-secret") !== env.TELEGRAM_WEBHOOK_SECRET
      ) {
        return new Response("Forbidden", { status: 403 });
      }
      if (request.method === "GET") {
        const limit = Math.min(40, Math.max(1, Number(url.searchParams.get("limit") || 30)));
        const raw = env.JARVIS_STATE ? await env.JARVIS_STATE.get("audio_memory_queue") : null;
        const items = raw ? JSON.parse(raw) : [];
        return Response.json({ ok: true, items: items.slice(-limit) });
      }
      if (request.method === "POST") {
        const payload = await request.json().catch(() => null);
        const text = String(payload?.text || "").trim();
        if (!text) return Response.json({ ok: false, error: "text required" }, { status: 400 });
        const item = {
          text,
          recordedAt: payload.recordedAt || new Date().toISOString(),
          durationSec: Number(payload.durationSec || 180),
          device: payload.device || "samsung-m35",
          source: payload.source || "phone-ambient-mic",
        };
        if (env.JARVIS_STATE) {
          const raw = await env.JARVIS_STATE.get("audio_memory_queue");
          const arr = raw ? JSON.parse(raw) : [];
          arr.push(item);
          await env.JARVIS_STATE.put("audio_memory_queue", JSON.stringify(arr.slice(-40)));
        }
        if (env.JARVIS_TUNNEL_FEED_URL) {
          ctx.waitUntil(
            (async () => {
              try {
                const origin = new URL(env.JARVIS_TUNNEL_FEED_URL).origin;
                await fetch(`${origin}/api/audio-memory`, {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    ...(env.JARVIS_HUB_TOKEN ? { Authorization: `Bearer ${env.JARVIS_HUB_TOKEN}` } : {}),
                  },
                  body: JSON.stringify(item),
                });
              } catch {
                // Mac asleep; item remains in KV queue for catch-up sync
              }
            })()
          );
        }
        return Response.json({ ok: true, queued: true });
      }
    }

    // Transparent permanent PWA proxy -> always routes to the live MacBook tunnel URL
    const macOrigin = await resolveMacHubUrl(env);
    if (macOrigin) {
      const targetUrl = `${macOrigin}${url.pathname === "/hub" ? "/" : url.pathname}${url.search}`;
      const fwdHeaders = new Headers(request.headers);
      fwdHeaders.set("Host", new URL(macOrigin).host);
      try {
        const resp = await fetch(targetUrl, {
          method: request.method,
          headers: fwdHeaders,
          body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
          redirect: "manual",
        });
        return new Response(resp.body, {
          status: resp.status,
          statusText: resp.statusText,
          headers: resp.headers,
        });
      } catch {
        // Fall through to sleeping fallback page
      }
    }
    return new Response(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>JARVIS Standby</title><style>body{background:#0b0f17;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px;text-align:center}.card{max-width:380px;background:#111827;border:1px solid #1f2937;border-radius:16px;padding:24px}h2{margin:0 0 8px;color:#38bdf8}p{margin:0;color:#9ca3af;font-size:14px;line-height:1.5}</style></head><body><div class="card"><h2>JARVIS Standby</h2><p>Your MacBook Hub is currently asleep or reconnecting.<br>24/7 Cloud Telegram &amp; Audio Memory are still active.<br><br>Auto-retrying in 5s...</p></div></body></html>`,
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const macRes = await tryForwardToMac("/briefing", env);
        if (macRes.macOnline && macRes.reply) {
          await sendTelegram(env.TELEGRAM_CHAT_ID, macRes.reply, env);
          return;
        }
        const cloudBrief = await buildCloudBriefingText(env);
        await sendTelegram(env.TELEGRAM_CHAT_ID, cloudBrief, env);
      })()
    );
  },
};
