# Antigravity Local Bridge Daemon (`apps/antigravity-bridge`)

Servicio puente ligero que corre en tu computadora para conectar **tu Panel / Botonera** con tu sesión y cuenta personal de **Google Antigravity / Gemini**.

---

## 🚀 Cómo iniciar el puente local

Desde la raíz del monorepo:

```bash
pnpm --filter @repo/antigravity-bridge start
```

O entrando al directorio:

```bash
cd apps/antigravity-bridge
pnpm start
```

El servicio se iniciará en `http://127.0.0.1:4040`.

### Variables de entorno

| Variable | Default | Para qué |
| --- | --- | --- |
| `PORT` | `4040` | Puerto de escucha. |
| `HOST` | `127.0.0.1` | Interfaz de escucha. **Loopback a propósito**: el puente no pide credencial y ejecuta `agentapi` con tu sesión de Antigravity, así que abrirlo a la red lo deja usable por cualquiera que la comparta. Ponelo en `0.0.0.0` solo si lo estás exponiendo con intención. |
| `ANTIGRAVITY_WORKSPACE_DIR` | el directorio desde donde arrancaste el proceso | Workspace con el que se invoca `agentapi`. |
| `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID` | se autodetectan | Datos de la sesión local. Si la autodetección falla, se pasan a mano. |

---

## 🛠️ Endpoints

- `GET /health`: Comprueba el estado del puente y de la sesión local.
- `GET /v1/activity?channelId=…`: En qué anda el agente para ese canal (para mostrar "consultando X…" mientras responde).
- `POST /v1/chat`: Endpoint de streaming y chat para el asistente.
- `POST /v1/extract`: **Todavía no implementado**: devuelve siempre `{ ok: true, source: "antigravity-bridge" }`, ignorando el `jsonSchema`. No usar para extracción real hasta que esté hecho.

---

## 🔗 Configuración en tu Panel / Botonera

En tu Panel / Botonera, la URL del puente se carga en `/system/ai` bajo la clave `ANTIGRAVITY_BRIDGE_URL` (cifrada en `SystemConfig`, como el resto de las credenciales de IA). **Sin ese valor cargado el proveedor cuenta como no configurado** y sus modelos no aparecen en el selector del asistente.

---

## 🌐 Exposición Remota vía Cloudflare Tunnel (VPS $\rightarrow$ Local Mac)

Cuando tu servidor corre en un servidor remoto (VPS), la conexión hacia la Mac local se realiza mediante un túnel seguro de Cloudflare:

- **Dominio / Subdominio:** `https://antigravity-bridge.ejemplo.com`
- **Destino local:** `http://127.0.0.1:4040`
- **Configuración local:** `~/.cloudflared/config.yml`

```yaml
tunnel: 00000000-0000-0000-0000-000000000000
credentials-file: ~/.cloudflared/00000000-0000-0000-0000-000000000000.json

ingress:
  - hostname: antigravity-bridge.ejemplo.com
    service: http://127.0.0.1:4040
  - service: http_status:404
```

### 🛡️ Seguridad y Firewall (Cloudflare WAF)
Para evitar accesos indebidos a tu sesión personal de Antigravity, el subdominio está blindado en Cloudflare WAF para aceptar únicamente peticiones desde la IP del VPS:

- **Ubicación:** Dashboard Cloudflare $\rightarrow$ `ejemplo.com` $\rightarrow$ **Security** $\rightarrow$ **WAF** $\rightarrow$ **Custom Rules**
- **Regla:** Bloquear todo tráfico que no provenga del VPS:
  ```text
  (http.host eq "antigravity-bridge.ejemplo.com" and ip.src ne 203.0.113.10)
  ```
- **Acción:** `Block`

---

## 🔄 Auto-arranque en macOS (LaunchAgents)

Tanto el puente (`antigravity-bridge`) como el túnel (`cloudflared`) se ejecutan automáticamente en segundo plano al iniciar sesión en macOS mediante servicios `launchd`:

### 1. Servicio del Bridge: `~/Library/LaunchAgents/com.example.antigravity-bridge.plist`
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.example.antigravity-bridge</string>
    <key>WorkingDirectory</key>
    <string>/ruta/a/baileys-mcp/bridge</string>
    <key>ProgramArguments</key>
    <array>
        <string>/opt/homebrew/bin/pnpm</string>
        <string>start</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
        <key>PORT</key>
        <string>4040</string>
        <key>HOST</key>
        <string>127.0.0.1</string>
        <key>ANTIGRAVITY_WORKSPACE_DIR</key>
        <string>/ruta/a/tu/workspace</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/Users/tu-usuario/.gemini/antigravity/bridge.log</string>
    <key>StandardErrorPath</key>
    <string>/Users/tu-usuario/.gemini/antigravity/bridge.err.log</string>
</dict>
</plist>
```

### 2. Servicio del Túnel: `~/Library/LaunchAgents/com.cloudflare.tunnel.antigravity-bridge.plist`
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.cloudflare.tunnel.antigravity-bridge</string>
    <key>ProgramArguments</key>
    <array>
        <string>/opt/homebrew/bin/cloudflared</string>
        <string>tunnel</string>
        <string>run</string>
        <string>antigravity-bridge</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/Users/tu-usuario/.cloudflared/tunnel.log</string>
    <key>StandardErrorPath</key>
    <string>/Users/tu-usuario/.cloudflared/tunnel.err.log</string>
</dict>
</plist>
```

### Comandos de gestión
- **Ver logs en tiempo real:**
  ```bash
  tail -f ~/.gemini/antigravity/bridge.log
  tail -f ~/.cloudflared/tunnel.log
  ```
- **Detener servicios:**
  ```bash
  launchctl unload ~/Library/LaunchAgents/com.example.antigravity-bridge.plist
  launchctl unload ~/Library/LaunchAgents/com.cloudflare.tunnel.antigravity-bridge.plist
  ```
- **Iniciar / Reiniciar servicios:**
  ```bash
  launchctl load -w ~/Library/LaunchAgents/com.example.antigravity-bridge.plist
  launchctl load -w ~/Library/LaunchAgents/com.cloudflare.tunnel.antigravity-bridge.plist
  ```

