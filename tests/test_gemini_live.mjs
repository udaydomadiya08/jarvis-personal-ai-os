import assert from "node:assert/strict";
import {
  classifyLiveCloseReason,
  createGeminiLiveSession,
  getLiveCooldownInfo,
  isLiveCoolingDown,
  resetLiveCooldown,
} from "../jarvis-hub/gemini_live.mjs";

async function run() {
  resetLiveCooldown();
  assert.equal(isLiveCoolingDown(), false);
  assert.equal(classifyLiveCloseReason("429 RESOURCE_EXHAUSTED"), "quota");
  assert.equal(classifyLiveCloseReason("API key invalid 403"), "key");
  assert.equal(classifyLiveCloseReason("model not found 404"), "model");

  const sent = [];
  let fakeWs = null;
  const events = [];

  const session = createGeminiLiveSession({
    apiKey: "test-key",
    model: "models/gemini-3.8-live",
    voice: "Fenrir",
    systemInstruction: "You are SUNDAY.",
    onEvent: (ev) => events.push(ev),
    createSocket: () => {
      fakeWs = {
        readyState: 1,
        send: (data) => sent.push(JSON.parse(data)),
        close: () => {},
      };
      return fakeWs;
    },
  });

  // 1. Setup frame sent on open
  fakeWs.onopen();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].setup.model, "models/gemini-3.8-live");
  assert.equal(sent[0].setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Fenrir");

  // 2. SetupComplete -> ready, sessionResumptionUpdate, and audio/transcript events
  await fakeWs.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
  await fakeWs.onmessage({ data: JSON.stringify({ sessionResumptionUpdate: { resumable: true, newHandle: "h_123" } }) });
  await fakeWs.onmessage({
    data: JSON.stringify({
      serverContent: {
        inputTranscription: { text: "Hello Sunday" },
        outputTranscription: { text: "Hi Uday!" },
        modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AAAA" } }] },
        turnComplete: true,
      },
    }),
  });

  assert.ok(events.some((e) => e.type === "ready"));
  assert.ok(events.some((e) => e.type === "inputTranscript" && e.text === "Hello Sunday"));
  assert.ok(events.some((e) => e.type === "audio" && e.rate === 24000));
  assert.ok(events.some((e) => e.type === "turnComplete"));

  // 3. Quota 429 close -> triggers fallback + cooldown
  fakeWs.onclose({ code: 1011, reason: "429 RESOURCE_EXHAUSTED quota exceeded" });
  const fb = events.find((e) => e.type === "fallback");
  assert.ok(fb);
  assert.equal(fb.reason, "quota");
  assert.equal(isLiveCoolingDown(), true);
  assert.ok(getLiveCooldownInfo().retryAfterSec > 0);

  // 4. Subsequent connect during cooldown immediately falls back
  const blockedEvents = [];
  createGeminiLiveSession({
    apiKey: "test-key",
    onEvent: (ev) => blockedEvents.push(ev),
  });
  assert.equal(blockedEvents[0]?.type, "fallback");
  assert.equal(blockedEvents[0]?.reason, "quota");

  session.close();
  resetLiveCooldown();
  console.log("test_gemini_live.mjs: ALL PASSED");
}

run();
