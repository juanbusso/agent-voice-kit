#!/bin/bash
# agentapi — puente entre el bridge de Juanchi y el CLI oficial de Antigravity.
#
# El bridge (baileys-mcp) ejecuta `agentapi new-conversation --model=X --title=Y <prompt>` y espera
# un JSON con response.newConversation.conversationId. Ese binario venía con una versión vieja de
# Antigravity: Google hoy NO lo distribuye ni en el hub 2.15.0 ni en el IDE standalone 2.5.5
# (verificado bajando los dos el 19-sep-2026).
#
# El CLI `agy` v1.2.6 hace lo mismo y devuelve `conversation_id` con --output-format json, así que
# esto traduce de un formato al otro. Ventaja de fondo: saca la dependencia de tener la app de
# escritorio abierta, que es lo que ataba al bridge a una máquina con pantalla.
set -uo pipefail
AGY="$(command -v agy || echo "$HOME/.local/bin/agy")"
# El agente corre desde el workspace del asistente: ahí está su AGENTS.md, que es lo que lo hace el
# asistente de Gabriel y no un agente genérico sobre el repo donde casualmente arrancó el bridge.
WS="$HOME/.openclaw/asistente"
mkdir -p "$WS"; cd "$WS" || true
# Mantiene tus CLIs en el PATH para que el agente pueda ejecutarlos.
PATH="$HOME/.openclaw/tools/bin:$HOME/.local/bin:$PATH"
[[ -x "$AGY" ]] || { echo '{"error":"agy no está instalado"}' >&2; exit 127; }

[[ "${1:-}" == "new-conversation" ]] || { echo "{\"error\":\"subcomando no soportado: ${1:-vacío}\"}" >&2; exit 2; }
shift

MODELO="gemini-3.8-flash-medium"; PROMPT=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    # El bridge habla en flash_lite|flash|pro; el CLI quiere los ids reales del catálogo.
    --model=flash_lite) MODELO="gemini-3.8-flash-low" ;;
    --model=flash)      MODELO="gemini-3.8-flash-medium" ;;
    --model=pro)        MODELO="gemini-3.1-pro-low" ;;
    --model=*)          MODELO="${1#--model=}" ;;
    --title=*)          : ;;   # el CLI no titula conversaciones; el título vive del lado del bridge
    *)                  PROMPT="$1" ;;
  esac
  shift
done
[[ -n "$PROMPT" ]] || { echo '{"error":"falta el prompt"}' >&2; exit 2; }

SALIDA="$("$AGY" -p "$PROMPT" --model "$MODELO" --add-dir "$WS" --output-format json --print-timeout 0 2>/dev/null)"
ID="$(printf '%s' "$SALIDA" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("conversation_id",""))' 2>/dev/null)"
[[ -n "$ID" ]] || { echo "{\"error\":\"agy no devolvió conversation_id\",\"raw\":$(printf '%s' "$SALIDA" | python3 -c 'import json,sys;print(json.dumps(sys.stdin.read()))')}" >&2; exit 1; }

printf '{"response":{"newConversation":{"conversationId":"%s"}}}\n' "$ID"
