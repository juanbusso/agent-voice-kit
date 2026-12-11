#!/usr/bin/env python3
"""
Servidor HTTP mínimo de referencia para conectar `android-bridge/` con tus agentes.
Implementa el contrato exacto que espera el APK:
  - GET  /health
  - POST /api/ask
  - POST /api/voice?mode=ptt|continuous
  - POST /rayban/speak  (para avisos proactivos desde tus agentes/crons)
  - GET  /rayban/outbox (cola de avisos pendientes para leer en voz alta)

Ejecutar:
  BRIDGE_TOKEN=mi-token-secreto python3 voice_server_example.py
"""
import json, os, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("PORT", "18895"))
TOKEN = os.environ.get("BRIDGE_TOKEN", "").strip()
OUTBOX = []


class Handler(BaseHTTPRequestHandler):
    def _auth_ok(self) -> bool:
        if not TOKEN:
            return True
        return self.headers.get("Authorization", "").strip() == f"Bearer {TOKEN}"

    def _json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self._auth_ok():
            return self._json(401, {"ok": False, "error": "Unauthorized"})
        path = urlparse(self.path).path
        if path == "/health":
            return self._json(200, {"ok": True, "ts": int(time.time())})
        if path == "/rayban/outbox":
            items = list(OUTBOX)
            OUTBOX.clear()
            return self._json(200, {"ok": True, "items": items})
        return self._json(404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        if not self._auth_ok():
            return self._json(401, {"ok": False, "error": "Unauthorized"})
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b""

        if parsed.path == "/api/ask":
            data = json.loads(raw.decode("utf-8") or "{}")
            text = (data.get("text") or "").strip()
            # TODO: acá inyectás `text` en tu sesión de agente (Antigravity / Claude Code / Codex)
            return self._json(200, {
                "ok": True,
                "transcript": text,
                "reply": f"Recibido: {text}",
                "audio_b64": "",  # opcional: WAV en base64 sintetizado con tu TTS
            })

        if parsed.path == "/api/voice":
            mode = (parse_qs(parsed.query).get("mode") or ["ptt"])[0]
            # `raw` es un archivo WAV PCM16 16kHz listo para enviar a tu STT (Whisper / Gemini / etc.)
            transcript = f"[Audio WAV recibido: {len(raw)} bytes, mode={mode}]"
            # TODO: transcribir `raw` y enviarlo a tu sesión activa por conversationId
            return self._json(200, {
                "ok": True,
                "transcript": transcript,
                "reply": "Audio recibido correctamente. Conectá tu STT y agente en voice_server_example.py.",
                "audio_b64": "",
                "ignored": False,
            })

        if parsed.path == "/rayban/speak":
            data = json.loads(raw.decode("utf-8") or "{}")
            OUTBOX.append({
                "id": int(time.time() * 1000),
                "text": data.get("text", ""),
                "conversationId": data.get("conversationId", ""),
            })
            return self._json(200, {"ok": True, "queued": len(OUTBOX)})

        return self._json(404, {"ok": False, "error": "Not found"})


if __name__ == "__main__":
    print(f"Voice Bridge Example listening on http://0.0.0.0:{PORT}")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
