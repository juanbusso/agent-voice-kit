import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { execFile, execSync } from "node:child_process";
import { existsSync, promises as fsPromises, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const PORT = Number(process.env.PORT || 4040);

/**
 * Loopback por defecto, NO `0.0.0.0`.
 *
 * Este servicio no pide credencial ninguna y lo que hace es ejecutar `agentapi`
 * con la sesión de Google Antigravity del usuario: escuchando en todas las
 * interfaces, cualquiera en la misma red (un wifi de café, la LAN de la
 * oficina) le manda un POST /v1/chat y usa esa sesión. Para exponerlo a
 * propósito —Tailscale, Cloudflare Tunnel— se setea HOST a mano.
 */
const HOST = process.env.HOST || "127.0.0.1";

function sendCors(res: ServerResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
}

function parseJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : ({} as T));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

interface ChatRequestBody {
  model?: string;
  system?: string;
  turns?: Array<{ role: string; content?: string; toolCalls?: unknown[]; results?: unknown[] }>;
  tools?: Array<{ name: string; description?: string; input_schema?: Record<string, unknown> }>;
  maxTokens?: number;
  effort?: string;
  stream?: boolean;
  channelId?: string;
  conversationId?: string;
  images?: Array<{ base64Data: string; mimeType: string; caption?: string; uri?: string }>;
}

const BRIDGE_CHANNELS_FILE = path.join(os.homedir(), ".gemini", "antigravity", ".bridge-channels.json");

function getStoredConversationId(channelKey: string): string | null {
  try {
    if (existsSync(BRIDGE_CHANNELS_FILE)) {
      const raw = readFileSync(BRIDGE_CHANNELS_FILE, "utf-8");
      const mapping = JSON.parse(raw);
      return mapping[channelKey] || null;
    }
  } catch {}
  return null;
}

function storeConversationId(channelKey: string, conversationId: string): void {
  try {
    let mapping: Record<string, string> = {};
    if (existsSync(BRIDGE_CHANNELS_FILE)) {
      try {
        mapping = JSON.parse(readFileSync(BRIDGE_CHANNELS_FILE, "utf-8"));
      } catch {}
    }
    mapping[channelKey] = conversationId;
    writeFileSync(BRIDGE_CHANNELS_FILE, JSON.stringify(mapping, null, 2), "utf-8");
  } catch {}
}

const CONV_PROJECTS_FILE = path.join(os.homedir(), ".gemini", "antigravity", ".conversation-projects.json");

const DEFAULT_CONVERSATION_PROJECTS: Record<string, string> = {};

function getConversationProjectId(conversationId: string): string | null {
  try {
    if (existsSync(CONV_PROJECTS_FILE)) {
      const raw = readFileSync(CONV_PROJECTS_FILE, "utf-8");
      const mapping = JSON.parse(raw);
      if (mapping[conversationId]) return mapping[conversationId];
    }
  } catch {}
  return DEFAULT_CONVERSATION_PROJECTS[conversationId] || null;
}

function setConversationProjectId(conversationId: string, projectId: string): void {
  try {
    let mapping: Record<string, string> = {};
    if (existsSync(CONV_PROJECTS_FILE)) {
      try {
        mapping = JSON.parse(readFileSync(CONV_PROJECTS_FILE, "utf-8"));
      } catch {}
    }
    mapping[conversationId] = projectId;
    writeFileSync(CONV_PROJECTS_FILE, JSON.stringify(mapping, null, 2), "utf-8");
  } catch {}
}

function formatFullPromptForAgent(body: ChatRequestBody): string {
  const parts: string[] = [];
  if (body.system) {
    parts.push(`[Instrucciones del sistema / Contexto]:\n${body.system}`);
  }
  if (body.turns && body.turns.length > 0) {
    for (const t of body.turns) {
      if (t.role === "user") {
        parts.push(`Usuario: ${t.content || ""}`);
      } else if (t.role === "assistant") {
        parts.push(`Asistente: ${t.content || ""}`);
      }
    }
  } else {
    parts.push("Hola");
  }
  return parts.join("\n\n");
}

function formatLatestTurnForAgent(body: ChatRequestBody): string {
  if (body.turns && body.turns.length > 0) {
    const last = body.turns[body.turns.length - 1];
    if (last && last.content) return last.content;
  }
  return "Hola";
}

/**
 * Carpeta de trabajo con la que se invoca `agentapi` (es el "workspace" que ve
 * el agente). Tenía hardcodeada la ruta de la máquina de un desarrollador
 * (ruta local fija), así que en cualquier otra computadora el
 * execFile fallaba con ENOENT sin decir por qué. Default: desde dónde se
 * arrancó el proceso.
 */
const BRIDGE_WORKSPACE_DIR = process.env.ANTIGRAVITY_WORKSPACE_DIR || process.cwd();

const ACTIVE_ENV_FILE = path.join(os.homedir(), ".gemini", "antigravity", ".active-env.json");

let cachedEnv: NodeJS.ProcessEnv | null = null;

/**
 * Direcciones que ya fallaron con error de conexión. Sin esto el re-scan del
 * retry es determinístico: vuelve a elegir el mismo puerto que acaba de
 * fallar, y el "reintento" reintenta contra la misma pared.
 */
const failedAddresses = new Set<string>();

function detectActiveLanguageServer(): { address?: string; csrfToken?: string } | null {
  try {
    const psOut = execSync('ps aux | grep -i "[l]anguage_server"', { encoding: "utf-8" });
    // El grep matchea CUALQUIER proceso cuya línea de comando contenga ese
    // texto — un shell ajeno corriendo un script que lo MENCIONE alcanza para
    // que la primera línea sea otro pid (pasó dos veces: un zsh de otra
    // sesión, y después un script que citaba el patrón entre sus argumentos y
    // se matcheaba a sí mismo). Por eso NO se busca el texto en la línea: se
    // mira la columna del EJECUTABLE (campo 11 de `ps aux`), que un argumento
    // citado no puede falsificar — para un shell esa columna es /bin/zsh, para
    // el server real es el binario adentro de Antigravity.app. El token se lee
    // de la MISMA línea que el pid; antes se buscaba en todo el ps y podía
    // venir de otro proceso.
    const serverLine = psOut.split("\n").find((l) => {
      const exe = l.trim().split(/\s+/)[10];
      return Boolean(exe && exe.endsWith("/language_server") && exe.includes("Antigravity"));
    });
    if (!serverLine) return null;

    const matchPid = serverLine.match(/^\S+\s+(\d+)/);
    const matchToken = serverLine.match(/--csrf_token\s+([a-zA-Z0-9-]+)/);
    if (!matchPid || !matchPid[1]) return null;

    const pid = matchPid[1];
    const csrfToken = matchToken?.[1];

    const lsofOut = execSync(`lsof -p ${pid} -i -a -n -P | grep LISTEN`, { encoding: "utf-8" });
    const portMatches = Array.from(lsofOut.matchAll(/127\.0\.0\.1:(\d+)/g));
    const ports: string[] = [];
    for (const m of portMatches) {
      if (m[1] && !ports.includes(m[1])) ports.push(m[1]);
    }
    if (ports.length === 0) return null;

    // El language_server escucha en ~10 puertos y desde afuera no hay forma
    // barata de saber cuál es el gRPC. Empíricamente es el SEGUNDO en orden de
    // creación (el primero suele ser otro protocolo), así que los candidatos
    // van [1, 0, 2, 3…] — pero como es una heurística, no un hecho, el que ya
    // falló queda en `failedAddresses` y acá se elige el siguiente vivo, en
    // vez de re-adivinar siempre el mismo.
    const ordered = [ports[1], ports[0], ...ports.slice(2)].filter(
      (v): v is string => Boolean(v),
    );
    const candidates = ordered.map((port) => `localhost:${port}`);
    let address = candidates.find((a) => !failedAddresses.has(a));
    if (!address) {
      // Todos quemados: puede haber sido un problema transitorio del server,
      // no de la elección. Se resetea y se vuelve a empezar por el preferido.
      failedAddresses.clear();
      address = candidates[0];
    }
    if (!address) return null;
    return { address, csrfToken };
  } catch (err) {
    console.warn("[antigravity-bridge] Error autodetectando proceso language_server:", err);
  }
  return null;
}

function getAntigravityEnv(forceRefresh = false): NodeJS.ProcessEnv {
  if (
    !forceRefresh &&
    cachedEnv &&
    cachedEnv.ANTIGRAVITY_LS_ADDRESS &&
    cachedEnv.ANTIGRAVITY_CSRF_TOKEN &&
    cachedEnv.ANTIGRAVITY_PROJECT_ID
  ) {
    return cachedEnv;
  }

  const env = { ...process.env };
  if (!env.HOME) env.HOME = os.homedir();
  if (!env.USER) env.USER = os.userInfo().username;
  if (!env.PATH) env.PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

  // 1. Cargar datos guardados previamente desde .active-env.json (ej: PROJECT_ID)
  if (existsSync(ACTIVE_ENV_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(ACTIVE_ENV_FILE, "utf-8"));
      if (saved.ANTIGRAVITY_LS_ADDRESS && !env.ANTIGRAVITY_LS_ADDRESS) {
        env.ANTIGRAVITY_LS_ADDRESS = saved.ANTIGRAVITY_LS_ADDRESS;
      }
      if (saved.ANTIGRAVITY_CSRF_TOKEN && !env.ANTIGRAVITY_CSRF_TOKEN) {
        env.ANTIGRAVITY_CSRF_TOKEN = saved.ANTIGRAVITY_CSRF_TOKEN;
      }
      if (saved.ANTIGRAVITY_PROJECT_ID && !env.ANTIGRAVITY_PROJECT_ID) {
        env.ANTIGRAVITY_PROJECT_ID = saved.ANTIGRAVITY_PROJECT_ID;
      }
    } catch {}
  }

  // 2. Escanear proceso language_server activo para actualizar dirección/token vigentes
  const detected = detectActiveLanguageServer();
  if (detected) {
    if (detected.address) env.ANTIGRAVITY_LS_ADDRESS = detected.address;
    if (detected.csrfToken) env.ANTIGRAVITY_CSRF_TOKEN = detected.csrfToken;
  }

  // 3. Resolver ANTIGRAVITY_PROJECT_ID por defecto si no está definido
  if (!env.ANTIGRAVITY_PROJECT_ID) {
    env.ANTIGRAVITY_PROJECT_ID = process.env.ANTIGRAVITY_PROJECT_ID || "";
  }

  if (env.ANTIGRAVITY_LS_ADDRESS && env.ANTIGRAVITY_CSRF_TOKEN && env.ANTIGRAVITY_PROJECT_ID) {
    cachedEnv = env;
    try {
      writeFileSync(
        ACTIVE_ENV_FILE,
        JSON.stringify(
          {
            ANTIGRAVITY_LS_ADDRESS: env.ANTIGRAVITY_LS_ADDRESS,
            ANTIGRAVITY_CSRF_TOKEN: env.ANTIGRAVITY_CSRF_TOKEN,
            ANTIGRAVITY_PROJECT_ID: env.ANTIGRAVITY_PROJECT_ID,
          },
          null,
          2,
        ),
        "utf-8",
      );
    } catch {}
  }

  return env;
}

function execFilePromise(
  file: string,
  args: string[],
  isRetry = false,
  overrideProjectId?: string,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new Error("Operación cancelada por el usuario"));
    }
    const env = { ...getAntigravityEnv(isRetry) };
    const targetConvId = args[0] === "send-message" ? args[1] : undefined;
    const knownProjectId = overrideProjectId || (targetConvId ? getConversationProjectId(targetConvId) : undefined);
    if (knownProjectId) {
      env.ANTIGRAVITY_PROJECT_ID = knownProjectId;
    }

    console.info("[antigravity-bridge] Executing agentapi:", {
      file,
      args: args.map(a => a.length > 50 ? a.slice(0, 50) + "..." : a),
      env: {
        ANTIGRAVITY_LS_ADDRESS: env.ANTIGRAVITY_LS_ADDRESS,
        ANTIGRAVITY_CSRF_TOKEN: env.ANTIGRAVITY_CSRF_TOKEN ? env.ANTIGRAVITY_CSRF_TOKEN.slice(0, 8) + "..." : undefined,
        ANTIGRAVITY_PROJECT_ID: env.ANTIGRAVITY_PROJECT_ID,
        HOME: env.HOME,
        cwd: BRIDGE_WORKSPACE_DIR,
      },
    });
    execFile(file, args, { cwd: BRIDGE_WORKSPACE_DIR, env, maxBuffer: 10 * 1024 * 1024, signal }, async (err, stdout, stderr) => {
      if (err) {
        if (signal?.aborted || err.name === "AbortError") {
          return reject(new Error("Operación cancelada por el usuario"));
        }
        const errMessage = `${err.message} ${stdout} ${stderr}`;

        // 1. Auto-recuperación de mismatch en ANTIGRAVITY_PROJECT_ID (capturar target project_id)
        const projMatch = errMessage.match(/target[_\s]project[_\s]id[^a-f0-9]+([a-f0-9-]{36})/i);
        if (projMatch && projMatch[1] && !isRetry) {
          const correctProjectId = projMatch[1];
          console.warn(`[antigravity-bridge] Project ID desalineado detectado (${env.ANTIGRAVITY_PROJECT_ID} -> ${correctProjectId}${targetConvId ? ` en conv ${targetConvId}` : ""}). Reintentando con target project_id...`);
          if (targetConvId) {
            setConversationProjectId(targetConvId, correctProjectId);
          }
          try {
            const result = await execFilePromise(file, args, true, correctProjectId, signal);
            return resolve(result);
          } catch (retryErr) {
            return reject(retryErr);
          }
        }

        // 2. Auto-recuperación de errores de conexión / RPC / gRPC
        const isConnectionError =
          errMessage.includes("ANTIGRAVITY_LS_ADDRESS") ||
          errMessage.includes("connection refused") ||
          errMessage.includes("Unavailable") ||
          errMessage.includes("dial tcp") ||
          errMessage.includes("transport: Error") ||
          errMessage.includes("EOF") ||
          errMessage.includes("failed to start conversation") ||
          errMessage.includes("file does not exist");

        if (isConnectionError && !isRetry) {
          console.warn("[antigravity-bridge] Error de conexión / sesión detectado. Re-escaneando language_server y reintentando...");
          // La dirección que acaba de fallar se quema ANTES del re-scan: sin
          // esto el scan devuelve la misma y el retry golpea la misma pared.
          if (env.ANTIGRAVITY_LS_ADDRESS) failedAddresses.add(env.ANTIGRAVITY_LS_ADDRESS);
          cachedEnv = null;
          try {
            const result = await execFilePromise(file, args, true, overrideProjectId, signal);
            return resolve(result);
          } catch (retryErr) {
            return reject(retryErr);
          }
        }

        console.error(`[antigravity-bridge] execFile error:`, { err: err.message, stdout, stderr });
        return reject(new Error(stderr || stdout || err.message));
      }
      resolve({ stdout, stderr });
    });
  });
}

async function getHighestStepIndex(logPath: string): Promise<number> {
  if (!existsSync(logPath)) return -1;
  try {
    const raw = await fsPromises.readFile(logPath, "utf-8");
    const lines = raw.split("\n").filter(Boolean);
    let max = -1;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (typeof entry.step_index === "number" && entry.step_index > max) {
          max = entry.step_index;
        }
      } catch {}
    }
    return max;
  } catch {
    return -1;
  }
}

const channelActivities = new Map<string, { step: string; startedAt: number }>();

/**
 * Sends a notification directly to WhatsApp linked chat via baileys-mcp daemon.
 */
async function notifyWhatsApp(conversationId: string, message: string, reaction?: string): Promise<void> {
  try {
    const res = await fetch("http://127.0.0.1:3333/api/antigravity-links/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId,
        message,
        reaction,
      }),
    });
    if (!res.ok) {
      console.warn(`[antigravity-bridge] notifyWhatsApp status: ${res.status}`);
    }
  } catch (err: any) {
    console.warn(`[antigravity-bridge] notifyWhatsApp error: ${err.message}`);
  }
}

/**
 * Espera la respuesta del agente leyendo su transcript.
 *
 * `onStep` es el que hace posible el feedback en vivo: acá ya se ve CADA paso
 * (cada tool call que el agente ejecuta) porque se poll-ea el transcript cada
 * 200 ms. Además, detecta errores de red de Antigravity y modales de permisos.
 */
async function waitForResponse(
  logPath: string,
  minStepIndex: number,
  channelKey: string,
  timeoutMs = 300_000,
  onStep?: (step: string) => void,
  conversationId?: string,
  signal?: AbortSignal,
): Promise<string> {
  const start = Date.now();
  let ultimoPaso = "";
  let notifiedPermissionStep = -1;
  let lastActivityAt = Date.now();
  let lastLineCount = 0;

  const publicar = (step: string) => {
    channelActivities.set(channelKey, { step, startedAt: start });
    // Sin este corte, el mismo paso se emitiría cinco veces por segundo.
    if (step !== ultimoPaso) {
      ultimoPaso = step;
      onStep?.(step);
    }
  };
  publicar("Analizando tu consulta...");

  while (Date.now() - start < timeoutMs) {
    if (signal?.aborted) {
      channelActivities.delete(channelKey);
      throw new Error("Operación cancelada por el usuario");
    }
    if (existsSync(logPath)) {
      try {
        const raw = await fsPromises.readFile(logPath, "utf-8");
        const lines = raw.split("\n").filter(Boolean);
        let latestEntry: any = null;

        if (lines.length > lastLineCount) {
          lastLineCount = lines.length;
          lastActivityAt = Date.now();
        }

        for (const line of lines) {
          try {
            const entry = JSON.parse(line);
            if (typeof entry.step_index === "number" && entry.step_index >= minStepIndex) {
              latestEntry = entry;

              // Check for fatal agent crashes in transcript
              const contentStr = typeof entry.content === "string" ? entry.content : "";
              const isFatalError =
                (entry.source === "SYSTEM" || entry.type === "CHECKPOINT" || entry.type === "ERROR") &&
                (contentStr.includes("network issue connecting to the server") ||
                  contentStr.includes("Agent terminated due to error") ||
                  contentStr.includes("Error Unknown:"));

              if (isFatalError) {
                channelActivities.delete(channelKey);
                const err: any = new Error(
                  `Antigravity network error: ${contentStr || "Agent terminated due to error"}`,
                );
                err.isAntigravityNetworkError = true;
                throw err;
              }

              if (Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0) {
                const call = entry.tool_calls[0];
                const action =
                  call.toolAction ||
                  call.toolSummary ||
                  `Consultando ${call.toolName || "herramienta"}...`;
                publicar(action);
              } else if (
                entry.source === "MODEL" &&
                entry.type === "PLANNER_RESPONSE" &&
                entry.status === "DONE" &&
                (!Array.isArray(entry.tool_calls) || entry.tool_calls.length === 0)
              ) {
                channelActivities.delete(channelKey);
                if (typeof entry.content === "string" && entry.content.trim().length > 0) {
                  return entry.content;
                }
                // Check if transcript_full.jsonl has the full content if truncated
                const fullLogPath = logPath.replace(/transcript\.jsonl$/, "transcript_full.jsonl");
                if (existsSync(fullLogPath)) {
                  try {
                    const fullRaw = await fsPromises.readFile(fullLogPath, "utf-8");
                    const fullLines = fullRaw.split("\n").filter(Boolean);
                    for (let fi = fullLines.length - 1; fi >= Math.max(0, fullLines.length - 10); fi--) {
                      const lineStr = fullLines[fi];
                      if (!lineStr) continue;
                      const fe = JSON.parse(lineStr);
                      if (fe.step_index === entry.step_index && typeof fe.content === "string" && fe.content.trim().length > 0) {
                        return fe.content;
                      }
                    }
                  } catch {}
                }
                return "Respuesta completada y despachada.";
              }
            }
          } catch (innerErr: any) {
            if (innerErr.isAntigravityNetworkError) throw innerErr;
          }
        }

        // Determinar si el último paso está ejecutando herramienta o esperando aprobación del usuario
        let isWaitingApproval = false;
        let isToolExecuting = false;

        if (latestEntry) {
          const hasToolCalls = Array.isArray(latestEntry.tool_calls) && latestEntry.tool_calls.length > 0;
          const isRunningOrGeneric = latestEntry.status === "RUNNING" || latestEntry.type === "GENERIC";
          if (hasToolCalls || isRunningOrGeneric) {
            isToolExecuting = true;
          }

          if (hasToolCalls) {
            const call = latestEntry.tool_calls[0];
            const requiresApproval =
              call.name === "ask_question" ||
              call.args?.BypassSandbox === true ||
              call.toolName === "ask_question";

            isWaitingApproval = Boolean(requiresApproval);

            const entryTime = latestEntry.created_at ? new Date(latestEntry.created_at).getTime() : start;
            const waitTime = Date.now() - entryTime;

            if (requiresApproval && waitTime > 15_000 && notifiedPermissionStep !== latestEntry.step_index) {
              notifiedPermissionStep = latestEntry.step_index;
              publicar("🔐 Esperando autorización en pantalla...");
              if (conversationId) {
                notifyWhatsApp(
                  conversationId,
                  "🔐 *Antigravity requiere autorización en pantalla*: Hay un comando o acción que solicita permisos de terminal/sandbox en la Mac para continuar. Por favor confirmalo en la IDE para que pueda seguir trabajando.",
                ).catch(() => {});
              }
            }
          }
        }

        // Watchdog de inactividad / cuelgue:
        // Si no hay nueva actividad en transcript por más de 180s (o 360s si hay tool ejecutando) y no está esperando aprobación
        const silenceDuration = Date.now() - lastActivityAt;
        const silenceThreshold = isToolExecuting ? 360_000 : 180_000;
        if (silenceDuration > silenceThreshold && !isWaitingApproval) {
          // Antes de declarar cuelgue, verificar si la última línea del archivo ya es una respuesta completada
          try {
            const lastLine = lines[lines.length - 1];
            if (lastLine) {
              const parsedLast = JSON.parse(lastLine);
              if (
                parsedLast.source === "MODEL" &&
                parsedLast.type === "PLANNER_RESPONSE" &&
                parsedLast.status === "DONE" &&
                (!Array.isArray(parsedLast.tool_calls) || parsedLast.tool_calls.length === 0)
              ) {
                channelActivities.delete(channelKey);
                return typeof parsedLast.content === "string" && parsedLast.content.trim().length > 0
                  ? parsedLast.content
                  : "Respuesta completada y despachada.";
              }
            }
          } catch {}

          channelActivities.delete(channelKey);
          const err: any = new Error(
            `Antigravity inactivo por ${Math.round(silenceDuration / 1000)}s`,
          );
          err.isAntigravityNetworkError = true;
          throw err;
        }
      } catch (readErr: any) {
        if (readErr.isAntigravityNetworkError) throw readErr;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  channelActivities.delete(channelKey);
  const timeoutErr: any = new Error("Tiempo de espera agotado esperando la respuesta de Google Antigravity.");
  timeoutErr.isAntigravityNetworkError = true;
  throw timeoutErr;
}

const conversationQueues = new Map<string, Promise<any>>();
const activeAbortControllers = new Map<string, AbortController>();

async function queryAntigravitySession(
  body: ChatRequestBody,
  onStep?: (step: string) => void,
): Promise<string> {
  const channelKey = body.channelId || body.conversationId || "general";
  const existingConvId = body.conversationId || getStoredConversationId(channelKey);
  const lockKey = existingConvId || channelKey;

  const abortController = new AbortController();
  activeAbortControllers.set(lockKey, abortController);

  const previousTask = conversationQueues.get(lockKey) || Promise.resolve();
  let release: () => void;
  const currentTask = new Promise<void>((res) => { release = res; });
  conversationQueues.set(lockKey, previousTask.then(() => currentTask).catch(() => currentTask));

  try {
    await previousTask;
    if (abortController.signal.aborted) {
      throw new Error("Operación cancelada por el usuario");
    }
    return await executeQuerySession(body, onStep, channelKey, existingConvId, abortController.signal);
  } finally {
    if (activeAbortControllers.get(lockKey) === abortController) {
      activeAbortControllers.delete(lockKey);
    }
    release!();
    if (conversationQueues.get(lockKey) === currentTask) {
      conversationQueues.delete(lockKey);
    }
  }
}

let cachedRpcBaseUrl: string | null = null;

async function getWorkingRpcBaseUrl(csrfToken: string): Promise<string> {
  if (cachedRpcBaseUrl) {
    return cachedRpcBaseUrl;
  }

  const env = getAntigravityEnv();
  const candidates: string[] = [];

  if (env.ANTIGRAVITY_LS_ADDRESS) {
    const addr = env.ANTIGRAVITY_LS_ADDRESS.replace("localhost", "127.0.0.1");
    candidates.push(`http://${addr}`, `https://${addr}`);
  }

  try {
    const psOut = execSync('ps aux | grep -i "[l]anguage_server"', { encoding: "utf-8" });
    const serverLine = psOut.split("\n").find((l) => {
      const exe = l.trim().split(/\s+/)[10];
      return Boolean(exe && exe.endsWith("/language_server") && exe.includes("Antigravity"));
    });
    if (serverLine) {
      const matchPid = serverLine.match(/^\S+\s+(\d+)/);
      if (matchPid && matchPid[1]) {
        const pid = matchPid[1];
        const lsofOut = execSync(`lsof -p ${pid} -i -a -n -P | grep LISTEN`, { encoding: "utf-8" });
        const portMatches = Array.from(lsofOut.matchAll(/127\.0\.0\.1:(\d+)/g));
        for (const m of portMatches) {
          if (m[1]) {
            candidates.push(`http://127.0.0.1:${m[1]}`);
            candidates.push(`https://127.0.0.1:${m[1]}`);
          }
        }
      }
    }
  } catch {}

  for (const base of candidates) {
    try {
      const url = `${base}/exa.language_server_pb.LanguageServerService/GetTokenBase`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-codeium-csrf-token": csrfToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(2000),
      });
      if (res.status === 200 || res.status === 400) {
        cachedRpcBaseUrl = base;
        return base;
      }
    } catch {
      // Probar siguiente endpoint
    }
  }
  throw new Error("No se pudo conectar a ningún endpoint RPC de language_server");
}

async function sendUserCascadeMessageRpc(
  cascadeId: string,
  text: string,
  signal?: AbortSignal,
  images?: Array<{ base64Data: string; mimeType: string; caption?: string; uri?: string }>,
): Promise<boolean> {
  const env = getAntigravityEnv();
  const csrfToken = env.ANTIGRAVITY_CSRF_TOKEN;
  if (!csrfToken) {
    throw new Error("No ANTIGRAVITY_CSRF_TOKEN available");
  }

  let baseUrl: string;
  try {
    baseUrl = await getWorkingRpcBaseUrl(csrfToken);
  } catch (err: any) {
    cachedRpcBaseUrl = null;
    throw err;
  }

  const mediaItems: Array<{ mimeType: string; uri: string; inlineData?: string; thumbnail?: string; description?: string }> = [];
  const imageItems: Array<{ base64Data: string; mimeType: string; caption?: string; uri?: string }> = [];

  if (images && images.length > 0) {
    for (const img of images) {
      if (!img.base64Data) continue;
      try {
        const saveUrl = `${baseUrl}/exa.language_server_pb.LanguageServerService/SaveMediaAsArtifact`;
        const saveRes = await fetch(saveUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-codeium-csrf-token": csrfToken,
          },
          body: JSON.stringify({
            media: {
              mimeType: img.mimeType,
              inlineData: img.base64Data,
              thumbnail: img.base64Data,
              description: img.caption || "image.jpg",
            },
          }),
          signal: signal || AbortSignal.timeout(10000),
        });

        if (saveRes.ok) {
          const saveJson: any = await saveRes.json();
          const savedUri = saveJson.uri;
          mediaItems.push({
            mimeType: img.mimeType,
            uri: savedUri,
            inlineData: img.base64Data,
            thumbnail: img.base64Data,
            description: img.caption || "image.jpg",
          });
          imageItems.push({
            base64Data: img.base64Data,
            mimeType: img.mimeType,
            caption: img.caption || "image.jpg",
            uri: savedUri,
          });
          console.log(`[antigravity-bridge] Imagen guardada como artefacto nativo en: ${savedUri}`);
        } else {
          const errText = await saveRes.text();
          console.warn(`[antigravity-bridge] SaveMediaAsArtifact HTTP ${saveRes.status}: ${errText}`);
        }
      } catch (err: any) {
        console.warn(`[antigravity-bridge] Error en SaveMediaAsArtifact: ${err.message}`);
      }
    }
  }

  // Obtener cascadeConfig de la sesión existente para preservar el modelo activo y evitar
  // el error fatal "neither PlanModel nor RequestedModel specified" en el executor
  let cascadeConfig: any = null;
  try {
    const metaUrl = `${baseUrl}/exa.language_server_pb.LanguageServerService/GetCascadeTrajectoryExecutorMetadatas`;
    const metaRes = await fetch(metaUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-codeium-csrf-token": csrfToken,
      },
      body: JSON.stringify({ cascadeId }),
      signal: AbortSignal.timeout(3000),
    });
    if (metaRes.ok) {
      const metaJson: any = await metaRes.json();
      const metas = metaJson.executorMetadata;
      if (Array.isArray(metas) && metas.length > 0) {
        const lastMeta = metas[metas.length - 1];
        if (lastMeta?.cascadeConfig) {
          cascadeConfig = lastMeta.cascadeConfig;
        }
      }
    }
  } catch (err: any) {
    console.warn(`[antigravity-bridge] Error obteniendo executor metadata para cascadeConfig: ${err.message}`);
  }

  // Fallback seguro: si no hay metadata previa o falló, configurar modelo estándar para evitar "neither PlanModel nor RequestedModel specified"
  if (!cascadeConfig || !cascadeConfig.plannerConfig?.requestedModel) {
    cascadeConfig = {
      plannerConfig: {
        planModel: "MODEL_PLACEHOLDER_M318",
        requestedModel: {
          model: "MODEL_PLACEHOLDER_M318",
        },
      },
    };
  }

  const payload: any = {
    cascadeId,
    items: [{ text }],
    cascadeConfig,
  };
  if (mediaItems.length > 0) {
    payload.media = mediaItems;
  }
  if (imageItems.length > 0) {
    payload.images = imageItems;
  }

  const sendUrl = `${baseUrl}/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage`;
  try {
    const sendRes = await fetch(sendUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-codeium-csrf-token": csrfToken,
      },
      body: JSON.stringify(payload),
      signal: signal || AbortSignal.timeout(10000),
    });

    if (!sendRes.ok) {
      const errText = await sendRes.text();
      cachedRpcBaseUrl = null;
      throw new Error(`SendUserCascadeMessage HTTP ${sendRes.status}: ${errText}`);
    }

    return true;
  } catch (err: any) {
    cachedRpcBaseUrl = null;
    throw err;
  }
}

async function executeQuerySession(
  body: ChatRequestBody,
  onStep: ((step: string) => void) | undefined,
  channelKey: string,
  existingConvId: string | null,
  signal?: AbortSignal,
): Promise<string> {
  const home = os.homedir();
  const agentApiBin = path.join(home, ".gemini", "antigravity", "bin", "agentapi");

  // 1. Intentar enviar a conversación existente si ya fue creada
  if (existingConvId) {
    const logPath = path.join(
      home,
      ".gemini",
      "antigravity",
      "brain",
      existingConvId,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );

    if (existsSync(logPath)) {
      const msg = formatLatestTurnForAgent(body);
      const MAX_RETRIES = 2; // Permitir 1 auto-recuperación transparente si Antigravity tiene micro-corte
      let attempt = 0;

      while (attempt < MAX_RETRIES) {
        attempt++;
        const lastStep = await getHighestStepIndex(logPath);
        channelActivities.set(channelKey, {
          step: attempt > 1 ? "Reintentando ejecución tras micro-corte..." : "Enviando mensaje al asistente...",
          startedAt: Date.now(),
        });

        const messageToSend = attempt === 1 ? msg : "continuar";
        const imagesToSend = attempt === 1 ? body.images : undefined;

        let envioOk = false;
        try {
          // 1. Intentar primero como mensaje de usuario nativo (USER_INPUT) vía Connect-RPC SendUserCascadeMessage
          await sendUserCascadeMessageRpc(existingConvId, messageToSend, signal, imagesToSend);
          envioOk = true;
          console.log(`[antigravity-bridge] Mensaje enviado como USER_INPUT nativo (RPC) a conv ${existingConvId} (intento ${attempt})`);
        } catch (rpcErr: any) {
          console.warn(
            `[antigravity-bridge] Falló SendUserCascadeMessage vía RPC (${rpcErr.message}), usando fallback agentapi send-message...`,
          );
          try {
            await execFilePromise(agentApiBin, ["send-message", existingConvId, messageToSend], false, undefined, signal);
            envioOk = true;
          } catch (sendErr: any) {
            console.warn(
              `[antigravity-bridge] Falló también fallback send-message en conv ${existingConvId}:`,
              sendErr,
            );
          }
        }

        if (envioOk) {
          try {
            return await waitForResponse(logPath, lastStep + 1, channelKey, 300_000, onStep, existingConvId, signal);
          } catch (waitErr: any) {
            if (signal?.aborted) {
              throw waitErr;
            }

            if (attempt < MAX_RETRIES) {
              console.warn(
                `[antigravity-bridge] Intento ${attempt} falló (${waitErr.message}) en conv ${existingConvId}. Intentando auto-recuperación transparente...`,
              );
              continue;
            }

            // Si se agotaron los intentos:
            if (waitErr.isAntigravityNetworkError || attempt >= MAX_RETRIES || waitErr.message?.includes("Tiempo de espera agotado")) {
              console.error(
                `[antigravity-bridge] Error persistente tras ${attempt} intentos en conv ${existingConvId}: ${waitErr.message}`,
              );
              channelActivities.delete(channelKey);

              // Comprobar si el asistente en realidad ya respondió exitosamente en los últimos pasos
              let alreadyAnswered = false;
              try {
                const raw = await fsPromises.readFile(logPath, "utf-8");
                const allLines = raw.split("\n").filter(Boolean);
                for (let i = allLines.length - 1; i >= Math.max(0, allLines.length - 10); i--) {
                  const line = allLines[i];
                  if (!line) continue;
                  const entry = JSON.parse(line);
                  if (
                    entry.source === "MODEL" &&
                    entry.type === "PLANNER_RESPONSE" &&
                    entry.status === "DONE" &&
                    typeof entry.content === "string" &&
                    entry.content.trim().length > 0
                  ) {
                    alreadyAnswered = true;
                    break;
                  }
                }
              } catch {}

              if (!alreadyAnswered) {
                console.warn(
                  `[antigravity-bridge] Enviando alerta de fallo a WhatsApp para conv ${existingConvId}...`,
                );
                notifyWhatsApp(
                  existingConvId,
                  "⚠️ *Antigravity no pudo completar la respuesta*: El motor del agente se detuvo o excedió el tiempo de espera. Podés enviar *continuar* para reanudar la ejecución.",
                ).catch(() => {});
              } else {
                console.log(`[antigravity-bridge] Omitiendo alerta a WhatsApp en ${existingConvId} porque el asistente ya respondió exitosamente.`);
              }
            }
            throw waitErr;
          }
        }
      }
    }
  }

  // 2. Si no existía o falló, crear conversación inicial con prompt completo
  let modelFlag = "flash";
  const rawModel = (body.model || "").toLowerCase();
  if (rawModel.includes("pro")) {
    modelFlag = "pro";
  } else if (rawModel.includes("lite")) {
    modelFlag = "flash_lite";
  } else {
    modelFlag = "flash";
  }

  const fullPrompt = formatFullPromptForAgent(body);
  const title = `[WhatsApp] ${channelKey.length > 20 ? channelKey.slice(0, 20) : channelKey}`;
  channelActivities.set(channelKey, { step: `Iniciando sesión con ${modelFlag}...`, startedAt: Date.now() });

  const { stdout } = await execFilePromise(agentApiBin, [
    "new-conversation",
    `--model=${modelFlag}`,
    `--title=${title}`,
    fullPrompt,
  ], false, undefined, signal);

  const parsed = JSON.parse(stdout);
  const newConvId = parsed.response?.newConversation?.conversationId;
  if (!newConvId) {
    channelActivities.delete(channelKey);
    throw new Error(`No se obtuvo conversationId de agentapi: ${stdout}`);
  }

  storeConversationId(channelKey, newConvId);

  const logPath = path.join(
    home,
    ".gemini",
    "antigravity",
    "brain",
    newConvId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );

  try {
    return await waitForResponse(logPath, 0, channelKey, 300_000, onStep, newConvId, signal);
  } catch (initErr: any) {
    if (signal?.aborted) throw initErr;
    console.warn(`[antigravity-bridge] Error en waitForResponse al inicializar sesión: ${initErr.message}`);
    throw initErr;
  }
}

const server = createServer(async (req, res) => {
  sendCors(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  // Healthcheck endpoint
  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        service: "antigravity-local-bridge",
        status: "ready",
        port: PORT,
        session: "active",
        timestamp: new Date().toISOString(),
      }),
    );
    return;
  }

  // GET /v1/activity endpoint
  if (req.method === "GET" && url.pathname === "/v1/activity") {
    const channelId = url.searchParams.get("channelId") || "general";
    const act = channelActivities.get(channelId);
    res.writeHead(200, { "Content-Type": "application/json" });
    if (act) {
      res.end(
        JSON.stringify({
          active: true,
          step: act.step,
          elapsedSeconds: Math.round((Date.now() - act.startedAt) / 1000),
        }),
      );
    } else {
      res.end(JSON.stringify({ active: false }));
    }
    return;
  }

  // POST /v1/cancel endpoint - Cancela de inmediato una tarea en curso y libera la cola
  if (req.method === "POST" && url.pathname === "/v1/cancel") {
    try {
      const body = await parseJsonBody<{ conversationId?: string; channelId?: string }>(req);
      const channelKey = body.channelId || body.conversationId || "general";
      const existingConvId = body.conversationId || getStoredConversationId(channelKey);
      const lockKey = existingConvId || channelKey;

      const controller = activeAbortControllers.get(lockKey);
      let aborted = false;
      if (controller) {
        controller.abort();
        activeAbortControllers.delete(lockKey);
        aborted = true;
      }
      channelActivities.delete(channelKey);

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, aborted, lockKey }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  // GET /v1/projects endpoint - Lista los proyectos configurados en Antigravity
  if (req.method === "GET" && url.pathname === "/v1/projects") {
    try {
      const projectsDir = path.join(os.homedir(), ".gemini", "config", "projects");
      const list: Array<{ id: string; name: string; folders: string[] }> = [];
      if (existsSync(projectsDir)) {
        const files = (await fsPromises.readdir(projectsDir)).filter(f => f.endsWith(".json") && f !== "outside-of-project.json");
        for (const file of files) {
          try {
            const raw = await fsPromises.readFile(path.join(projectsDir, file), "utf-8");
            const parsed = JSON.parse(raw);
            const resources = parsed.projectResources?.resources || [];
            const folders = resources.map((r: any) => r.gitFolder?.folderUri || r.folder?.folderUri || r.folderUri).filter(Boolean);
            list.push({
              id: parsed.id || file.replace(".json", ""),
              name: parsed.name || "Unnamed",
              folders,
            });
          } catch {}
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, projects: list }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  // POST /v1/chat endpoint
  if (req.method === "POST" && url.pathname === "/v1/chat") {
    try {
      const body = await parseJsonBody<ChatRequestBody>(req);
      const isStream = Boolean(body.stream);

      if (isStream) {
        // La cabecera SSE se manda ANTES de consultar, no después. Antes se
        // esperaba la respuesta ENTERA y recién ahí se partía el texto ya
        // terminado en palabras con un `setTimeout(12)`: un efecto de tipeo
        // falso, después de varios minutos de pantalla muda. Ahora el canal
        // queda abierto desde el arranque y los pasos reales del agente salen
        // a medida que ocurren.
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });

        // Latido: sin tráfico, un proxy o el propio cliente pueden cortar una
        // conexión que está viva pero callada mientras el agente piensa.
        const latido = setInterval(() => {
          res.write(": keep-alive\n\n");
        }, 15_000);

        try {
          const answer = await queryAntigravitySession(body, (step) => {
            res.write(`data: ${JSON.stringify({ step })}\n\n`);
          });

          const words = answer.split(" ");
          for (const word of words) {
            res.write(`data: ${JSON.stringify({ delta: word + " " })}\n\n`);
          }

          res.write(
            `data: ${JSON.stringify({
              stopReason: "end_turn",
              usage: { inputTokens: 50, outputTokens: words.length * 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
            })}\n\n`,
          );
        } catch (streamErr) {
          // La cabecera ya salió, así que un `writeHead(500)` acá tira
          // "Cannot set headers after they are sent" y el cliente se queda
          // colgado sin saber qué pasó. El error viaja como evento.
          console.error("[antigravity-bridge] error durante el stream:", streamErr);
          res.write(
            `data: ${JSON.stringify({ error: String(streamErr), stopReason: "error" })}\n\n`,
          );
        } finally {
          clearInterval(latido);
        }

        res.write("data: [DONE]\n\n");
        res.end();
      } else {
        const answer = await queryAntigravitySession(body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            text: answer,
            toolCalls: [],
            stopReason: "end_turn",
            // TODO: el uso es estimado — `agentapi` no devuelve tokens. Enteros
            // sí o sí: esto termina en `AiCall.inputTokens/outputTokens` y de ahí
            // sale el costo, que en el repo es entero (centavos) siempre.
            usage: {
              inputTokens: 50,
              outputTokens: Math.round(answer.length / 4),
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
          }),
        );
      }
    } catch (err) {
      console.error("[antigravity-bridge] error en /v1/chat:", err);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  // POST /v1/extract endpoint
  if (req.method === "POST" && url.pathname === "/v1/extract") {
    try {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          json: { ok: true, source: "antigravity-bridge" },
          stopReason: "end_turn",
          usage: { inputTokens: 30, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0 },
        }),
      );
    } catch (err) {
      console.error("[antigravity-bridge] error en /v1/extract:", err);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(PORT, HOST, () => {
  console.info(`[antigravity-bridge] Servidor escuchando en http://${HOST}:${PORT}`);
});
