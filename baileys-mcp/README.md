# ⚡ Baileys WhatsApp MCP Server & Antigravity Bridge

Suite completa de integración entre **WhatsApp Web** y **Google Antigravity / Gemini AI**, compuesta por:

1. **Baileys MCP Server (Puerto 3333)**: Servidor [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) impulsado por [@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys), con soporte multi-cuenta, persistencia SQLite local (`better-sqlite3`) con búsqueda de texto completo (**FTS5**), Web UI con lector QR, transcripción de notas de voz, síntesis de audio (TTS) y seguimiento dinámico en vivo (*Live Progress Tracking*).
2. **Antigravity Local Bridge (`bridge/`, Puerto 4040)**: Demonio HTTP ligero que conecta clientes externos (como el bot de WhatsApp o paneles web) directamente con tu sesión activa de **Google Antigravity / Gemini CLI** a través de `agentapi`.

---

## 🏛️ Arquitectura

```
┌─────────────────────────────────────────────────────────────┐
│                      WhatsApp Client                        │
│                 (Grupos / Chats vinculados)                 │
└──────────────────────────────┬──────────────────────────────┘
                               │ Mensajes / Audios / Comandos
                               ▼
┌─────────────────────────────────────────────────────────────┐
│               Baileys WhatsApp MCP Server                   │
│                       (Puerto 3333)                         │
│  • Conexión WhatsApp Multi-cuenta (Baileys)                 │
│  • Base de datos SQLite (FTS5, historial, índices)          │
│  • Transcripción de audios (Gemini AI)                      │
│  • Síntesis de voz PTT (Edge TTS / ElevenLabs)              │
│  • Live Progress Tracker (Tarjetas interactivas en WhatsApp)│
│  • Servidor MCP stdio / REST / SSE                          │
└──────────────────────────────┬──────────────────────────────┘
                               │ POST /v1/chat (Streaming)
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                 Antigravity Local Bridge                    │
│                    (bridge/, Puerto 4040)                   │
│  • Escucha HTTP local (127.0.0.1:4040)                      │
│  • Detección de sesión activa (agentapi / language_server)  │
│  • Inyección de prompts y streaming de respuestas           │
└──────────────────────────────┬──────────────────────────────┘
                               │ IPC / CLI
                               ▼
┌─────────────────────────────────────────────────────────────┐
│              Google Antigravity / Gemini CLI                │
└─────────────────────────────────────────────────────────────┘
```

---

## 🛠️ Herramientas MCP Disponibles

El servidor expone herramientas MCP tanto por `stdio` como a través de la API REST interna:

### 1. 👥 Búsqueda y Contactos
- `whatsapp_search_contacts`: Busca contactos por nombre, apodo o teléfono.
- `whatsapp_check_number`: Verifica si un número telefónico está registrado en WhatsApp.

### 2. 🔍 Historial y SQLite
- `whatsapp_search_messages`: **Búsqueda Full-Text (FTS5)** instantánea por palabras clave en todo el historial guardado.
- `whatsapp_get_messages`: Obtiene historial de un chat con paginación (`limit`, `offset`).
- `whatsapp_get_chats`: Lista chats recientes con último mensaje y contador de no leídos.
- `whatsapp_get_unread_summary`: Resumen de todos los chats pendientes de lectura.
- `whatsapp_get_db_stats`: Métricas de SQLite (total de mensajes, chats, fechas y tamaño en MB).

### 3. 📎 Multimedia y Audios
- `whatsapp_download_media`: Descarga imágenes, facturas/PDFs, audios y documentos a disco.
- `whatsapp_transcribe_audio`: Transcribe notas de voz a texto usando Gemini AI.
- `whatsapp_get_shared_links`: Extrae enlaces y URLs compartidos en conversaciones.
- `whatsapp_get_shared_media`: Lista archivos multimedia de un chat específico.

### 4. 👥 Grupos
- `whatsapp_get_groups`: Lista grupos donde participas con actividad reciente.
- `whatsapp_get_group_metadata`: Obtiene participantes, administradores, asunto y descripción.

### 5. 💬 Mensajería y Presencia
- `whatsapp_send_text`: Envía mensajes de texto a contactos o grupos.
- `whatsapp_send_media`: Envía fotos, videos, documentos o audios de voz (formato PTT).
- `whatsapp_send_reaction`: Envía reacciones emoji a mensajes.
- `whatsapp_send_presence`: Actualiza tu presencia (*escribiendo...*, *grabando audio...*).
- `whatsapp_send_to_linked_chat`: Despacha avisos directos al chat de WhatsApp vinculado a una conversación de Antigravity.

### 6. ⚙️ Sesión y Estado
- `whatsapp_get_status`: Reporta el estado de conexión de las cuentas activas.
- `whatsapp_restart_session`: Reinicia la conexión del socket sin perder credenciales.

---

## 🚀 Puesta en Marcha

### Requisitos Previos
- **Node.js**: v20 o v22+
- **pnpm**: `npm install -g pnpm`
- **Google Gemini API Key**: (Opcional, necesaria para transcribir audios de voz).

### 1. Clonar e Instalar Dependencias
```bash
git clone https://github.com/juanbusso/agent-voice-kit.git
cd baileys-mcp
pnpm install
```

### 2. Configurar Variables de Entorno
Copia el archivo de ejemplo:
```bash
cp .env.example .env
```
Edita `.env` con tus claves y preferencias (ej. `GEMINI_API_KEY`, puertos, etc.).

### 3. Iniciar el Servidor de WhatsApp
```bash
pnpm dev
```
Abre `http://localhost:3333` en tu navegador para ver el panel de control y escanear el código QR con WhatsApp (*Dispositivos vinculados*).

### 4. Iniciar el Antigravity Bridge
En otra terminal (o configurado como servicio):
```bash
pnpm bridge:start
# O en modo desarrollo con auto-reload:
pnpm bridge:dev
```
El puente escuchará en `http://127.0.0.1:4040` y conectará automáticamente con tu sesión activa de Antigravity.

---

## 🤖 Configuración como MCP Server

Para registrar el servidor en **Google Antigravity** o **Claude Desktop**:

### En Antigravity (`~/.gemini/antigravity/mcp/whatsapp-personal.json`):
```json
{
  "mcpServers": {
    "whatsapp-personal": {
      "command": "node",
      "args": ["/ruta/absoluta/a/baileys-mcp/dist/index.js", "--mcp"]
    }
  }
}
```

---

## 🍎 Servicios en Segundo Plano en macOS (LaunchAgents)

Para que ambos servicios arranquen automáticamente con el sistema operativo:

### 1. Baileys MCP Server
```bash
pnpm service:install
```
- Logs en vivo: `pnpm service:logs`
- Estado: `pnpm service:status`
- Desinstalar: `pnpm service:uninstall`

### 2. Antigravity Bridge Daemon
Crea `~/Library/LaunchAgents/com.antigravity.bridge.plist`:
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.antigravity.bridge</string>
    <key>WorkingDirectory</key>
    <string>/ruta/absoluta/a/baileys-mcp</string>
    <key>ProgramArguments</key>
    <array>
        <string>/opt/homebrew/bin/pnpm</string>
        <string>bridge:start</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
</dict>
</plist>
```
Cargar con:
```bash
launchctl load -w ~/Library/LaunchAgents/com.antigravity.bridge.plist
```

---

## 📄 Licencia

ISC
