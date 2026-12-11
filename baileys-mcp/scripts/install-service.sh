#!/usr/bin/env bash
set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLIST_LABEL="com.example.baileys-mcp"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"
LOG_DIR="$HOME/Library/Logs/baileys-mcp"
NODE_PATH="$(which node)"
NPM_PATH="$(which pnpm || which npm)"

echo "=== Installing Baileys MCP LaunchAgent on macOS ==="
echo "Project Dir: $DIR"
echo "Node Path:   $NODE_PATH"
echo "Plist Path:  $PLIST_PATH"

if [ -z "$NODE_PATH" ]; then
  echo "Error: Node.js binary not found in PATH."
  exit 1
fi

# Ensure project is built
echo "Building project..."
cd "$DIR"
pnpm build

# Ensure log directory exists
mkdir -p "$LOG_DIR"
mkdir -p "$DIR/auth_info"
mkdir -p "$HOME/Library/LaunchAgents"

# Unload existing plist if already loaded
if launchctl list | grep -q "$PLIST_LABEL"; then
  echo "Unloading existing LaunchAgent..."
  launchctl unload "$PLIST_PATH" 2>/dev/null || true
fi

# Create LaunchAgent plist
cat <<EOF > "$PLIST_PATH"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${PLIST_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${NODE_PATH}</string>
        <string>${DIR}/dist/index.js</string>
    </array>
    <key>WorkingDirectory</key>
    <string>${DIR}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${LOG_DIR}/stdout.log</string>
    <key>StandardErrorPath</key>
    <string>${LOG_DIR}/stderr.log</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH</string>
        <key>NODE_ENV</key>
        <string>production</string>
        <key>PORT</key>
        <string>3333</string>
    </dict>
</dict>
</plist>
EOF

echo "Loading LaunchAgent into macOS launchd..."
launchctl load -w "$PLIST_PATH"

echo ""
echo "✅ Baileys MCP Service successfully installed and started!"
echo "- Dashboard & QR Code: http://localhost:3333"
echo "- MCP SSE Endpoint:   http://localhost:3333/sse"
echo "- Logs:               tail -f $LOG_DIR/stdout.log"
echo "- Status check:       pnpm service:status"
