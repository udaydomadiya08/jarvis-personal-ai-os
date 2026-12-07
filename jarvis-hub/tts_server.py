#!/usr/bin/env python3
"""Lightweight local Kokoro ONNX TTS + Faster-Whisper STT server.

Loads Kokoro (default 'am_fenrir') and WhisperModel ('tiny.en', int8) once at
startup so jarvis-hub gets fast neural TTS and reliable cross-browser STT.
"""

from __future__ import annotations

import io
import json
import os
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import soundfile as sf
from faster_whisper import WhisperModel
from kokoro_onnx import Kokoro

MODEL_DIR = Path(
    os.environ.get("JARVIS_KOKORO_DIR", Path.home() / ".jarvis" / "models" / "kokoro")
)
MODEL_PATH = MODEL_DIR / "kokoro-v1.0.int8.onnx"
VOICES_PATH = MODEL_DIR / "voices-v1.0.bin"
DEFAULT_VOICE = os.environ.get("JARVIS_TTS_VOICE", "am_fenrir")
STT_MODEL_NAME = os.environ.get("JARVIS_STT_MODEL", "base.en")
HOST = os.environ.get("JARVIS_TTS_HOST", "127.0.0.1")
PORT = int(os.environ.get("JARVIS_TTS_PORT", "8788"))

kokoro = Kokoro(str(MODEL_PATH), str(VOICES_PATH))
whisper_model = WhisperModel(STT_MODEL_NAME, device="cpu", compute_type="int8")


def synthesize_wav(text: str, voice: str = DEFAULT_VOICE, speed: float = 1.0) -> bytes:
    """Synthesize speech to WAV bytes using Kokoro ONNX."""
    samples, sample_rate = kokoro.create(
        text.strip(),
        voice=voice,
        speed=speed,
        lang="en-us",
    )
    buf = io.BytesIO()
    sf.write(buf, samples, sample_rate, format="WAV")
    return buf.getvalue()


def transcribe_audio(audio_bytes: bytes, suffix: str = ".webm") -> str:
    """Transcribe browser audio bytes (webm/ogg/wav) using Faster-Whisper."""
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=True) as tmp:
        tmp.write(audio_bytes)
        tmp.flush()
        segments, _ = whisper_model.transcribe(
            tmp.name,
            beam_size=2,
            vad_filter=True,
            no_speech_threshold=0.6,
            condition_on_previous_text=False,
            language="en",
            initial_prompt="Hey Jarvis, Bye Jarvis, Uday, CarryMinati, MacBook, YouTube, Chrome, Spotify, Obsidian.",
        )
        return " ".join(seg.text.strip() for seg in segments if seg.text.strip()).strip()


class SpeechHandler(BaseHTTPRequestHandler):
    """HTTP handler for /health, /tts, and /stt."""

    def log_message(self, format: str, *args: object) -> None:
        return

    def _send_json(self, code: int, obj: dict[str, object]) -> None:
        payload = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:
        if self.path == "/health":
            self._send_json(200, {"ok": True, "voice": DEFAULT_VOICE, "stt": STT_MODEL_NAME})
            return
        self.send_error(404)

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        if self.path == "/tts":
            if length <= 0 or length > 32768:
                self.send_error(400, "Invalid payload size")
                return
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            text = str(body.get("text", "")).strip()
            if not text:
                self.send_error(400, "text is required")
                return
            voice = str(body.get("voice", DEFAULT_VOICE))
            speed = float(body.get("speed", 1.0))
            wav = synthesize_wav(text[:1200], voice=voice, speed=speed)
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(wav)))
            self.end_headers()
            self.wfile.write(wav)
            return

        if self.path == "/stt":
            if length <= 0 or length > 4 * 1024 * 1024:
                self.send_error(400, "Invalid audio payload size")
                return
            audio_bytes = self.rfile.read(length)
            ctype = (self.headers.get("Content-Type") or "").lower()
            if "wav" in ctype:
                suffix = ".wav"
            elif "ogg" in ctype:
                suffix = ".ogg"
            elif "mp4" in ctype or "m4a" in ctype or "aac" in ctype:
                suffix = ".m4a"
            else:
                suffix = ".webm"
            try:
                text = transcribe_audio(audio_bytes, suffix=suffix)
                self._send_json(200, {"ok": True, "text": text})
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        self.send_error(404)


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), SpeechHandler)
    print(
        f"jarvis-speech (Kokoro {DEFAULT_VOICE} + Whisper {STT_MODEL_NAME}) listening at http://{HOST}:{PORT}",
        flush=True,
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
