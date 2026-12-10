/**
 * Gemini Live (BidiGenerateContent WebSocket) client with automatic fallback cooldown.
 * Uses Node 22 built-in WebSocket on v1alpha; never exposes the API key to browser/mobile clients.
 */

export const DEFAULT_LIVE_MODEL = "models/gemini-3.8-live";
export const DEFAULT_LIVE_VOICE = "Fenrir";
const LIVE_WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent";

let liveCooldownUntil = 0;
let lastCooldownReason = "";

export function isLiveCoolingDown(now = Date.now()) {
  return now < liveCooldownUntil;
}

export function getLiveCooldownInfo(now = Date.now()) {
  const active = now < liveCooldownUntil;
  return {
    coolingDown: active,
    retryAfterSec: active ? Math.ceil((liveCooldownUntil - now) / 1000) : 0,
    reason: active ? lastCooldownReason : "",
  };
}

export function resetLiveCooldown() {
  liveCooldownUntil = 0;
  lastCooldownReason = "";
}

export function classifyLiveCloseReason(text = "") {
  const s = String(text || "");
  if (/quota|resource[ _-]?exhausted|rate[ -]?limit|429\b/i.test(s)) return "quota";
  if (/api[ _-]?key|permission[ _-]?denied|unauthori[sz]ed|40[13]\b/i.test(s)) return "key";
  if (/not found|unsupported|404\b/i.test(s)) return "model";
  return "";
}

async function decodeWsData(data) {
  if (typeof data === "string") return data;
  if (data && typeof data.text === "function") return await data.text();
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return String(data || "");
}

export function createGeminiLiveSession({
  apiKey,
  model = DEFAULT_LIVE_MODEL,
  voice = DEFAULT_LIVE_VOICE,
  systemInstruction = "",
  tools = null,
  onEvent = () => {},
  createSocket = (url) => new WebSocket(url),
} = {}) {
  let ws = null;
  let closedByUser = false;
  let setupDone = false;
  let resumptionHandle = "";
  let reconnectCount = 0;

  function triggerFallback(reason, message) {
    if (reason === "quota" || reason === "key" || reason === "model") {
      liveCooldownUntil = Date.now() + 5 * 60 * 1000;
      lastCooldownReason = reason;
    }
    onEvent({ type: "fallback", reason: reason || "dropped", message: String(message || reason) });
  }

  function buildSetupPayload() {
    const setup = {
      model: model.startsWith("models/") ? model : `models/${model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voice || DEFAULT_LIVE_VOICE },
          },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: resumptionHandle ? { handle: resumptionHandle } : {},
      realtimeInputConfig: {
        automaticActivityDetection: { disabled: false },
      },
    };
    if (systemInstruction) {
      setup.systemInstruction = { parts: [{ text: String(systemInstruction) }] };
    }
    if (Array.isArray(tools) && tools.length > 0) {
      setup.tools = tools;
    }
    return { setup };
  }

  function connect() {
    if (!apiKey) {
      triggerFallback("key", "Missing Gemini API key.");
      return;
    }
    if (isLiveCoolingDown()) {
      const info = getLiveCooldownInfo();
      triggerFallback(info.reason || "quota", `Gemini Live cooling down (${info.retryAfterSec}s).`);
      return;
    }
    const url = `${LIVE_WS_BASE}?key=${encodeURIComponent(apiKey)}`;
    ws = createSocket(url);

    ws.onopen = () => {
      setupDone = false;
      ws.send(JSON.stringify(buildSetupPayload()));
    };

    ws.onmessage = async (ev) => {
      try {
        const raw = await decodeWsData(ev?.data);
        const msg = JSON.parse(raw);

        if (msg.setupComplete) {
          setupDone = true;
          reconnectCount = 0;
          onEvent({ type: "ready" });
        }
        if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) {
          resumptionHandle = msg.sessionResumptionUpdate.newHandle;
        }
        if (msg.goAway) {
          if (resumptionHandle && !closedByUser && reconnectCount < 3) {
            reconnectCount++;
            try { ws.close(); } catch {}
            connect();
            return;
          }
        }
        if (msg.toolCall?.functionCalls) {
          onEvent({ type: "toolCall", calls: msg.toolCall.functionCalls });
        }
        if (msg.toolCallCancellation?.ids) {
          onEvent({ type: "toolCancel", ids: msg.toolCallCancellation.ids });
        }

        const sc = msg.serverContent;
        if (!sc) return;
        if (sc.interrupted) {
          onEvent({ type: "interrupted" });
        }
        if (sc.inputTranscription?.text) {
          onEvent({ type: "inputTranscript", text: sc.inputTranscription.text });
        }
        if (sc.outputTranscription?.text) {
          onEvent({ type: "outputTranscript", text: sc.outputTranscription.text });
        }
        for (const p of sc.modelTurn?.parts || []) {
          const d = p.inlineData;
          if (d?.data && /^audio\//i.test(d.mimeType || "")) {
            const rateMatch = String(d.mimeType).match(/rate=(\d+)/);
            onEvent({
              type: "audio",
              pcmBase64: d.data,
              rate: rateMatch ? Number(rateMatch[1]) : 24000,
            });
          }
        }
        if (sc.turnComplete) {
          onEvent({ type: "turnComplete" });
        }
      } catch (err) {
        onEvent({ type: "error", message: err?.message || "Invalid Live frame" });
      }
    };

    ws.onerror = (err) => {
      if (!closedByUser) {
        triggerFallback("network", err?.message || "Gemini Live WebSocket error");
      }
    };

    ws.onclose = (ev) => {
      if (closedByUser) {
        onEvent({ type: "closed" });
        return;
      }
      const reasonText = ev?.reason || "";
      const classified = classifyLiveCloseReason(reasonText);
      if (classified) {
        triggerFallback(classified, reasonText);
        return;
      }
      if (!setupDone) {
        triggerFallback("dropped", reasonText || `Live closed during setup (code ${ev?.code ?? "?"})`);
      } else if (resumptionHandle && reconnectCount < 2) {
        reconnectCount++;
        connect();
      } else {
        triggerFallback("dropped", reasonText || `Live closed (code ${ev?.code ?? "?"})`);
      }
    };
  }

  connect();

  return {
    sendPcm(base64Pcm16k) {
      if (!ws || ws.readyState !== 1 || !setupDone) return false;
      ws.send(
        JSON.stringify({
          realtimeInput: {
            mediaChunks: [{ mimeType: "audio/pcm;rate=16000", data: base64Pcm16k }],
          },
        })
      );
      return true;
    },
    sendText(text) {
      if (!ws || ws.readyState !== 1 || !setupDone) return false;
      ws.send(
        JSON.stringify({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: String(text || "") }] }],
            turnComplete: true,
          },
        })
      );
      return true;
    },
    sendToolResponses(functionResponses) {
      if (!ws || ws.readyState !== 1) return false;
      ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
      return true;
    },
    close() {
      closedByUser = true;
      try { ws?.close(); } catch {}
    },
  };
}
