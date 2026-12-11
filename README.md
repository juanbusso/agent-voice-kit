# Agent Voice & WhatsApp Kit

Kit limpio y reutilizable para operar agentes de IA (Antigravity, Claude Code, Codex, etc.) desde el celular por voz, Bluetooth/Ray-Ban y WhatsApp, **sin ninguna credencial ni configuración privada**.

## Contenido del repositorio

1. **`android-bridge/`** — App nativa Android (6 archivos Java, sin Gradle, compila en ~2 segundos con `./build.sh`).
   - Grabación de voz Push-to-Talk y escucha continua (micrófono del teléfono o Bluetooth HFP/BLE/A2DP).
   - Configuración de URL del servidor y Bearer Token opcional desde la propia pantalla de la app.
   - Reproducción automática de respuestas en WAV (`audio_b64`) o TTS local.
   - Fácil de extender (por ejemplo, incrustando tu tablero web/PWA en un `WebView`).

2. **`baileys-mcp/`** — Servidor MCP de WhatsApp multi-cuenta basado en Baileys + SQLite + Web UI + `bridge/` para inyectar mensajes en sesiones de Antigravity (Connect-RPC `SendUserCascadeMessage` y `SaveMediaAsArtifact`).
   - Incluye soporte para vincular grupos de WhatsApp a `conversationId` específicos, transcripción de notas de voz, TTS, parches de Baileys (`scripts/patch-baileys.js`) y herramientas MCP por STDIO/SSE.

3. **`server-example/`** — Servidor HTTP Python mínimo (`voice_server_example.py`) que implementa el contrato exacto que espera `android-bridge/` (`/health`, `/api/ask`, `/api/voice`, `/rayban/speak`, `/rayban/outbox`) para probar el flujo en 1 minuto y conectarlo con tu propio orquestador.

## Inicio rápido

### 1) Probar el backend de voz de ejemplo
```bash
cd server-example
BRIDGE_TOKEN=mi-token python3 voice_server_example.py
```

### 2) Compilar la app Android
```bash
cd android-bridge
./build.sh ./botonera-bridge.apk
adb install -r ./botonera-bridge.apk
```
Abrí la app, cargá la URL de tu servidor y el token opcional, y tocá **Guardar servidor y probar /health**.

### 3) Levantar Baileys MCP (opcional, para WhatsApp)
```bash
cd baileys-mcp
cp .env.example .env
# Completá tus variables en .env (GEMINI_API_KEY, ANTIGRAVITY_BRIDGE_URL, etc.)
pnpm install
pnpm dev
```
Escaneá el QR desde `http://localhost:3333` y vinculá tus grupos a tus sesiones.
