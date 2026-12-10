const urlParams = new URLSearchParams(location.search);
if (urlParams.get("token")) {
  localStorage.setItem("jarvis_token", urlParams.get("token"));
  history.replaceState({}, "", "/");
}

let token = localStorage.getItem("jarvis_token") || "";
let ttsEnabled = true;
let handsFree = false;
let wakeStandby = true;
let autoStandbyTimer = null;

function scheduleAutoStandby() {
  if (autoStandbyTimer) clearTimeout(autoStandbyTimer);
  if (wakeStandby || !handsFree) return;
  autoStandbyTimer = setTimeout(() => {
    if (!wakeStandby && handsFree && !isSpeaking) {
      wakeStandby = true;
      const btn = document.getElementById("liveStandbyBtn");
      if (btn) {
        btn.textContent = '☀️ Wake Now';
        btn.classList.add("active");
      }
      setLiveOrbState("listening", 'Auto-standby · Say "Hey Sunday"');
    }
  }, 25000);
}
let isSpeaking = false;
let wakeLock = null;
let liveStreamTimer = null;
let liveStreamEnabled = true;
let tapMode = "click";
let zoomScale = 1;

function authHeaders() {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { ...authHeaders(), ...(options.headers || {}) },
  });
  if (res.status === 401) {
    promptForToken();
    throw new Error("Token required");
  }
  return res.json();
}

function promptForToken() {
  const entered = window.prompt("Enter your ~/.jarvis/hub-token:");
  if (entered && entered.trim()) {
    token = entered.trim();
    localStorage.setItem("jarvis_token", token);
    refreshState();
  }
}

const jarvisAudio = new Audio();
let audioUnlocked = false;
let currentAudioUrl = null;
let speakGeneration = 0;

// Tiny 44-byte silent WAV to permanently unlock Android Chrome async audio playback on first user tap
const SILENT_WAV =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

function unlockAudio() {
  if (audioUnlocked) return;
  try {
    jarvisAudio.src = SILENT_WAV;
    const p = jarvisAudio.play();
    if (p && p.then) {
      p.then(() => {
        audioUnlocked = true;
      }).catch(() => {});
    }
  } catch {}
}

function setLiveOrbState(phase, statusLabel) {
  const orb = document.getElementById("liveOrb");
  const icon = document.getElementById("liveOrbIcon");
  const badge = document.getElementById("liveStateBadge");
  if (!orb) return;
  orb.classList.remove("listening", "thinking", "speaking");
  orb.classList.add(phase);
  if (icon) icon.textContent = phase === "speaking" ? "🔊" : phase === "thinking" ? "⚡" : "🎙";
  if (badge) badge.textContent = statusLabel;
}

function interruptSpeaking() {
  speakGeneration += 1;
  try {
    jarvisAudio.pause();
    jarvisAudio.currentTime = 0;
  } catch {}
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  isSpeaking = false;
}

function splitSentences(text) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  const parts = clean.match(/[^.!?]+[.!?]*/g) || [clean];
  return parts.map((p) => p.trim()).filter(Boolean).slice(0, 8);
}

function speakQuick(text) {
  if (!ttsEnabled || !text || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.08;
    window.speechSynthesis.speak(u);
  } catch {}
}

function fetchTtsChunk(chunkText) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1400);
  return fetch("/api/tts", {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ text: chunkText, voice: "am_fenrir", speed: 1.0 }),
    signal: controller.signal,
  }).then((res) => {
    clearTimeout(timer);
    if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
    return res.blob();
  }).catch((err) => {
    clearTimeout(timer);
    throw err;
  });
}

function sanitizeForSpeech(rawText) {
  let s = String(rawText || "").trim();
  if (!s) return "";
  const lower = s.toLowerCase();
  if (
    lower.includes("http 429") ||
    lower.includes("rate limit") ||
    lower.includes("quota") ||
    lower.includes("too many requests")
  ) {
    return "Sorry, I hit a rate limit. Please try again in a moment.";
  }

  // If the response is JSON or contains a JSON object, extract any natural-language field first
  const jsonMatch = s.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed && typeof parsed === "object") {
        if (parsed.error) {
          return "Sorry, I ran into an error completing that request.";
        }
        const extracted =
          parsed.reply ||
          parsed.answer ||
          parsed.summary ||
          parsed.output ||
          parsed.text ||
          parsed.message ||
          parsed.reason;
        if (typeof extracted === "string" && extracted.trim()) {
          s = extracted.trim();
        } else if (/^\s*\{[\s\S]*\}\s*$/.test(s)) {
          return "Done.";
        }
      }
    } catch {
      if (/^\s*\{[\s\S]*\}\s*$/.test(s)) {
        return "Sorry, I ran into an error completing that request.";
      }
    }
  }

  if (lower.startsWith("ai error:") || lower.startsWith("error:")) {
    return "Sorry, I ran into an error completing that request.";
  }

  return s
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\{[\s\S]*?\}/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#{}[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function speakText(text) {
  const cleanText = sanitizeForSpeech(text);
  if (!ttsEnabled || !cleanText) return;
  interruptSpeaking();
  const gen = speakGeneration;
  const chunks = splitSentences(cleanText);
  if (chunks.length === 0) return;

  isSpeaking = true;
  window.__jarvisStopListening?.();
  setLiveOrbState("speaking", "Speaking... (tap orb to interrupt)");
  try {
    let nextFetch = fetchTtsChunk(chunks[0]);
    for (let i = 0; i < chunks.length; i++) {
      if (gen !== speakGeneration) break;
      const blob = await nextFetch;
      if (gen !== speakGeneration) break;
      if (i + 1 < chunks.length) {
        nextFetch = fetchTtsChunk(chunks[i + 1]);
      }
      currentAudioUrl = URL.createObjectURL(blob);
      jarvisAudio.src = currentAudioUrl;
      await new Promise((resolve) => {
        jarvisAudio.onended = resolve;
        jarvisAudio.onerror = resolve;
        jarvisAudio.play().catch(() => {
          const aiEl = document.getElementById("liveAiText");
          if (aiEl) aiEl.textContent = `${text} (Tap 🔊 Test Voice once to allow audio)`;
          resolve();
        });
      });
      if (currentAudioUrl) {
        URL.revokeObjectURL(currentAudioUrl);
        currentAudioUrl = null;
      }
    }
  } catch {
    if (gen === speakGeneration && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(cleanText);
        u.onend = resolve;
        u.onerror = resolve;
        window.speechSynthesis.speak(u);
      });
    }
  } finally {
    if (gen === speakGeneration) {
      isSpeaking = false;
      const idleLabel = wakeStandby
        ? 'Standby · Say "Hey Sunday"'
        : handsFree
        ? 'Active · Say "Bye Sunday" to sleep'
        : "Tap orb to talk";
      setLiveOrbState("listening", idleLabel);
      if (handsFree && window.__jarvisStartListening) {
        setTimeout(() => window.__jarvisStartListening(), 200);
      }
    }
  }
}

function renderState(state) {
  document.getElementById("vaultBadge").textContent = `${state.vault?.totalNotes ?? 0} notes`;

  document.querySelectorAll("#modeBar .pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === state.mode);
  });

  const msgBox = document.getElementById("messages");
  msgBox.innerHTML = "";
  for (const m of state.messages || []) {
    const div = document.createElement("div");
    div.className = `msg ${m.role}`;
    div.textContent = m.text;
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    meta.textContent = `${m.ts?.slice(11, 19) || ""} · ${m.model || ""}${m.silent ? " · silent" : ""}`;
    div.appendChild(meta);
    msgBox.appendChild(div);
  }
  msgBox.scrollTop = msgBox.scrollHeight;

  const approvalsList = document.getElementById("approvalsList");
  const approvals = state.approvals || [];
  if (approvals.length === 0) {
    approvalsList.textContent = "No approvals queued.";
  } else {
    approvalsList.innerHTML = "";
    for (const a of approvals) {
      const card = document.createElement("div");
      card.className = "card";
      card.innerHTML = `
        <div class="row">
          <strong>#${a.id} · ${a.actionType}</strong>
          <span class="badge ${a.status}">${a.status}</span>
        </div>
        <div>${a.summary}</div>
      `;
      if (a.status === "pending") {
        const row = document.createElement("div");
        row.className = "row";
        const ok = document.createElement("button");
        ok.className = "btn";
        ok.textContent = "Approve";
        ok.onclick = () => decide(a.id, "approved");
        const no = document.createElement("button");
        no.className = "btn secondary";
        no.textContent = "Reject";
        no.onclick = () => decide(a.id, "rejected");
        row.append(ok, no);
        card.appendChild(row);
      }
      approvalsList.appendChild(card);
    }
  }

  const tasksList = document.getElementById("tasksList");
  tasksList.innerHTML = (state.tasks || [])
    .slice(0, 20)
    .map((t) => `<div>[${t.status}] <strong>${t.title}</strong> — ${t.detail || ""}</div>`)
    .join("") || "No tasks logged yet.";
}

async function decide(id, decision) {
  await api(`/api/approvals/${id}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
  refreshState();
}

async function refreshAiKeyStatus() {
  const statusEl = document.getElementById("aiKeyStatus");
  if (!statusEl || !token) return;
  try {
    const info = await api("/api/config/ai-keys");
    const badges = [
      `Gemini: ${info.hasGemini ? "ON" : "off"}`,
      `Groq: ${info.hasGroq ? "ON" : "off"}`,
      `OpenRouter: ${info.hasOpenRouter ? "ON" : "off"}`,
      `OmniRoute: ${info.hasOmniRoute ? "ON" : "off"}`,
    ].join(" · ");
    statusEl.textContent = `${badges} | Active chain: ${(info.activeChain || []).join(" -> ")}`;
  } catch {}
}

async function refreshState() {
  if (!token) return;
  const state = await api("/api/state");
  renderState(state);
  refreshAiKeyStatus();
}

let liveWatchScreen = true;
let livePreviewTimer = null;

function stopLivePreview() {
  if (livePreviewTimer) {
    clearInterval(livePreviewTimer);
    livePreviewTimer = null;
  }
}

function startLivePreview() {
  stopLivePreview();
  const img = document.getElementById("liveScreenPreview");
  if (!img) return;
  if (!liveWatchScreen) {
    img.classList.add("hidden-box");
    return;
  }
  img.classList.remove("hidden-box");
  const tick = () => {
    if (!token || !liveWatchScreen) return;
    img.src = `/api/screen.jpg?token=${encodeURIComponent(token)}&t=${Date.now()}`;
  };
  tick();
  livePreviewTimer = setInterval(tick, 1800);
}

async function sendPrompt(prompt) {
  const input = document.getElementById("promptInput");
  if (!prompt.trim()) return;
  input.value = "";
  const overlayOpen = !document.getElementById("liveOverlay")?.classList.contains("hidden-box");
  const youEl = document.getElementById("liveYouText");
  const aiEl = document.getElementById("liveAiText");
  if (youEl) youEl.textContent = `You: "${prompt.trim()}"`;
  setLiveOrbState("thinking", "Thinking...");
  const result = await api("/api/chat", {
    method: "POST",
    body: JSON.stringify({ prompt, seeScreen: overlayOpen && liveWatchScreen }),
  });
  await refreshState();
  if (result.sleepNow) {
    wakeStandby = true;
    interruptSpeaking();
    const btn = document.getElementById("liveStandbyBtn");
    if (btn) {
      btn.textContent = '☀️ Wake Now';
      btn.classList.add("active");
    }
    if (aiEl) aiEl.textContent = 'Standby · Silent until you say "Hey Sunday".';
    setLiveOrbState("listening", 'Standby · Say "Hey Sunday"');
    if (handsFree && !isSpeaking) setTimeout(startListening, 300);
    return;
  }
  if (aiEl && result.message?.text) {
    aiEl.textContent = result.message.text;
  }
  if (result.shouldSpeak && result.message?.text) {
    speakText(result.message.text);
  } else {
    const modeNote = result.mode === "class" || result.mode === "night"
      ? "Silent mode — switch to Normal for voice"
      : handsFree ? "Listening..." : "Tap orb to talk";
    setLiveOrbState("listening", modeNote);
    if (handsFree && !isSpeaking && window.__jarvisStartListening) {
      setTimeout(() => window.__jarvisStartListening(), 200);
    }
  }
}

let screenBusy = false;
let inputWs = null;
let screenWs = null;
let lastScreenBlobUrl = null;

function ensureInputWs() {
  if (!token) return null;
  if (inputWs && (inputWs.readyState === WebSocket.OPEN || inputWs.readyState === WebSocket.CONNECTING)) {
    return inputWs;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  inputWs = new WebSocket(`${proto}//${location.host}/ws/input?token=${encodeURIComponent(token)}`);
  inputWs.onclose = () => {
    inputWs = null;
  };
  return inputWs;
}

function sendInputFast(payload) {
  const ws = ensureInputWs();
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return Promise.resolve({ ok: true, method: "ws" });
  }
  return api("/api/screen/input", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

let streamWatchdog = null;

function refreshScreen() {
  if (!token) return;
  if (screenWs && screenWs.readyState === WebSocket.OPEN) {
    screenWs.send("next");
    return;
  }
  if (screenBusy) return;
  const img = document.getElementById("screenImg");
  screenBusy = true;
  img.onload = () => {
    screenBusy = false;
  };
  img.onerror = () => {
    screenBusy = false;
  };
  img.src = `/api/screen.jpg?token=${encodeURIComponent(token)}&t=${Date.now()}`;
}

function stopLiveStream() {
  if (liveStreamTimer) {
    clearInterval(liveStreamTimer);
    liveStreamTimer = null;
  }
  if (streamWatchdog) {
    clearInterval(streamWatchdog);
    streamWatchdog = null;
  }
  if (screenWs) {
    const old = screenWs;
    screenWs = null;
    try {
      old.close();
    } catch {}
  }
}

function startLiveStream() {
  stopLiveStream();
  ensureInputWs();
  if (!liveStreamEnabled) {
    refreshScreen();
    return;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws/screen?token=${encodeURIComponent(token)}`);
  screenWs = ws;
  ws.binaryType = "blob";
  let lastFrameAt = performance.now();

  const requestNext = () => {
    if (screenWs === ws && ws.readyState === WebSocket.OPEN) {
      ws.send("next");
    }
  };

  ws.onopen = () => {
    lastFrameAt = performance.now();
    requestNext();
  };
  ws.onmessage = (ev) => {
    if (screenWs !== ws) return;
    const img = document.getElementById("screenImg");
    const nextUrl = URL.createObjectURL(ev.data);
    const prevUrl = lastScreenBlobUrl;
    lastScreenBlobUrl = nextUrl;
    const now = performance.now();
    const dt = Math.round(now - lastFrameAt);
    lastFrameAt = now;
    img.onload = () => {
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      const statusEl = document.getElementById("screenStatus");
      if (statusEl) {
        statusEl.textContent = `Live · ${dt}ms · ${Math.round(ev.data.size / 1024)}KB`;
      }
      requestNext();
    };
    img.onerror = () => {
      requestNext();
    };
    img.src = nextUrl;
  };
  ws.onclose = () => {
    if (screenWs === ws && liveStreamEnabled) {
      const screenActive = document.getElementById("tab-screen")?.classList.contains("active");
      if (screenActive) {
        setTimeout(() => {
          if (screenWs === ws || !screenWs) startLiveStream();
        }, 800);
      }
    }
  };
  ws.onerror = () => {
    if (!liveStreamTimer) {
      refreshScreen();
      liveStreamTimer = setInterval(refreshScreen, 600);
    }
  };

  streamWatchdog = setInterval(() => {
    if (screenWs === ws && ws.readyState === WebSocket.OPEN && performance.now() - lastFrameAt > 1200) {
      ws.send("next");
    }
  }, 1000);

  const statusEl = document.getElementById("screenStatus");
  if (statusEl) statusEl.textContent = "Live · connecting...";
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    if (btn.dataset.tab === "screen") {
      startLiveStream();
    } else {
      stopLiveStream();
    }
  });
});

document.querySelectorAll("#modeBar .pill").forEach((btn) => {
  btn.addEventListener("click", async () => {
    await api("/api/mode", {
      method: "POST",
      body: JSON.stringify({ mode: btn.dataset.mode }),
    });
    refreshState();
  });
});

document.querySelectorAll(".quick").forEach((btn) => {
  btn.addEventListener("click", () => sendPrompt(btn.dataset.prompt));
});

document.getElementById("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  sendPrompt(document.getElementById("promptInput").value);
});

document.getElementById("ttsToggle").addEventListener("click", (e) => {
  ttsEnabled = !ttsEnabled;
  e.target.textContent = `Voice: ${ttsEnabled ? "Fenrir" : "OFF"}`;
});

document.getElementById("authBtn").addEventListener("click", promptForToken);
document.getElementById("reloadAppBtn").addEventListener("click", () => {
  window.location.href = `/?v=${Date.now()}`;
});
document.getElementById("moreControlsBtn").addEventListener("click", (e) => {
  const box = document.getElementById("moreControlsBox");
  const open = box.classList.toggle("open");
  e.target.textContent = open ? "More ▴" : "More ▾";
});

const micBtn = document.getElementById("micBtn");
const handsFreeBtn = document.getElementById("handsFreeBtn");
const headerJarvisBtn = document.getElementById("headerJarvisBtn");
const fsJarvisBtn = document.getElementById("fsJarvisBtn");

function syncJarvisButtons() {
  const label = `Sunday: ${handsFree ? "ON" : "OFF"}`;
  if (handsFreeBtn) {
    handsFreeBtn.textContent = `Hands-Free: ${handsFree ? "ON" : "OFF"}`;
    handsFreeBtn.classList.toggle("active", handsFree);
  }
  if (headerJarvisBtn) {
    headerJarvisBtn.textContent = label;
    headerJarvisBtn.classList.toggle("active", handsFree);
  }
  if (fsJarvisBtn) {
    fsJarvisBtn.textContent = label;
    fsJarvisBtn.style.background = handsFree ? "#2ecc71" : "";
    fsJarvisBtn.style.color = handsFree ? "#090b10" : "";
  }
}

(() => {
  let mediaStream = null;
  let audioCtx = null;
  let analyser = null;
  let recorder = null;
  let vadTimer = null;
  let recActive = false;
  let sendOnStop = false;

  function setMicButtonsListening(active) {
    micBtn.classList.toggle("listening", active);
    micBtn.textContent = active ? "Listening..." : "Speak";
    document.getElementById("screenMicBtn")?.classList.toggle("listening", active);
    document.getElementById("fsMicBtn")?.classList.toggle("listening", active);
  }

  function releaseMicStream() {
    if (vadTimer) {
      clearInterval(vadTimer);
      vadTimer = null;
    }
    if (recorder && recorder.state !== "inactive") {
      sendOnStop = false;
      try { recorder.stop(); } catch {}
    }
    recorder = null;
    recActive = false;
    setMicButtonsListening(false);
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    analyser = null;
  }

  function stopListening({ transcribe = false } = {}) {
    sendOnStop = transcribe;
    if (vadTimer) {
      clearInterval(vadTimer);
      vadTimer = null;
    }
    if (recorder && recorder.state !== "inactive") {
      try { recorder.stop(); } catch {}
    }
    recActive = false;
    setMicButtonsListening(false);
  }
  window.__jarvisStopListening = () => stopListening({ transcribe: false });

  async function ensureMicStream() {
    if (mediaStream && mediaStream.active) return mediaStream;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone API unavailable over this browser");
    }
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    const src = audioCtx.createMediaStreamSource(mediaStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    return mediaStream;
  }

  function playWakeChime(waking = true) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = audioCtx || new AC();
      const now = ctx.currentTime;
      const freqs = waking ? [523.25, 659.25] : [659.25, 440];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, now + idx * 0.09);
        gain.gain.setValueAtTime(0.08, now + idx * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.09);
        osc.stop(now + idx * 0.09 + 0.15);
      });
    } catch {}
  }

  function syncStandbyButton() {
    const btn = document.getElementById("liveStandbyBtn");
    if (!btn) return;
    btn.textContent = wakeStandby ? '☀️ Wake Now' : '🌙 Standby ("Hey Sunday")';
    btn.classList.toggle("active", wakeStandby);
  }

  async function uploadForStt(blob) {
    setLiveOrbState(
      wakeStandby ? "listening" : "thinking",
      wakeStandby ? 'Checking wake word...' : "Transcribing..."
    );
    const youEl = document.getElementById("liveYouText");
    const aiEl = document.getElementById("liveAiText");
    try {
      const resp = await fetch("/api/stt", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": blob.type || "audio/webm",
        },
        body: blob,
      });
      const data = await resp.json();
      const raw = String(data?.text || "").trim();
      const wakeRe = /\b(hey|hi|ok|okay|yo|hello)[\s,]*(sun[\s-]?day|sanday|sunde|sundae|son[\s-]?day)\b/i;
      const byeRe = /\b(bye|by|buy|goodbye|good\s*bye|sleep|go to sleep|standby|stop listening|shut up)[\s,]*(sun[\s-]?day|sanday|sunde|sundae|son[\s-]?day|service)?\b/i;

      if (wakeStandby) {
        if (raw && wakeRe.test(raw) && !byeRe.test(raw)) {
          wakeStandby = false;
          scheduleAutoStandby();
          syncStandbyButton();
          playWakeChime(true);
          const afterWake = raw
            .replace(/^.*?\b(sun[\s-]?day|sanday|sunde|sundae|son[\s-]?day)\b[,:\s.?!-]*/i, "")
            .trim();
          if (youEl) youEl.textContent = `Wake heard: "${raw}"`;
          if (afterWake.replace(/[.?!]/g, "").trim().length > 2) {
            await sendPrompt(afterWake);
            return;
          }
          if (aiEl) aiEl.textContent = "Active session started. Say 'Bye Sunday' anytime to sleep.";
          speakQuick("Yes, listening.");
          if (handsFree && !isSpeaking) setTimeout(startListening, 900);
          return;
        }
        if (youEl && raw) {
          youEl.textContent = `Standby ignored: "${raw}" (say "Hey Sunday")`;
        }
        setLiveOrbState("listening", 'Standby · Say "Hey Sunday"');
        if (handsFree && !isSpeaking) startListening();
        return;
      }

      if (
        raw &&
        byeRe.test(raw) &&
        /\b(sun[\s-]?day|sanday|sunde|sundae|son[\s-]?day|service|go to sleep|standby|stop listening|shut up)\b/i.test(raw)
      ) {
        wakeStandby = true;
        interruptSpeaking();
        syncStandbyButton();
        playWakeChime(false);
        speakQuick("Standing by.");
        if (youEl) youEl.textContent = `Sleeping: "${raw}"`;
        if (aiEl) aiEl.textContent = 'Standby · Silent until you say "Hey Sunday".';
        setLiveOrbState("listening", 'Standby · Say "Hey Sunday"');
        const waitForByeTts = () => {
          if (!handsFree || isSpeaking) return;
          if ("speechSynthesis" in window && window.speechSynthesis.speaking) {
            setTimeout(waitForByeTts, 250);
            return;
          }
          startListening();
        };
        setTimeout(waitForByeTts, 900);
        return;
      }

      const cleaned = raw.replace(/^(hey|hi|ok|okay)?\s*(sun[\s-]?day|sanday|sunde|sundae|son[\s-]?day)[,:\s]*/i, "").trim();
      if (cleaned) {
        scheduleAutoStandby();
        if (youEl) youEl.textContent = `You: "${cleaned}"`;
        await sendPrompt(cleaned);
        return;
      }
    } catch {}
    setLiveOrbState(
      "listening",
      wakeStandby
        ? 'Standby · Say "Hey Sunday"'
        : handsFree
        ? 'Active · Say "Bye Sunday" to sleep'
        : "Tap orb to talk"
    );
    if (handsFree && !isSpeaking) startListening();
  }

  async function startListening() {
    if (recActive || isSpeaking) return;
    unlockAudio();
    recActive = true;
    setMicButtonsListening(true);
    setLiveOrbState(
      "listening",
      wakeStandby ? 'Standby · Say "Hey Sunday"' : 'Listening... ("Bye Sunday" to sleep)'
    );
    try {
      const stream = await ensureMicStream();
      if (audioCtx && audioCtx.state === "suspended") {
        await audioCtx.resume().catch(() => {});
      }
      const chunks = [];
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      let heardSpeech = false;
      const startedAt = Date.now();
      let lastSpeechAt = startedAt;
      sendOnStop = true;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        recActive = false;
        setMicButtonsListening(false);
        const shouldSend = sendOnStop && heardSpeech && chunks.length > 0;
        const blob = new Blob(chunks, { type: recorder?.mimeType || "audio/webm" });
        if (shouldSend && blob.size > 2400) {
          uploadForStt(blob);
        } else if (handsFree && !isSpeaking) {
          setTimeout(startListening, 150);
        }
      };

      recorder.start(250);
      const samples = new Uint8Array(analyser.fftSize);
      vadTimer = setInterval(() => {
        if (!analyser || !recActive) return;
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          const v = (samples[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / samples.length);
        const now = Date.now();
        if (rms > 0.018) {
          if (!heardSpeech) {
            heardSpeech = true;
            const youEl = document.getElementById("liveYouText");
            if (youEl) youEl.textContent = "Hearing your voice... (pause 1s when done)";
          }
          lastSpeechAt = now;
        }
        if (heardSpeech && now - lastSpeechAt > 750) {
          stopListening({ transcribe: true });
        } else if (heardSpeech && now - startedAt > 9500) {
          stopListening({ transcribe: true });
        } else if (!heardSpeech && now - startedAt > 7000) {
          stopListening({ transcribe: false });
        }
      }, 90);
    } catch (err) {
      recActive = false;
      setMicButtonsListening(false);
      handsFree = false;
      syncJarvisButtons();
      setLiveOrbState("listening", `Mic error: ${err.message}`);
      const youEl = document.getElementById("liveYouText");
      if (youEl) {
        youEl.textContent = "Allow Microphone permission in Chrome address bar, or type below.";
      }
    }
  }
  window.__jarvisStartListening = startListening;

  let liveWs = null;
  let liveMicProc = null;
  let liveMicSource = null;
  let livePlayCtx = null;
  let livePlayCursor = 0;
  let liveActiveSources = [];
  let liveAiBuffer = "";

  function stopLivePlayback() {
    for (const s of liveActiveSources) {
      try { s.stop(); } catch {}
    }
    liveActiveSources = [];
    if (livePlayCtx) livePlayCursor = livePlayCtx.currentTime;
  }

  function playLivePcm24k(base64Pcm, rate = 24000) {
    try {
      if (!livePlayCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        livePlayCtx = new Ctx({ sampleRate: rate });
        livePlayCursor = livePlayCtx.currentTime;
      }
      if (livePlayCtx.state === "suspended") livePlayCtx.resume().catch(() => {});
      const bin = atob(base64Pcm);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const i16 = new Int16Array(bytes.buffer);
      const f32 = new Float32Array(i16.length);
      for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
      const buf = livePlayCtx.createBuffer(1, f32.length, rate);
      buf.getChannelData(0).set(f32);
      const src = livePlayCtx.createBufferSource();
      src.buffer = buf;
      src.connect(livePlayCtx.destination);
      const startAt = Math.max(livePlayCtx.currentTime + 0.02, livePlayCursor);
      src.start(startAt);
      livePlayCursor = startAt + buf.duration;
      liveActiveSources.push(src);
      src.onended = () => {
        liveActiveSources = liveActiveSources.filter((x) => x !== src);
        if (liveActiveSources.length === 0 && liveWs) {
          setLiveOrbState("listening", 'Live · Say "Bye Sunday" to sleep');
        }
      };
    } catch {}
  }

  function stopGeminiLiveCall() {
    if (liveMicProc) {
      try { liveMicProc.disconnect(); } catch {}
      liveMicProc = null;
    }
    if (liveMicSource) {
      try { liveMicSource.disconnect(); } catch {}
      liveMicSource = null;
    }
    if (liveWs) {
      try { liveWs.close(); } catch {}
      liveWs = null;
    }
    stopLivePlayback();
  }

  async function tryStartGeminiLiveCall() {
    if (!handsFree || wakeStandby || liveWs) return false;
    try {
      const status = await fetch("/api/live/status", { headers: authHeaders() }).then((r) => r.json());
      if (!status?.available) return false;
    } catch {
      return false;
    }

    return await new Promise((resolve) => {
      let settled = false;
      const fallbackToClassic = (why) => {
        stopGeminiLiveCall();
        if (!settled) {
          settled = true;
          resolve(false);
        }
        if (handsFree && !wakeStandby) {
          setLiveOrbState("listening", `Classic fallback (${why || "Live unavailable"})`);
          startListening();
        }
      };

      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${location.host}/ws/live?token=${encodeURIComponent(token)}`);
      liveWs = ws;
      setLiveOrbState("listening", "Connecting Gemini Live...");

      ws.onmessage = async (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "ready") {
            if (!settled) {
              settled = true;
              resolve(true);
            }
            liveAiBuffer = "";
            setLiveOrbState("listening", 'Gemini Live · Say "Bye Sunday" to sleep');
            try {
              const stream = await ensureMicStream();
              const Ctx = window.AudioContext || window.webkitAudioContext;
              const capCtx = audioCtx || new Ctx();
              if (capCtx.state === "suspended") await capCtx.resume().catch(() => {});
              liveMicSource = capCtx.createMediaStreamSource(stream);
              liveMicProc = capCtx.createScriptProcessor(4096, 1, 1);
              const inRate = capCtx.sampleRate || 48000;
              liveMicProc.onaudioprocess = (e) => {
                if (!liveWs || liveWs.readyState !== 1 || wakeStandby) return;
                const input = e.inputBuffer.getChannelData(0);
                const ratio = inRate / 16000;
                const outLen = Math.floor(input.length / ratio);
                const pcm = new Int16Array(outLen);
                for (let i = 0; i < outLen; i++) {
                  const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] || 0));
                  pcm[i] = s < 0 ? s * 32768 : s * 32767;
                }
                const bytes = new Uint8Array(pcm.buffer);
                let bin = "";
                for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
                liveWs.send(JSON.stringify({ type: "pcm", data: btoa(bin) }));
              };
              liveMicSource.connect(liveMicProc);
              liveMicProc.connect(capCtx.destination);
            } catch (micErr) {
              fallbackToClassic(micErr.message);
            }
            return;
          }
          if (msg.type === "inputTranscript" && msg.text) {
            const youEl = document.getElementById("liveYouText");
            if (youEl) youEl.textContent = `You: "${msg.text}"`;
          } else if (msg.type === "outputTranscript" && msg.text) {
            liveAiBuffer += msg.text;
            const aiEl = document.getElementById("liveAiText");
            if (aiEl) aiEl.textContent = liveAiBuffer;
          } else if (msg.type === "audio" && msg.pcmBase64) {
            setLiveOrbState("speaking", "Sunday Live speaking...");
            playLivePcm24k(msg.pcmBase64, msg.rate || 24000);
          } else if (msg.type === "interrupted") {
            stopLivePlayback();
            liveAiBuffer = "";
            setLiveOrbState("listening", "Listening...");
          } else if (msg.type === "turnComplete") {
            liveAiBuffer = "";
          } else if (msg.type === "sleepNow") {
            wakeStandby = true;
            syncStandbyButton();
            stopGeminiLiveCall();
            setLiveOrbState("listening", 'Standby · Say "Hey Sunday"');
            if (handsFree) startListening();
          } else if (msg.type === "fallback") {
            fallbackToClassic(msg.reason || "limit");
          }
        } catch {}
      };
      ws.onerror = () => fallbackToClassic("network");
      ws.onclose = () => {
        if (!settled) fallbackToClassic("closed");
      };
    });
  }

  async function setJarvisVoice(enable) {
    unlockAudio();
    handsFree = enable;
    syncJarvisButtons();
    if (handsFree) {
      if (!wakeStandby) {
        const liveOk = await tryStartGeminiLiveCall();
        if (!liveOk && handsFree) startListening();
      } else {
        startListening();
      }
      if ("wakeLock" in navigator) {
        navigator.wakeLock.request("screen").then((wl) => { wakeLock = wl; }).catch(() => {});
      }
    } else {
      stopGeminiLiveCall();
      releaseMicStream();
      if (wakeLock) {
        wakeLock.release().catch(() => {});
        wakeLock = null;
      }
      setLiveOrbState("listening", "Muted");
    }
  }
  const toggleJarvisVoice = () => setJarvisVoice(!handsFree);

  const onManualMicTap = () => {
    if (recActive) {
      stopListening({ transcribe: true });
    } else {
      startListening();
    }
  };
  micBtn.addEventListener("click", onManualMicTap);
  document.getElementById("screenMicBtn")?.addEventListener("click", onManualMicTap);
  document.getElementById("fsMicBtn")?.addEventListener("click", onManualMicTap);
  handsFreeBtn?.addEventListener("click", toggleJarvisVoice);
  headerJarvisBtn?.addEventListener("click", toggleJarvisVoice);
  fsJarvisBtn?.addEventListener("click", toggleJarvisVoice);

  document.getElementById("liveOverlayBtn")?.addEventListener("click", () => {
    document.getElementById("liveOverlay").classList.remove("hidden-box");
    wakeStandby = true;
    syncStandbyButton();
    setJarvisVoice(true);
    startLivePreview();
  });
  document.getElementById("liveStandbyBtn")?.addEventListener("click", () => {
    unlockAudio();
    wakeStandby = !wakeStandby;
    syncStandbyButton();
    if (!handsFree) {
      setJarvisVoice(true);
    } else if (wakeStandby) {
      stopGeminiLiveCall();
      setLiveOrbState("listening", 'Standby · Say "Hey Sunday"');
      const aiEl = document.getElementById("liveAiText");
      if (aiEl) aiEl.textContent = 'Standby mode active. Say "Hey Sunday" to wake.';
      startListening();
    } else {
      const aiEl = document.getElementById("liveAiText");
      if (aiEl) aiEl.textContent = 'Active session resumed. Say "Bye Sunday" to sleep.';
      tryStartGeminiLiveCall().then((liveOk) => {
        if (!liveOk && handsFree && !wakeStandby) {
          setLiveOrbState("listening", 'Active · Say "Bye Sunday" to sleep');
          startListening();
        }
      });
    }
  });
  document.getElementById("liveWatchBtn")?.addEventListener("click", (e) => {
    liveWatchScreen = !liveWatchScreen;
    e.target.textContent = `👁 Screen: ${liveWatchScreen ? "ON" : "OFF"}`;
    startLivePreview();
  });
  document.getElementById("liveTestVoiceBtn")?.addEventListener("click", () => {
    unlockAudio();
    speakText("Sunday voice online. I am ready.");
  });
  document.getElementById("liveOrb")?.addEventListener("click", () => {
    unlockAudio();
    if (wakeStandby) {
      wakeStandby = false;
      syncStandbyButton();
    }
    if (isSpeaking) {
      interruptSpeaking();
      startListening();
    } else if (recActive) {
      stopListening({ transcribe: true });
    } else {
      startListening();
    }
  });
  document.getElementById("liveMuteBtn")?.addEventListener("click", (e) => {
    const next = !handsFree;
    setJarvisVoice(next);
    e.target.textContent = next ? "Mute Mic" : "Unmute Mic";
  });
  document.getElementById("liveToScreenBtn")?.addEventListener("click", () => {
    stopLivePreview();
    document.getElementById("liveOverlay").classList.add("hidden-box");
    document.querySelector('.tab-btn[data-tab="screen"]')?.click();
  });
  document.getElementById("liveCloseBtn")?.addEventListener("click", () => {
    interruptSpeaking();
    stopLivePreview();
    setJarvisVoice(false);
    document.getElementById("liveOverlay").classList.add("hidden-box");
  });
})();

document.getElementById("liveTypeForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  unlockAudio();
  const inp = document.getElementById("liveTypeInput");
  if (!inp?.value.trim()) return;
  const text = inp.value.trim();
  inp.value = "";
  sendPrompt(text);
});

document.getElementById("chatForm")?.addEventListener("submit", () => {
  unlockAudio();
});

const TAP_MODES = ["click", "double", "right", "move", "off"];
const TAP_LABELS = {
  click: "Tap: Click",
  double: "Tap: Double",
  right: "Tap: Right",
  move: "Tap: Hover",
  off: "Tap: Pan Only",
};

document.getElementById("screenRefreshBtn").addEventListener("click", refreshScreen);
document.getElementById("streamToggleBtn").addEventListener("click", (e) => {
  liveStreamEnabled = !liveStreamEnabled;
  e.target.textContent = `Live: ${liveStreamEnabled ? "ON" : "OFF"}`;
  if (liveStreamEnabled) {
    startLiveStream();
  } else {
    stopLiveStream();
  }
});

document.getElementById("gestureModeBtn").addEventListener("click", (e) => {
  const nextIdx = (TAP_MODES.indexOf(tapMode) + 1) % TAP_MODES.length;
  tapMode = TAP_MODES[nextIdx];
  e.target.textContent = TAP_LABELS[tapMode];
});

const QUALITY_MODES = ["crisp", "hd", "fast"];
const QUALITY_LABELS = { crisp: "Crisp", hd: "HD", fast: "Fast" };
let qualityMode = "crisp";

function applyQuality(nextMode) {
  qualityMode = nextMode;
  const label = QUALITY_LABELS[qualityMode];
  document.getElementById("qualityBtn").textContent = label;
  document.getElementById("fsQualityBtn").textContent = label;
  if (screenWs && screenWs.readyState === WebSocket.OPEN) {
    screenWs.send(`quality:${qualityMode}`);
  }
}

function cycleQuality() {
  const next = QUALITY_MODES[(QUALITY_MODES.indexOf(qualityMode) + 1) % QUALITY_MODES.length];
  applyQuality(next);
}

document.getElementById("qualityBtn").addEventListener("click", cycleQuality);
document.getElementById("fsQualityBtn").addEventListener("click", cycleQuality);

let panX = 0;
let panY = 0;
let suppressNextClick = false;

function applyZoom() {
  const img = document.getElementById("screenImg");
  const vp = document.getElementById("screenViewport");
  if (zoomScale <= 1.0) {
    panX = 0;
    panY = 0;
  } else if (vp && img && img.offsetWidth && img.offsetHeight) {
    const maxX = Math.max(30, (img.offsetWidth * zoomScale - vp.clientWidth) / 2 + 40);
    const maxY = Math.max(30, (img.offsetHeight * zoomScale - vp.clientHeight) / 2 + 40);
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  }
  img.style.transform = `translate(${panX}px, ${panY}px) scale(${zoomScale})`;
  if (zoomScale > 1.25 && qualityMode !== "hd") {
    applyQuality("hd");
  } else if (zoomScale <= 1.05 && qualityMode === "hd") {
    applyQuality("crisp");
  }
}

function zoomIn() {
  zoomScale = Math.min(4, zoomScale + 0.4);
  applyZoom();
}

function zoomOut() {
  zoomScale = Math.max(0.5, zoomScale - 0.4);
  applyZoom();
}

function zoomReset() {
  zoomScale = 1;
  panX = 0;
  panY = 0;
  applyZoom();
}

document.getElementById("zoomInBtn").addEventListener("click", zoomIn);
document.getElementById("zoomOutBtn").addEventListener("click", zoomOut);
document.getElementById("zoomResetBtn").addEventListener("click", zoomReset);
document.getElementById("fsZoomInBtn").addEventListener("click", zoomIn);
document.getElementById("fsZoomOutBtn").addEventListener("click", zoomOut);
document.getElementById("fsZoomResetBtn").addEventListener("click", zoomReset);

(() => {
  const vp = document.getElementById("screenViewport");
  if (!vp) return;
  let lastDist = 0;
  let lastMidX = 0;
  let lastMidY = 0;
  let singleStartX = 0;
  let singleStartY = 0;
  let singleLastX = 0;
  let singleLastY = 0;
  let dragged = false;
  let wasMulti = false;

  const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

  vp.addEventListener("touchstart", (e) => {
    if (e.target.closest(".fs-floating")) return;
    if (e.touches.length === 2) {
      e.preventDefault();
      wasMulti = true;
      lastDist = dist(e.touches[0], e.touches[1]);
      lastMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      lastMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      dragged = true;
    } else if (e.touches.length === 1) {
      wasMulti = false;
      singleStartX = singleLastX = e.touches[0].clientX;
      singleStartY = singleLastY = e.touches[0].clientY;
      dragged = false;
    }
  }, { passive: false });

  vp.addEventListener("touchmove", (e) => {
    if (e.target.closest(".fs-floating")) return;
    if (e.touches.length === 2) {
      e.preventDefault();
      wasMulti = true;
      const newDist = dist(e.touches[0], e.touches[1]);
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      if (lastDist > 10) {
        const factor = Math.max(0.8, Math.min(1.25, newDist / lastDist));
        zoomScale = Math.max(0.6, Math.min(4, zoomScale * factor));
      }
      panX += midX - lastMidX;
      panY += midY - lastMidY;
      lastDist = newDist;
      lastMidX = midX;
      lastMidY = midY;
      dragged = true;
      applyZoom();
    } else if (e.touches.length === 1 && !wasMulti) {
      const t = e.touches[0];
      const dx = t.clientX - singleLastX;
      const dy = t.clientY - singleLastY;
      singleLastX = t.clientX;
      singleLastY = t.clientY;
      if (Math.hypot(t.clientX - singleStartX, t.clientY - singleStartY) > 8) {
        dragged = true;
        e.preventDefault();
        panX += dx;
        panY += dy;
        applyZoom();
      }
    }
  }, { passive: false });

  vp.addEventListener("touchend", (e) => {
    if (e.target.closest(".fs-floating")) return;
    if (e.touches.length < 2) lastDist = 0;
    if (e.touches.length === 1) {
      singleStartX = singleLastX = e.touches[0].clientX;
      singleStartY = singleLastY = e.touches[0].clientY;
    }
    if (e.touches.length === 0) {
      wasMulti = false;
    }
    if (dragged) {
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 120);
    }
  });
})();

function showTapDot(clientX, clientY) {
  const dot = document.createElement("div");
  dot.className = "tap-dot";
  dot.style.left = `${clientX}px`;
  dot.style.top = `${clientY}px`;
  document.body.appendChild(dot);
  setTimeout(() => dot.remove(), 350);
}

let areaAskMode = false;
let areaDragStart = null;
const areaBtn = document.getElementById("areaAskBtn");
areaBtn?.addEventListener("click", () => {
  areaAskMode = !areaAskMode;
  areaBtn.classList.toggle("active", areaAskMode);
  areaBtn.textContent = areaAskMode ? "🎯 Drag Area..." : "🎯 Area Ask";
});

const screenImgEl = document.getElementById("screenImg");
screenImgEl.addEventListener("pointerdown", (e) => {
  if (!areaAskMode) return;
  const rect = screenImgEl.getBoundingClientRect();
  areaDragStart = {
    x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
  };
  e.preventDefault();
});

screenImgEl.addEventListener("pointerup", async (e) => {
  if (!areaAskMode || !areaDragStart) return;
  const rect = screenImgEl.getBoundingClientRect();
  const endX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const endY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  const x = Math.min(areaDragStart.x, endX);
  const y = Math.min(areaDragStart.y, endY);
  const w = Math.max(0.06, Math.abs(endX - areaDragStart.x));
  const h = Math.max(0.06, Math.abs(endY - areaDragStart.y));
  areaDragStart = null;
  areaAskMode = false;
  if (areaBtn) {
    areaBtn.classList.remove("active");
    areaBtn.textContent = "🎯 Area Ask";
  }
  const q = window.prompt("Ask Sunday about this screen area:", "Explain what is in this area and what to do next.") || "";
  if (!q.trim()) return;
  const statusEl = document.getElementById("screenStatus");
  if (statusEl) statusEl.textContent = "Sunday inspecting selected area...";
  const res = await api("/api/screen/area-ask", {
    method: "POST",
    body: JSON.stringify({ x, y, w, h, prompt: q.trim() }),
  });
  if (statusEl) statusEl.textContent = res.reply || res.error || "Done.";
});

screenImgEl.addEventListener("click", async (e) => {
  if (areaAskMode || tapMode === "off" || suppressNextClick) return;
  showTapDot(e.clientX, e.clientY);
  const rect = e.target.getBoundingClientRect();
  const normX = (e.clientX - rect.left) / rect.width;
  const normY = (e.clientY - rect.top) / rect.height;
  const statusEl = document.getElementById("screenStatus");
  const res = await api("/api/screen/input", {
    method: "POST",
    body: JSON.stringify({ type: tapMode, normX, normY }),
  });
  statusEl.textContent = res.ok
    ? `Sent ${tapMode} at (${Math.round(normX * 100)}%, ${Math.round(normY * 100)}%)`
    : `Control failed: ${res.error || "check Accessibility"}`;
  setTimeout(refreshScreen, 250);
});

document.querySelectorAll(".special-key").forEach((btn) => {
  btn.addEventListener("click", async () => {
    await api("/api/screen/input", {
      method: "POST",
      body: JSON.stringify({ type: "special", specialKey: btn.dataset.key }),
    });
    setTimeout(refreshScreen, 250);
  });
});

async function enterFullscreen() {
  document.body.classList.add("screen-fullscreen");
  try {
    await document.documentElement.requestFullscreen?.();
  } catch {}
}

async function exitFullscreen() {
  document.body.classList.remove("screen-fullscreen");
  if (document.fullscreenElement) {
    try {
      await document.exitFullscreen?.();
    } catch {}
  }
}

document.getElementById("fullscreenBtn").addEventListener("click", enterFullscreen);
document.getElementById("exitFullscreenBtn").addEventListener("click", exitFullscreen);
document.getElementById("toggleFsPadBtn").addEventListener("click", (e) => {
  const hidden = document.body.classList.toggle("hide-pad");
  e.target.textContent = hidden ? "Pad: OFF" : "Pad: ON";
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) {
    document.body.classList.remove("screen-fullscreen");
  }
});

document.getElementById("dockBtn").addEventListener("click", async () => {
  await api("/api/screen/input", {
    method: "POST",
    body: JSON.stringify({ type: "move", normX: 0.5, normY: 0.999 }),
  });
  document.getElementById("screenStatus").textContent = "Hovered bottom edge to reveal Mac Dock.";
  setTimeout(refreshScreen, 350);
});

(() => {
  const pad = document.getElementById("trackpad");
  if (!pad) return;
  let lastX = 0;
  let lastY = 0;
  let startX = 0;
  let startY = 0;
  let accDx = 0;
  let accDy = 0;
  let maxTouches = 0;
  let moved = false;
  let lastSent = 0;
  let gestureFired = false;

  function flushMove() {
    if (Math.abs(accDx) < 0.3 && Math.abs(accDy) < 0.3) return;
    const rawDx = accDx;
    const rawDy = accDy;
    accDx = 0;
    accDy = 0;
    const mag = Math.hypot(rawDx, rawDy);
    const gain = 3.8 + Math.min(3.5, mag * 0.08);
    sendInputFast({
      type: "move_delta",
      dx: rawDx * gain,
      dy: rawDy * gain,
    });
  }

  pad.addEventListener("touchstart", (e) => {
    e.preventDefault();
    ensureInputWs();
    maxTouches = Math.max(maxTouches, e.touches.length);
    const t = e.touches[0];
    lastX = startX = t.clientX;
    lastY = startY = t.clientY;
    accDx = 0;
    accDy = 0;
    moved = false;
    gestureFired = false;
  }, { passive: false });

  pad.addEventListener("touchmove", (e) => {
    e.preventDefault();
    maxTouches = Math.max(maxTouches, e.touches.length);
    const t = e.touches[0];
    const dx = t.clientX - lastX;
    const dy = t.clientY - lastY;
    lastX = t.clientX;
    lastY = t.clientY;
    accDx += dx;
    accDy += dy;
    if (Math.hypot(t.clientX - startX, t.clientY - startY) > 6) moved = true;

    const now = Date.now();
    if (e.touches.length === 1 && maxTouches === 1) {
      if (now - lastSent >= 28) {
        lastSent = now;
        flushMove();
      }
    } else if (e.touches.length === 2 && maxTouches === 2) {
      if (now - lastSent >= 55 && (Math.abs(accDx) > 3 || Math.abs(accDy) > 3)) {
        lastSent = now;
        const sy = accDy;
        const sx = accDx;
        accDx = 0;
        accDy = 0;
        sendInputFast({
          type: "scroll",
          deltaY: sy > 3 ? -1 : sy < -3 ? 1 : 0,
          deltaX: sx > 3 ? -1 : sx < -3 ? 1 : 0,
        });
      }
    } else if (e.touches.length >= 3 && !gestureFired) {
      const totalDx = t.clientX - startX;
      const totalDy = t.clientY - startY;
      if (Math.abs(totalDx) > 35 || Math.abs(totalDy) > 35) {
        gestureFired = true;
        let specialKey = "MissionControl";
        if (Math.abs(totalDx) > Math.abs(totalDy)) {
          specialKey = totalDx < 0 ? "SpaceRight" : "SpaceLeft";
        } else {
          specialKey = totalDy < 0 ? "MissionControl" : "AppExpose";
        }
        sendInputFast({ type: "special", specialKey });
        document.getElementById("screenStatus").textContent = `3-finger gesture: ${specialKey}`;
        setTimeout(refreshScreen, 350);
      }
    }
  }, { passive: false });

  pad.addEventListener("touchend", (e) => {
    e.preventDefault();
    if (e.touches.length === 0) {
      if (moved && maxTouches === 1) {
        flushMove();
      } else if (!moved && maxTouches === 1) {
        sendInputFast({ type: "click_here" });
        setTimeout(refreshScreen, 250);
      }
      accDx = 0;
      accDy = 0;
      maxTouches = 0;
    }
  }, { passive: false });
})();

document.querySelectorAll(".mac-act").forEach((btn) => {
  btn.addEventListener("click", async () => {
    await api("/api/mac/action", {
      method: "POST",
      body: JSON.stringify({ command: btn.dataset.cmd }),
    });
    setTimeout(refreshScreen, 400);
  });
});

document.getElementById("remoteTypeBtn").addEventListener("click", async () => {
  const inp = document.getElementById("remoteTypeInput");
  if (!inp.value) return;
  await api("/api/screen/input", {
    method: "POST",
    body: JSON.stringify({ type: "key", text: inp.value }),
  });
  inp.value = "";
  setTimeout(refreshScreen, 350);
});

function toggleKbDrawer(forceOpen) {
  const drawer = document.getElementById("kbDrawer");
  const isOpen = forceOpen !== undefined ? forceOpen : !drawer.classList.contains("open");
  drawer.classList.toggle("open", isOpen);
  if (isOpen) {
    setTimeout(() => document.getElementById("kbInput")?.focus(), 50);
  }
}

document.getElementById("kbToggleBtn").addEventListener("click", () => toggleKbDrawer());
document.getElementById("fsKbToggleBtn").addEventListener("click", () => toggleKbDrawer());
document.getElementById("kbCloseBtn").addEventListener("click", () => toggleKbDrawer(false));

document.getElementById("kbForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = document.getElementById("kbInput");
  const text = inp.value;
  if (!text) return;
  await api("/api/screen/input", {
    method: "POST",
    body: JSON.stringify({ type: "key", text }),
  });
  inp.value = "";
  setTimeout(refreshScreen, 250);
});

document.getElementById("vaultSearchBtn").addEventListener("click", async () => {
  const q = document.getElementById("vaultSearchInput").value.trim();
  const data = await api(`/api/vault/search?q=${encodeURIComponent(q)}`);
  const box = document.getElementById("vaultResults");
  box.innerHTML =
    data.results
      .map((r) => `<div><strong>${r.file}</strong><br/><small>${r.preview}</small></div>`)
      .join("<hr/>") || "No matching notes.";
});

document.getElementById("syncBookmarksBtn").addEventListener("click", async () => {
  const res = await api("/api/vault/sync-chrome", { method: "POST" });
  document.getElementById("vaultResults").textContent = res.ok
    ? `Synced ${res.count} Chrome bookmarks to ${res.outPath}`
    : res.reason;
  refreshState();
});

document.getElementById("scanLaptopBtn").addEventListener("click", async () => {
  const res = await api("/api/laptop/scan", { method: "POST" });
  document.getElementById("vaultResults").textContent =
    `Learned Mac: ${res.arch}, ${res.totalRamGb} GB RAM, ${res.diskFreeGb ?? "?"} GB free, ${res.installedApps.length} apps, CLIs: ${res.installedClis.join(", ")}`;
  refreshState();
});

document.getElementById("saveAiKeysBtn")?.addEventListener("click", async () => {
  const geminiEl = document.getElementById("geminiKeyInput");
  const groqEl = document.getElementById("groqKeyInput");
  const orEl = document.getElementById("openrouterKeyInput");
  const omniEl = document.getElementById("omniKeyInput");
  const statusEl = document.getElementById("aiKeyStatus");

  const payload = {};
  if (geminiEl?.value.trim()) payload.gemini = geminiEl.value.trim();
  if (groqEl?.value.trim()) payload.groq = groqEl.value.trim();
  if (orEl?.value.trim()) payload.openrouter = orEl.value.trim();
  if (omniEl?.value.trim()) payload.omniroute = omniEl.value.trim();

  if (Object.keys(payload).length === 0) {
    statusEl.textContent = "Paste at least one API key first.";
    return;
  }
  const res = await api("/api/config/ai-keys", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (geminiEl) geminiEl.value = "";
  if (groqEl) groqEl.value = "";
  if (orEl) orEl.value = "";
  if (omniEl) omniEl.value = "";
  statusEl.textContent = res.ok
    ? `Saved! Active AI Brain chain: ${(res.activeChain || []).join(" -> ")}`
    : "Failed to save AI keys.";
});

document.getElementById("checkMobileLinkBtn").addEventListener("click", async () => {
  const box = document.getElementById("mobileLinkBox");
  const info = await api("/api/mobile-info");
  if (!info.tailscaleLoggedIn) {
    box.textContent = "Tailscale is logged out. Finish `tailscale up` in Terminal, then run `sudo tailscale serve --bg 8787`.";
    return;
  }
  box.innerHTML = `Tailscale connected (${info.tailscaleIp}).<br/>Open on Samsung M35 Chrome (after running <code>sudo tailscale serve --bg 8787</code>):<br/><a href="${info.httpsUrl}" target="_blank" style="color:#4f8cff;word-break:break-all;">${info.httpsUrl}</a>`;
});

async function loadIntelTasks() {
  const el = document.getElementById("intelTasksList");
  if (!el) return;
  try {
    const res = await api("/api/tasks/intel?status=open");
    const list = res.tasks || [];
    if (list.length === 0) {
      el.textContent = "No open tasks or deadlines detected right now.";
      return;
    }
    el.innerHTML = list
      .map((t) => {
        const badge =
          t.chatType === "whatsapp_group"
            ? "WA Group"
            : t.chatType === "whatsapp_personal"
            ? "WA Personal"
            : "Gmail";
        return `<div class="approval-item" style="margin:8px 0;">
          <div><strong>[${badge}] ${escapeHtml(t.senderOrGroup)}</strong> · <small>Due: ${escapeHtml(t.deadline || "unspecified")}</small></div>
          <div style="margin:4px 0;">${escapeHtml(t.task)}</div>
          <div class="row">
            <button class="btn secondary intel-done" data-id="${t.id}">Done</button>
            <button class="btn secondary intel-dismiss" data-id="${t.id}">Dismiss</button>
            <button class="btn intel-ask" data-task="${escapeHtml(t.task)}">Ask Jarvis</button>
          </div>
        </div>`;
      })
      .join("");
    el.querySelectorAll(".intel-done").forEach((btn) =>
      btn.addEventListener("click", async () => {
        await api(`/api/tasks/intel/${btn.dataset.id}/status`, {
          method: "POST",
          body: JSON.stringify({ status: "done" }),
        });
        loadIntelTasks();
      })
    );
    el.querySelectorAll(".intel-dismiss").forEach((btn) =>
      btn.addEventListener("click", async () => {
        await api(`/api/tasks/intel/${btn.dataset.id}/status`, {
          method: "POST",
          body: JSON.stringify({ status: "dismissed" }),
        });
        loadIntelTasks();
      })
    );
    el.querySelectorAll(".intel-ask").forEach((btn) =>
      btn.addEventListener("click", () => {
        const input = document.getElementById("promptInput");
        if (input) {
          input.value = `Help me with this task: ${btn.dataset.task}`;
          document.querySelector('[data-tab="chat"]')?.click();
          input.focus();
        }
      })
    );
  } catch {}
}

document.getElementById("scanIntelTasksBtn")?.addEventListener("click", async () => {
  const el = document.getElementById("intelTasksList");
  if (el) el.textContent = "Scanning WhatsApp & Gmail...";
  await api("/api/tasks/intel/scan", { method: "POST", body: JSON.stringify({ includeGmail: true }) });
  loadIntelTasks();
});

if (!token) {
  promptForToken();
} else {
  refreshState();
  loadIntelTasks();
}
