#!/usr/bin/env python3
"""24/7 Screen-OFF Samsung M35 Background Wake-Word & Voice Session Daemon.

Runs inside Android Termux + Termux:API (uses termux-wake-lock so Android
keeps listening even when the phone screen is OFF and locked).
State machine:
  STANDBY -> hears "Hey Jarvis" -> ACTIVE SESSION -> hears "Bye Jarvis" -> STANDBY
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

WAKE_PATTERN = re.compile(
    r"\b(?:hey|hi|ok|okay|yo|hello)?[\s,]*(?:jarv[iea]s|jervis|darvis|jarbus)\b", re.I
)
BYE_PATTERN = re.compile(
    r"\b(?:bye|by|buy|goodbye|good\s*bye|sleep|go to sleep|standby|stop listening|shut up)[\s,]*(?:jarv[iea]s|jervis|darby|jeremy|service)?\b",
    re.I,
)


class WakeSessionState:
    """State machine managing Standby ('Hey Jarvis') vs Active Session ('Bye Jarvis')."""

    def __init__(self) -> None:
        self.active: bool = False

    def handle_transcript(self, raw_text: str) -> tuple[str, str]:
        """Classify a transcript into (action, payload).

        Actions: 'ignore', 'wake_only', 'bye', 'prompt'.
        """
        raw = (raw_text or "").strip()
        if not raw:
            return ("ignore", "")

        if not self.active:
            if not WAKE_PATTERN.search(raw) or BYE_PATTERN.search(raw):
                return ("ignore", "")
            self.active = True
            tail = re.sub(
                r"^.*?\b(?:jarv[iea]s|jervis|darvis|jarbus)\b[,:\s.?!-]*",
                "",
                raw,
                flags=re.I,
            ).strip()
            if len(re.sub(r"[.?!\s]+", "", tail)) > 2:
                return ("prompt", tail)
            return ("wake_only", "")

        has_sleep_phrase = bool(BYE_PATTERN.search(raw))
        is_short_bye = bool(
            re.match(
                r"^\s*(?:bye|by|buy|goodbye|good\s*bye|sleep|go to sleep|standby|stop listening|shut up)\b[,.!\s]*(?:jarv[iea]s|jervis|darby|jeremy|service)?[.!\s]*$",
                raw,
                re.I,
            )
        )
        mentions_sleep_keyword = bool(
            re.search(
                r"\b(?:jarv[iea]s|jervis|darby|jeremy|service|go to sleep|standby|stop listening|shut up)\b",
                raw,
                re.I,
            )
        )
        if is_short_bye or (has_sleep_phrase and mentions_sleep_keyword):
            self.active = False
            return ("bye", "")

        cleaned = re.sub(
            r"^(?:hey|hi|ok|okay)?\s*(?:jarv[iea]s|jervis|darvis)[,:\s]*",
            "",
            raw,
            flags=re.I,
        ).strip()
        if not cleaned:
            return ("ignore", "")
        return ("prompt", cleaned)


def post_binary(url: str, token: str, payload: bytes, content_type: str) -> dict:
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": content_type,
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def post_json(url: str, token: str, obj: dict) -> tuple[bytes, str]:
    body = json.dumps(obj).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        ctype = resp.headers.get("Content-Type", "")
        return resp.read(), ctype


def speak_on_phone(hub_url: str, token: str, text: str) -> None:
    if not text.strip():
        return
    try:
        wav_bytes, _ = post_json(
            f"{hub_url}/api/tts",
            token,
            {"text": text[:600], "voice": "am_fenrir"},
        )
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp.write(wav_bytes)
            tmp_path = tmp.name
        try:
            subprocess.run(["termux-media-player", "play", tmp_path], check=False)
            # Wait proportionally to WAV size + 0.8s anti-echo cooldown
            est_secs = max(1.2, len(wav_bytes) / 48000.0 + 0.8)
            time.sleep(min(est_secs, 20.0))
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    except Exception as exc:
        print(f"[TTS error] {exc}", flush=True)


def record_clip(clip_path: Path, duration_sec: float) -> bytes:
    if clip_path.exists():
        clip_path.unlink()
    subprocess.run(
        ["termux-microphone-record", "-f", str(clip_path), "-l", str(int(duration_sec)), "-e", "aac"],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    time.sleep(duration_sec + 0.25)
    subprocess.run(
        ["termux-microphone-record", "-q"],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    time.sleep(0.2)
    if not clip_path.exists():
        return b""
    return clip_path.read_bytes()


def resolve_hub_url(current_url: str, feed_url: str) -> str:
    """Fetch the latest public tunnel URL from JARVIS_HUB_URL_FEED (with cache-buster)."""
    feed = (feed_url or "").strip()
    if not feed:
        return current_url
    sep = "&" if "?" in feed else "?"
    try:
        req = urllib.request.Request(
            f"{feed}{sep}t={int(time.time())}",
            headers={"Cache-Control": "no-cache", "User-Agent": "Jarvis-Termux/1.0"},
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            candidate = resp.read().decode("utf-8").strip().rstrip("/")
            if candidate.startswith("https://"):
                return candidate
    except Exception as exc:
        print(f"[URL feed refresh failed] {exc}", flush=True)
    return current_url


def main() -> int:
    hub_url = os.environ.get("JARVIS_HUB_URL", "").rstrip("/")
    feed_url = os.environ.get("JARVIS_HUB_URL_FEED", "").strip()
    token = os.environ.get("JARVIS_HUB_TOKEN", "").strip()
    if feed_url:
        hub_url = resolve_hub_url(hub_url, feed_url)
    if not hub_url or not token:
        raise SystemExit("Set JARVIS_HUB_URL (or JARVIS_HUB_URL_FEED) and JARVIS_HUB_TOKEN first.")

    subprocess.run(["termux-wake-lock"], check=False)
    print(f"JARVIS 24/7 Screen-OFF daemon connected to {hub_url}", flush=True)
    print('Standby mode active. Say "Hey Jarvis" to start, "Bye Jarvis" to sleep.', flush=True)

    state = WakeSessionState()
    clip_path = Path(tempfile.gettempdir()) / "jarvis_termux_clip.m4a"
    consecutive_net_errors = 0

    try:
        while True:
            dur = 5 if state.active else 2.5
            audio = record_clip(clip_path, dur)
            if len(audio) < 1200:
                continue

            text = ""
            groq_key = os.environ.get("JARVIS_GROQ_KEY", "").strip()
            try:
                stt = post_binary(f"{hub_url}/api/stt", token, audio, "audio/mp4")
                text = str(stt.get("text") or "").strip()
                consecutive_net_errors = 0
            except Exception as exc:
                print(f"[STT error] {exc}", flush=True)
                consecutive_net_errors += 1
                if feed_url and consecutive_net_errors >= 2:
                    new_url = resolve_hub_url(hub_url, feed_url)
                    if new_url != hub_url:
                        hub_url = new_url
                        print(f"[Auto-reconnected] {hub_url}", flush=True)
                        consecutive_net_errors = 0
                if groq_key:
                    try:
                        out = subprocess.check_output(
                            [
                                "curl", "-fsS", "--max-time", "10",
                                "-H", f"Authorization: Bearer {groq_key}",
                                "-F", f"file=@{clip_path}",
                                "-F", "model=whisper-large-v3-turbo",
                                "-F", "language=en",
                                "-F", "prompt=Hey Jarvis, Bye Jarvis, Uday",
                                "https://api.groq.com/openai/v1/audio/transcriptions",
                            ],
                            stderr=subprocess.DEVNULL,
                        ).decode("utf-8", errors="ignore")
                        text = str(json.loads(out).get("text") or "").strip()
                    except Exception:
                        pass
                if not text:
                    w_bin = Path.home() / "bin" / "whisper-cli"
                    w_mod = Path.home() / "models" / "ggml-small.en-q5_1.bin"
                    if w_bin.exists() and w_mod.exists():
                        wav_tmp = Path(tempfile.gettempdir()) / "jarvis_termux_clip.wav"
                        try:
                            subprocess.run(
                                ["ffmpeg", "-y", "-i", str(clip_path), "-ar", "16000", "-ac", "1", str(wav_tmp)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8, check=False,
                            )
                            if wav_tmp.exists():
                                text = subprocess.check_output(
                                    [str(w_bin), "-m", str(w_mod), "--no-timestamps", "-nt", "-f", str(wav_tmp)],
                                    stderr=subprocess.DEVNULL, timeout=15,
                                ).decode("utf-8", errors="ignore").strip()
                        except Exception:
                            pass
                if not text:
                    time.sleep(1.0)
                    continue

            action, payload = state.handle_transcript(text)
            if action == "ignore":
                continue
            if action == "wake_only":
                print('[WAKE] "Hey Jarvis" detected -> Active session started', flush=True)
                speak_on_phone(hub_url, token, "Yes Uday.")
                continue
            if action == "bye":
                print('[SLEEP] "Bye Jarvis" detected -> Silent Standby until "Hey Jarvis"', flush=True)
                subprocess.run(["termux-media-player", "stop"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                continue

            print(f"[YOU] {payload}", flush=True)
            try:
                raw, _ = post_json(
                    f"{hub_url}/api/chat",
                    token,
                    {"prompt": payload, "seeScreen": True},
                )
                chat = json.loads(raw.decode("utf-8"))
                if chat.get("sleepNow"):
                    state.active = False
                    print('[SLEEP] Server wake-gate -> Silent Standby until "Hey Jarvis"', flush=True)
                    continue
                reply = str(chat.get("message", {}).get("text") or "").strip()
                print(f"[JARVIS] {reply}", flush=True)
                if chat.get("shouldSpeak", True) and reply:
                    speak_on_phone(hub_url, token, reply)
            except Exception as exc:
                print(f"[Mac Hub offline, using phone AI] {exc}", flush=True)
                reply = ""
                if groq_key:
                    try:
                        g_raw, _ = post_json(
                            "https://api.groq.com/openai/v1/chat/completions",
                            groq_key,
                            {
                                "model": "openai/gpt-oss-120b",
                                "messages": [{"role": "user", "content": f"You are Jarvis, Uday's AI assistant. Reply concisely in 2 sentences:\n{payload}"}],
                                "max_tokens": 200,
                            },
                        )
                        reply = str(json.loads(g_raw.decode("utf-8"))["choices"][0]["message"]["content"] or "").strip()
                    except Exception:
                        pass
                l_bin = Path.home() / "bin" / "llama-cli"
                l_mod = Path.home() / "models" / "qwen2.5-1.5b-instruct-q4_k_m.gguf"
                if not reply and l_bin.exists() and l_mod.exists():
                    try:
                        reply = subprocess.check_output(
                            [str(l_bin), "-m", str(l_mod), "-n", "120", "--no-display-prompt", "-p", f"Answer concisely in 2 sentences: {payload}"],
                            stderr=subprocess.DEVNULL, timeout=30,
                        ).decode("utf-8", errors="ignore").strip()
                    except Exception:
                        pass
                if reply:
                    print(f"[JARVIS-PHONE] {reply}", flush=True)
                    subprocess.run(["termux-tts-speak", reply], check=False)
    finally:
        subprocess.run(["termux-wake-unlock"], check=False)


if __name__ == "__main__":
    raise SystemExit(main())
