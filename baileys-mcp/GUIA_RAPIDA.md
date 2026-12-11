# 🚀 Guía Rápida: Baileys WhatsApp MCP Server & Antigravity Bridge

Este paquete contiene la suite completa del **Servidor MCP de WhatsApp** impulsado por **Baileys** y el **Bridge bidireccional con Antigravity**, con persistencia local en **SQLite**, transcripción de notas de voz con **Gemini AI**, generación de audios de voz (TTS) y ejecución en segundo plano.

---

## 📋 Requisitos Previos
- **Node.js:** v20+ o v22+
- **pnpm:** `npm install -g pnpm`
- **Google Gemini API Key:** (Opcional, necesaria para transcribir audios y generar notas de voz).

---

## 🛠️ Instalación y Puesta en Marcha

### 1. Instalar Dependencias
```bash
pnpm install
```

### 2. Configurar Variables de Entorno
Copia el archivo de ejemplo:
```bash
cp .env.example .env
```
Edita `.env` y agrega tu `GEMINI_API_KEY` si querés soporte de voz/transcripción.

### 3. Iniciar en Desarrollo (Consola)
```bash
pnpm dev
```
- Se abrirá el servidor local en `http://localhost:3333`.
- En la terminal o abriendo el navegador en `http://localhost:3333` verás el **código QR** para vincular tu WhatsApp (desde *WhatsApp > Dispositivos vinculados*).

### 4. Compilar para Producción
```bash
pnpm build
pnpm start
```

---

## 🔄 ¿Cómo funciona el Bridge con Antigravity?
El servicio `AntigravityBridgeService` (`src/services/bridge.service.ts`):
1. Escucha mensajes de grupos o chats asignados en WhatsApp.
2. Si llega un audio de voz, lo transcribe automáticamente a texto mediante Gemini AI.
3. Detecta automáticamente la instancia local activa de Antigravity (`language_server` y `agentapi`).
4. Inyecta el prompt en la conversación correspondiente de Antigravity.
5. Mantiene el indicador de presencia en WhatsApp (*"escribiendo..."* o *"grabando audio..."* mientras el agente procesa).
6. Admite comandos laterales en WhatsApp (`/status`, `/pause`, `/help`, etc.).
7. Cuando el agente finaliza o emite avances, envía la respuesta de vuelta al grupo de WhatsApp correspondiente (en texto o sintetizado en nota de voz con onda de audio PTT).

---

## 🤖 Configuración como MCP en Antigravity / Claude
En tu archivo de configuración de MCP (ej. `~/.gemini/antigravity/mcp/whatsapp-personal.json` o configuración global de Claude):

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

## 🍎 Servicio Automático en macOS (LaunchAgent)
Para que corra siempre en segundo plano y arranque solo con la computadora:
```bash
pnpm service:install
```
- Ver logs en vivo: `pnpm service:logs`
- Estado del servicio: `pnpm service:status`
- Desinstalar servicio: `pnpm service:uninstall`
