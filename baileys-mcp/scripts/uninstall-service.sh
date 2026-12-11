#!/usr/bin/env bash
set -e

PLIST_LABEL="com.example.baileys-mcp"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"

echo "=== Uninstalling Baileys MCP LaunchAgent on macOS ==="

if [ -f "$PLIST_PATH" ]; then
  echo "Unloading LaunchAgent..."
  launchctl unload -w "$PLIST_PATH" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  echo "✅ Removed $PLIST_PATH"
else
  echo "Service plist not found at $PLIST_PATH"
fi

echo "✅ Service successfully stopped and uninstalled."
