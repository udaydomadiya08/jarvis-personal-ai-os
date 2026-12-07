import http from "node:http";

const PORT = Number(process.env.PORT || 7860);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const OWNER_CHAT_ID = String(process.env.TELEGRAM_CHAT_ID || "");
const GEMINI_KEY = process.env.GEMINI_API_KEY || "";
const HUB_TOKEN = process.env.JARVIS_HUB_TOKEN || "";
const GIST_ID = process.env.JARVIS_GIST_ID || "";

let cachedMacUrl = "";
let cachedMacAt = 0;

async function resolveMacHubUrl() {
  if (cachedMacUrl && Date.now() - cachedMacAt < 60_000) return cachedMacUrl;
  try {
    const resp = await fetch(`https://api.github.com/gists/${GIST_ID}`, {
      headers: { "User-Agent": "jarvis-hf-cloud" },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return "";
    const gist = await resp.json();
    const raw = (
      gist?.files?.["tunnel-url"]?.content ||
      gist?.files?.["jarvis-url.txt"]?.content ||
      Object.values(gist?.files || {})[0]?.content ||
      ""
    ).trim();
    if (/^https:\/\//i.test(raw)) {
      cachedMacUrl = raw.replace(/\/+$/, "");
      cachedMacAt = Date.now();
      return cachedMacUrl;
    }
  } catch {}
  return "";
}

async function tryForwardToMac(promptText) {
  if (!HUB_TOKEN) return null;
  const macUrl = await resolveMacHubUrl();
  if (!macUrl) return null;
  try {
    const h = await fetch(`${macUrl}/health`, { signal: AbortSignal.timeout(4000) });
    if (!h.ok) return null;
    const chat = await fetch(`${macUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${HUB_TOKEN}`,
      },
      body: JSON.stringify({ prompt: promptText, seeScreen: false }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!chat.ok) return null;
    const data = await chat.json();
    let reply = data?.message?.text || "Done on Mac.";
    if (data?.approval?.id) {
      reply += `\n\nReply "/approve ${data.approval.id}" or "/reject ${data.approval.id}".`;
    }
    return reply;
  } catch {
    return null;
  }
}

async function askGeminiCloud(promptText) {
  if (!GEMINI_KEY) {
    return "MacBook is offline and GEMINI_API_KEY is not set in Space secrets.";
  }
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(
        GEMINI_KEY
      )}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `You are Jarvis, Uday's 24/7 Cloud AI assistant (MacBook is currently asleep/offline, so Mac-local tools like WhatsApp/Chrome/Lock are unavailable right now). Answer concisely:\n\n${promptText}`,
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!resp.ok) return `Cloud Gemini error (${resp.status}).`;
    const data = await resp.json();
    return (
      data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ||
      "Cloud Gemini returned an empty reply."
    );
  } catch (err) {
    return `Cloud error: ${err.message}`;
  }
}

async function sendTelegram(chatId, text) {
  if (!BOT_TOKEN || !chatId || !text) return;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 3900) }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {});
}

const SUGGEST_TEXT = [
  "Jarvis 24/7 Cloud Suggestions:",
  "• /status — Check if MacBook Hub is online or asleep",
  "• /tasks — Open WhatsApp & Gmail deadlines (when Mac online)",
  "• /briefing — Morning briefing now",
  "• /lock — Lock Mac screen (when Mac online)",
  "• Or ask any question — answered by Cloud Gemini even when Mac is off!",
].join("\n");

async function handleTelegramMessage(msg) {
  const chatId = String(msg?.chat?.id || "");
  const text = String(msg?.text || "").trim();
  if (!chatId || !text || (OWNER_CHAT_ID && chatId !== OWNER_CHAT_ID)) return;

  const lower = text.toLowerCase();
  if (lower === "/start" || lower === "/help" || lower === "/suggest" || lower === "suggest") {
    return sendTelegram(chatId, SUGGEST_TEXT);
  }
  if (lower === "/status") {
    const macUrl = await resolveMacHubUrl();
    const online = macUrl
      ? await fetch(`${macUrl}/health`, { signal: AbortSignal.timeout(3500) })
          .then((r) => r.ok)
          .catch(() => false)
      : false;
    return sendTelegram(
      chatId,
      online
        ? "MacBook Hub: ONLINE (full WhatsApp/Gmail/Chrome/Mac control active)"
        : "MacBook Hub: OFFLINE/ASLEEP (24/7 Cloud Gemini mode active)"
    );
  }

  const normalized = text.replace(/^\/(approve|reject)\s+/i, "$1 ");
  const macReply = await tryForwardToMac(normalized);
  if (macReply) {
    return sendTelegram(chatId, macReply);
  }
  const cloudReply = await askGeminiCloud(text);
  return sendTelegram(chatId, `☁️ (Mac asleep) ${cloudReply}`);
}

async function pollLoop() {
  if (!BOT_TOKEN) return;
  let offset = 0;
  while (true) {
    try {
      const resp = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?timeout=25&offset=${offset}`,
        { signal: AbortSignal.timeout(30_000) }
      );
      if (resp.ok) {
        const data = await resp.json();
        for (const upd of data?.result || []) {
          offset = Math.max(offset, Number(upd.update_id || 0) + 1);
          if (upd?.message) await handleTelegramMessage(upd.message);
        }
      } else {
        await new Promise((r) => setTimeout(r, 4000));
      }
    } catch {
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: true, service: "jarvis-hf-cloud", botConfigured: Boolean(BOT_TOKEN) }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`jarvis-hf-cloud listening on ${PORT}`);
  pollLoop().catch(() => {});
});
