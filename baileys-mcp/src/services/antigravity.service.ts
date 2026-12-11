import { execFile, execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { db } from '../db/database.js';
import { PresenceService } from './presence.service.js';
import { LiveProgressService } from './liveProgress.service.js';

const execFileAsync = promisify(execFile);

export interface AntigravityProjectSummary {
  id: string;
  name: string;
  folders: string[];
  allowCount: number;
  denyCount: number;
  file: string;
}

export interface AntigravityTaskInfo {
  taskId: string;
  type: 'cron' | 'timer' | 'command';
  status: 'active' | 'cancelled' | 'fired' | 'completed' | 'stopped_by_restart';
  cronExpression?: string;
  expectedFireAt?: string;
  nextFireTime?: string;
  iterations?: number;
  lastTriggeredAt?: string;
  prompt?: string;
  commandSnippet?: string;
  logFileSize: number;
  updatedAt: number;
}

export interface ConversationStatusSummary {
  conversationId: string;
  exists: boolean;
  isCurrentlyBusy: boolean;
  currentAction?: string;
  lastStepIndex?: number;
  lastStepTimestamp?: string;
  hasServerRestartNotice: boolean;
  lastServerRestartTimestamp?: string;
  tasks: AntigravityTaskInfo[];
  cronsCount: number;
  activeCronsCount: number;
  timersCount: number;
  activeTimersCount: number;
  commandsCount: number;
}

export class AntigravityService {
  private static PROJECTS_CONFIG_DIR = path.join(os.homedir(), '.gemini', 'config', 'projects');
  private static PROJECTS_JSON_FILE = path.join(os.homedir(), '.gemini', 'projects.json');
  private static CONV_PROJECTS_FILE = path.join(os.homedir(), '.gemini', 'antigravity', '.conversation-projects.json');
  private static BRIDGE_CHANNELS_FILE = path.join(os.homedir(), '.gemini', 'antigravity', '.bridge-channels.json');
  private static AGENT_API_BIN = path.join(os.homedir(), '.gemini', 'antigravity', 'bin', 'agentapi');
  private static ACTIVE_ENV_FILE = path.join(os.homedir(), '.gemini', 'antigravity', '.active-env.json');

  public static detectActiveLanguageServer(): { address?: string; csrfToken?: string } | null {
    try {
      const psOut = execSync('ps aux | grep -i "[l]anguage_server"', { encoding: 'utf-8' });
      const serverLine = psOut.split('\n').find((l) => {
        const exe = l.trim().split(/\s+/)[10];
        return Boolean(exe && exe.endsWith('/language_server') && exe.includes('Antigravity'));
      });
      if (!serverLine) return null;

      const matchPid = serverLine.match(/^\S+\s+(\d+)/);
      const matchToken = serverLine.match(/--csrf_token\s+([a-zA-Z0-9-]+)/);
      if (!matchPid || !matchPid[1]) return null;

      const pid = matchPid[1];
      const csrfToken = matchToken?.[1];

      const lsofOut = execSync(`lsof -p ${pid} -i -a -n -P | grep LISTEN`, { encoding: 'utf-8' });
      const portMatches = Array.from(lsofOut.matchAll(/127\.0\.0\.1:(\d+)/g));
      const ports: string[] = [];
      for (const m of portMatches) {
        if (m[1] && !ports.includes(m[1])) ports.push(m[1]);
      }
      if (ports.length === 0) return null;

      const ordered = [ports[1], ports[0], ...ports.slice(2)].filter(Boolean);
      const address = `localhost:${ordered[0]}`;
      return { address, csrfToken };
    } catch {
      return null;
    }
  }

  public static getAntigravityEnv(overrideProjectId?: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (!env.HOME) env.HOME = os.homedir();
    if (!env.PATH) env.PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';

    // Prioritize overrideProjectId, then active process environment project ID
    let activeProjectId = overrideProjectId || process.env.ANTIGRAVITY_PROJECT_ID;

    if (!overrideProjectId && existsSync(this.ACTIVE_ENV_FILE)) {
      try {
        const saved = JSON.parse(readFileSync(this.ACTIVE_ENV_FILE, 'utf-8'));
        if (saved.ANTIGRAVITY_LS_ADDRESS && !env.ANTIGRAVITY_LS_ADDRESS) {
          env.ANTIGRAVITY_LS_ADDRESS = saved.ANTIGRAVITY_LS_ADDRESS;
        }
        if (saved.ANTIGRAVITY_CSRF_TOKEN && !env.ANTIGRAVITY_CSRF_TOKEN) {
          env.ANTIGRAVITY_CSRF_TOKEN = saved.ANTIGRAVITY_CSRF_TOKEN;
        }
        if (!activeProjectId && saved.ANTIGRAVITY_PROJECT_ID) {
          activeProjectId = saved.ANTIGRAVITY_PROJECT_ID;
        }
      } catch {}
    }

    const detected = this.detectActiveLanguageServer();
    if (detected) {
      if (detected.address) env.ANTIGRAVITY_LS_ADDRESS = detected.address;
      if (detected.csrfToken) env.ANTIGRAVITY_CSRF_TOKEN = detected.csrfToken;
    }

    env.ANTIGRAVITY_PROJECT_ID = activeProjectId || process.env.ANTIGRAVITY_PROJECT_ID || '';
    return env;
  }

  public static listProjects(query?: string): AntigravityProjectSummary[] {
    const results: AntigravityProjectSummary[] = [];

    if (existsSync(this.PROJECTS_CONFIG_DIR)) {
      const files = readdirSync(this.PROJECTS_CONFIG_DIR).filter(
        (f) => f.endsWith('.json') && f !== 'outside-of-project.json'
      );

      for (const file of files) {
        try {
          const fullPath = path.join(this.PROJECTS_CONFIG_DIR, file);
          const raw = readFileSync(fullPath, 'utf-8');
          const cfg = JSON.parse(raw);
          const id = cfg.id || file.replace('.json', '');
          const name = cfg.name || 'Unnamed';

          const resources = cfg.projectResources?.resources || [];
          const folders: string[] = [];
          for (const r of resources) {
            if (r.gitFolder?.folderUri) folders.push(r.gitFolder.folderUri);
            else if (r.folder?.folderUri) folders.push(r.folder.folderUri);
            else if (r.folderUri) folders.push(r.folderUri);
          }

          const grants = cfg.permissionGrants?.permissionGrants || {};
          const allowCount = Array.isArray(grants.allow) ? grants.allow.length : 0;
          const denyCount = Array.isArray(grants.deny) ? grants.deny.length : 0;

          if (
            !query ||
            name.toLowerCase().includes(query.toLowerCase()) ||
            id.toLowerCase().includes(query.toLowerCase())
          ) {
            results.push({
              id,
              name,
              folders,
              allowCount,
              denyCount,
              file,
            });
          }
        } catch {}
      }
    }

    results.sort((a, b) => a.name.localeCompare(b.name));
    return results;
  }

  public static async createConversation(options: {
    projectId: string;
    prompt: string;
    title?: string;
    model?: 'flash_lite' | 'flash' | 'pro';
    linkChatJid?: string;
    linkChatName?: string;
    senderAccount?: string;
  }): Promise<{
    success: boolean;
    conversationId: string;
    projectId: string;
    title: string;
    model: string;
    linkedChat: string | null;
    conversationUri: string;
  }> {
    const { projectId, prompt, title, model = 'flash', linkChatJid, linkChatName, senderAccount = 'secundaria' } = options;

    if (!projectId) throw new Error('Missing projectId');
    if (!prompt) throw new Error('Missing prompt');

    const rawTitle = title || `[Antigravity] ${projectId.slice(0, 8)}`;
    const safeFlagTitle = rawTitle.replace(/[^a-zA-Z0-9_-]/g, '_');

    const args = [
      'new-conversation',
      `--model=${model}`,
      `--title=${safeFlagTitle}`,
      prompt,
    ];

    const env = this.getAntigravityEnv(projectId);
    env.ANTIGRAVITY_PROJECT_ID = projectId;
    const { stdout } = await execFileAsync(this.AGENT_API_BIN, args, { env });
    let convId: string | null = null;
    try {
      const parsed = JSON.parse(stdout);
      convId = parsed.response?.newConversation?.conversationId || null;
    } catch {
      throw new Error(`Failed to parse agentapi output: ${stdout}`);
    }

    if (!convId) {
      throw new Error(`agentapi did not return conversationId: ${stdout}`);
    }

    // 1. Map target project in .conversation-projects.json
    try {
      let mapping: Record<string, string> = {};
      if (existsSync(this.CONV_PROJECTS_FILE)) {
        try {
          mapping = JSON.parse(readFileSync(this.CONV_PROJECTS_FILE, 'utf-8'));
        } catch {}
      }
      mapping[convId] = projectId;
      writeFileSync(this.CONV_PROJECTS_FILE, JSON.stringify(mapping, null, 2), 'utf-8');
    } catch (err: any) {
      console.warn(`[AntigravityService] Failed to write .conversation-projects.json: ${err.message}`);
    }

    // 2. Link WhatsApp chat / group if provided
    if (linkChatJid) {
      try {
        let bridgeMapping: Record<string, string> = {};
        if (existsSync(this.BRIDGE_CHANNELS_FILE)) {
          try {
            bridgeMapping = JSON.parse(readFileSync(this.BRIDGE_CHANNELS_FILE, 'utf-8'));
          } catch {}
        }
        bridgeMapping[`whatsapp-group-${linkChatJid}`] = convId;
        bridgeMapping[linkChatJid] = convId;
        writeFileSync(this.BRIDGE_CHANNELS_FILE, JSON.stringify(bridgeMapping, null, 2), 'utf-8');
      } catch (err: any) {
        console.warn(`[AntigravityService] Failed to write .bridge-channels.json: ${err.message}`);
      }

      // Save in SQLite db
      try {
        db.saveAntigravityLink({
          groupJid: linkChatJid,
          groupName: linkChatName || linkChatJid,
          conversationId: convId,
          senderAccount,
          isActive: true,
        });
      } catch (err: any) {
        console.warn(`[AntigravityService] Failed to save link in DB: ${err.message}`);
      }
    }

    return {
      success: true,
      conversationId: convId,
      projectId,
      title: rawTitle,
      model,
      linkedChat: linkChatJid || null,
      conversationUri: `conversation://${convId}`,
    };
  }

  private static readTranscriptTail(filePath: string, maxBytes = 128 * 1024): string {
    if (!existsSync(filePath)) return '';
    try {
      const stat = statSync(filePath);
      const bytesToRead = Math.min(stat.size, maxBytes);
      const buffer = Buffer.alloc(bytesToRead);
      const fd = openSync(filePath, 'r');
      readSync(fd, buffer, 0, bytesToRead, stat.size - bytesToRead);
      closeSync(fd);
      return buffer.toString('utf-8');
    } catch {
      return '';
    }
  }

  /**
   * Inspects an Antigravity conversation's tasks, crons, timers, background commands, and live status.
   */
  public static getConversationTasks(conversationId: string): ConversationStatusSummary {
    const baseBrainDir = existsSync(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'))
      ? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')
      : path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    const brainDir = path.join(baseBrainDir, conversationId);
    const exists = existsSync(brainDir);

    let isCurrentlyBusy = false;
    let currentAction: string | undefined;
    let lastStepIndex: number | undefined;
    let lastStepTimestamp: string | undefined;
    let hasServerRestartNotice = false;
    let lastServerRestartTimestamp: string | undefined;

    // 1. Check in-memory live progress and presence trackers first
    try {
      const activeTracker = LiveProgressService.getActiveTracker(conversationId);
      if (activeTracker) {
        isCurrentlyBusy = true;
        currentAction = activeTracker.currentAction;
      }
    } catch {}


    // 2. Inspect transcript.jsonl tail
    const transcriptPath = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(transcriptPath)) {
      try {
        const tailContent = this.readTranscriptTail(transcriptPath, 128 * 1024);
        const lines = tailContent.split('\n').filter((l) => l.trim().length > 0);

        const parsedSteps: any[] = [];
        for (const line of lines) {
          try {
            parsedSteps.push(JSON.parse(line));
          } catch {}
        }

        if (parsedSteps.length > 0) {
          const latestStep = parsedSteps[parsedSteps.length - 1];
          if (latestStep.step_index !== undefined) {
            lastStepIndex = latestStep.step_index;
            lastStepTimestamp = latestStep.created_at;
          }

          // Check server restart notice scanning backwards
          for (let i = parsedSteps.length - 1; i >= 0; i--) {
            const step = parsedSteps[i];
            const rawContent = typeof step.content === 'string' ? step.content : '';
            if (
              rawContent.includes('All your subagents and background tasks have been stopped due to server restart') ||
              rawContent.includes('stopped due to server restart')
            ) {
              hasServerRestartNotice = true;
              if (!lastServerRestartTimestamp) {
                lastServerRestartTimestamp = step.created_at;
              }
              break;
            }
          }

          // Evaluate busy state if not already set from active in-memory tracker
          if (!isCurrentlyBusy) {
            const stepTime = latestStep.created_at ? new Date(latestStep.created_at).getTime() : 0;
            const timeSinceLatest = Date.now() - stepTime;
            // Consider active if activity happened within the last 4 minutes (240s)
            const isRecent = stepTime > 0 && timeSinceLatest < 240 * 1000;

            // A turn is only truly done when the latest step is MODEL PLANNER_RESPONSE with DONE status and NO tool calls
            const isFinalModelResponse =
              latestStep.source === 'MODEL' &&
              latestStep.type === 'PLANNER_RESPONSE' &&
              latestStep.status === 'DONE' &&
              (!Array.isArray(latestStep.tool_calls) || latestStep.tool_calls.length === 0);

            if (isRecent && !isFinalModelResponse) {
              isCurrentlyBusy = true;

              // Find the most descriptive action by scanning backwards from latest step
              for (let k = parsedSteps.length - 1; k >= Math.max(0, parsedSteps.length - 20); k--) {
                const s = parsedSteps[k];
                if (Array.isArray(s.tool_calls) && s.tool_calls.length > 0) {
                  const tc = s.tool_calls[0];
                  let tcArgs = tc.args || {};
                  if (typeof tcArgs === 'string') {
                    try {
                      tcArgs = JSON.parse(tcArgs);
                    } catch {}
                  }

                  const rawAction = tcArgs.toolAction || tcArgs.toolSummary || tcArgs.Description;
                  if (rawAction) {
                    currentAction = typeof rawAction === 'string' ? rawAction.replace(/^"|"$/g, '').trim() : String(rawAction);
                    break;
                  } else if (tc.name === 'run_command') {
                    const cmd = (tcArgs.CommandLine || '').replace(/^"|"$/g, '').trim();
                    const preview = cmd.length > 50 ? cmd.slice(0, 47) + '...' : cmd;
                    currentAction = `⚙️ Ejecutando: \`${preview}\``;
                    break;
                  } else if (tc.name === 'replace_file_content' || tc.name === 'write_to_file') {
                    const file = tcArgs.TargetFile ? path.basename(tcArgs.TargetFile.replace(/^"|"$/g, '')) : 'archivo';
                    currentAction = `📝 Modificando \`${file}\``;
                    break;
                  } else if (tc.name === 'view_file') {
                    const file = tcArgs.AbsolutePath ? path.basename(tcArgs.AbsolutePath.replace(/^"|"$/g, '')) : 'archivo';
                    currentAction = `📖 Leyendo \`${file}\``;
                    break;
                  } else if (tc.name === 'grep_search' || tc.name === 'find_by_name') {
                    const q = (tcArgs.Query || tcArgs.Pattern || '').replace(/^"|"$/g, '').trim();
                    const preview = q.length > 30 ? q.slice(0, 27) + '...' : q;
                    currentAction = `🔍 Buscando \`${preview}\``;
                    break;
                  } else {
                    currentAction = tc.name ? `🛠️ Ejecutando ${tc.name}` : undefined;
                    break;
                  }
                } else if (s.type === 'USER_INPUT') {
                  currentAction = '🧠 Pensando respuesta...';
                  break;
                }
              }

              if (!currentAction) {
                if (latestStep.type === 'GENERIC') {
                  currentAction = 'Procesando resultado de herramienta...';
                } else {
                  currentAction = 'Procesando tarea...';
                }
              }
            }
          }
        }
      } catch (err: any) {
        console.warn(`[AntigravityService] Error reading transcript tail for ${conversationId}: ${err.message}`);
      }
    }

    // 3. Inspect tasks folder: .system_generated/tasks
    const tasksDir = path.join(brainDir, '.system_generated', 'tasks');
    const tasks: AntigravityTaskInfo[] = [];

    if (existsSync(tasksDir)) {
      try {
        const fileNames = readdirSync(tasksDir).filter((f) => f.startsWith('task-') && f.endsWith('.log'));

        for (const f of fileNames) {
          try {
            const fullPath = path.join(tasksDir, f);
            const stat = statSync(fullPath);
            const content = readFileSync(fullPath, 'utf-8');
            const taskId = f.replace('.log', '');

            if (content.includes('Successfully scheduled cron job.')) {
              // Cron task
              const cronExprMatch = content.match(/Cron Expression:\s*([^\r\n]+)/);
              const cronExpression = cronExprMatch ? cronExprMatch[1].trim() : undefined;

              const promptMatch = content.match(/Prompt:\s*([\s\S]*?)(?=\n\[\d{4}-\d{2}-\d{2}|\n\n|$)/);
              const prompt = promptMatch ? promptMatch[1].trim() : undefined;

              // Iterations count & last trigger
              const triggerMatches = Array.from(content.matchAll(/\[(.*?)\]\s*Cron triggered \(iteration (\d+)\)/g));
              const iterations =
                triggerMatches.length > 0 ? parseInt(triggerMatches[triggerMatches.length - 1][2], 10) : 0;
              const lastTriggeredAt =
                triggerMatches.length > 0 ? triggerMatches[triggerMatches.length - 1][1] : undefined;

              // Next fire time
              const nextFireMatches = Array.from(content.matchAll(/Next (?:scheduled )?fire time:\s*([^\r\n]+)/g));
              const nextFireTime =
                nextFireMatches.length > 0 ? nextFireMatches[nextFireMatches.length - 1][1].trim() : undefined;

              // Cancellation check
              const cancelledMatch = content.match(/Cron schedule cancelled/i);
              let status: AntigravityTaskInfo['status'] = 'active';

              if (cancelledMatch) {
                status = 'cancelled';
              } else if (hasServerRestartNotice) {
                const restartTime = lastServerRestartTimestamp ? new Date(lastServerRestartTimestamp).getTime() : 0;
                const lastTriggerTime = lastTriggeredAt
                  ? new Date(lastTriggeredAt).getTime()
                  : stat.birthtimeMs || stat.mtimeMs;
                if (restartTime > lastTriggerTime) {
                  status = 'stopped_by_restart';
                }
              }

              tasks.push({
                taskId,
                type: 'cron',
                status,
                cronExpression,
                nextFireTime,
                iterations,
                lastTriggeredAt,
                prompt,
                logFileSize: stat.size,
                updatedAt: stat.mtimeMs,
              });
            } else if (
              content.includes('Successfully scheduled one-shot timer.') ||
              content.includes('Successfully scheduled timer.')
            ) {
              // Timer task
              const expectedMatch = content.match(/(?:Expected to fire at|Expiry):\s*([^\r\n]+)/);
              const expectedFireAt = expectedMatch ? expectedMatch[1].trim() : undefined;

              const promptMatch = content.match(
                /Prompt:\s*([\s\S]*?)(?=\n\[\d{4}-\d{2}-\d{2}|\nEarly Termination|\n\n|$)/
              );
              const prompt = promptMatch ? promptMatch[1].trim() : undefined;

              let status: AntigravityTaskInfo['status'] = 'active';
              if (content.includes('Timer fired') || content.includes('Dispatched notification')) {
                status = 'fired';
              } else if (content.includes('cancelled')) {
                status = 'cancelled';
              } else if (hasServerRestartNotice) {
                status = 'stopped_by_restart';
              } else if (expectedFireAt && new Date(expectedFireAt).getTime() < Date.now()) {
                status = 'fired';
              }

              tasks.push({
                taskId,
                type: 'timer',
                status,
                expectedFireAt,
                prompt,
                logFileSize: stat.size,
                updatedAt: stat.mtimeMs,
              });
            } else {
              // Async command or output
              const firstLine = content
                .split('\n')
                .find((l) => l.trim().length > 0)
                ?.trim()
                .slice(0, 100);
              const isRecent = Date.now() - stat.mtimeMs < 60000;
              tasks.push({
                taskId,
                type: 'command',
                status: isRecent ? 'active' : 'completed',
                commandSnippet: firstLine,
                logFileSize: stat.size,
                updatedAt: stat.mtimeMs,
              });
            }
          } catch {}
        }
      } catch (err: any) {
        console.warn(`[AntigravityService] Error listing tasks for ${conversationId}: ${err.message}`);
      }
    }

    // Sort tasks: crons first, then timers, then commands; then by updatedAt desc
    tasks.sort((a, b) => {
      const typeScore = (t: AntigravityTaskInfo['type']) => (t === 'cron' ? 3 : t === 'timer' ? 2 : 1);
      if (typeScore(a.type) !== typeScore(b.type)) return typeScore(b.type) - typeScore(a.type);
      return b.updatedAt - a.updatedAt;
    });

    const crons = tasks.filter((t) => t.type === 'cron');
    const timers = tasks.filter((t) => t.type === 'timer');
    const commands = tasks.filter((t) => t.type === 'command');

    return {
      conversationId,
      exists,
      isCurrentlyBusy,
      currentAction,
      lastStepIndex,
      lastStepTimestamp,
      hasServerRestartNotice,
      lastServerRestartTimestamp,
      tasks,
      cronsCount: crons.length,
      activeCronsCount: crons.filter((t) => t.status === 'active').length,
      timersCount: timers.length,
      activeTimersCount: timers.filter((t) => t.status === 'active').length,
      commandsCount: commands.length,
    };
  }

  /**
   * Lists the most recent Antigravity conversations across all workspaces.
   */
  public static listRecentConversations(limit = 8): Array<{
    conversationId: string;
    projectId?: string;
    projectName?: string;
    title?: string;
    lastActiveTimestamp: number;
    lastActiveFormatted: string;
    isBusy: boolean;
    currentAction?: string;
  }> {
    const brainDir = existsSync(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'))
      ? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')
      : path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    if (!existsSync(brainDir)) return [];

    let convProjectMap: Record<string, string> = {};
    if (existsSync(this.CONV_PROJECTS_FILE)) {
      try {
        convProjectMap = JSON.parse(readFileSync(this.CONV_PROJECTS_FILE, 'utf-8'));
      } catch {}
    }

    const projects = this.listProjects();
    const projectNameMap = new Map<string, string>();
    for (const p of projects) {
      projectNameMap.set(p.id, p.name);
    }

    try {
      const entries = readdirSync(brainDir, { withFileTypes: true });
      const candidates: Array<{ id: string; mtime: number }> = [];

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const convId = entry.name;
        if (!/^[a-f0-9-]{36}$/i.test(convId)) continue;

        const transcriptPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
        if (existsSync(transcriptPath)) {
          try {
            const stat = statSync(transcriptPath);
            candidates.push({ id: convId, mtime: stat.mtimeMs });
          } catch {}
        }
      }

      candidates.sort((a, b) => b.mtime - a.mtime);
      const topCandidates = candidates.slice(0, limit);

      return topCandidates.map((c) => {
        const projId = convProjectMap[c.id];
        const projName = projId ? projectNameMap.get(projId) || projId.slice(0, 8) : 'Default';
        const taskInfo = this.getConversationTasks(c.id);

        let title: string | undefined;
        try {
          const transcriptPath = path.join(brainDir, c.id, '.system_generated', 'logs', 'transcript.jsonl');
          const firstChunk = this.readTranscriptTail(transcriptPath, 8192);
          const firstLine = firstChunk.split('\n').find((l) => l.includes('"USER_INPUT"'));
          if (firstLine) {
            const parsed = JSON.parse(firstLine);
            if (typeof parsed.content === 'string') {
              const clean = parsed.content.replace(/\s+/g, ' ').trim();
              title = clean.length > 50 ? clean.slice(0, 47) + '...' : clean;
            }
          }
        } catch {}

        return {
          conversationId: c.id,
          projectId: projId,
          projectName: projName,
          title: title || `Conversación ${c.id.slice(0, 8)}`,
          lastActiveTimestamp: c.mtime,
          lastActiveFormatted: new Date(c.mtime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isBusy: taskInfo.isCurrentlyBusy,
          currentAction: taskInfo.currentAction,
        };
      });
    } catch {
      return [];
    }
  }
}

