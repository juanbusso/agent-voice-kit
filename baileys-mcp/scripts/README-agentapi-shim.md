# Puente `agentapi` → CLI de Antigravity

## El problema

`AntigravityService` ejecuta `~/.gemini/antigravity/bin/agentapi new-conversation`. Ese binario venía
con una versión anterior de Antigravity y **Google ya no lo distribuye**: no está en el hub 2.15.0 ni
en el IDE standalone 2.5.5 (verificado el 19-sep-2026 bajando las dos imágenes y buscando dentro de
los bundles). En una instalación nueva el bridge muere con `ENOENT` al crear la conversación.

## La solución

El CLI oficial `agy` (v1.2.6) hace lo mismo y es headless de verdad:

```bash
agy -p "<prompt>" --model <id> --add-dir <workspace> --output-format json
# → {"conversation_id":"…","status":"SUCCESS","response":"…","usage":{…}}
```

`scripts/agentapi-cli-shim.sh` traduce de un formato al otro: recibe la llamada como la hace el
bridge y devuelve el JSON que espera (`response.newConversation.conversationId`). Se instala así:

```bash
mkdir -p ~/.gemini/antigravity/bin
cp scripts/agentapi-cli-shim.sh ~/.gemini/antigravity/bin/agentapi
chmod +x ~/.gemini/antigravity/bin/agentapi
```

**Lo que esto habilita:** el bridge deja de depender de que la app de escritorio esté abierta, porque
ya no hace falta raspar los puertos del `language_server` con `lsof`. Corre headless en un servidor.

## Dos detalles que cuestan encontrar

1. **El agente sólo lee `AGENTS.md` si se le pasa `--add-dir`.** Correr `agy` desde el directorio no
   alcanza: probado con las dos formas. Sin eso los agentes arrancan genéricos y no saben para quién
   trabajan. El shim pasa `--add-dir` apuntando al workspace.
2. **Los modelos se nombran distinto.** El bridge habla en `flash_lite|flash|pro` y el CLI quiere los
   ids del catálogo (`gemini-3.8-flash-medium`, `gemini-3.1-pro-low`). El shim mapea entre los dos.
