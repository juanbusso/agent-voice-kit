import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { sessionManager } from '../baileys/sessionManager.js';
import { db } from '../db/database.js';

interface ActiveTracker {
  conversationId: string;
  targetJid: string;
  senderAccount: string;
  progressMessageId?: string;
  transcriptPath: string;
  filePosition: number;
  lastEditTimestamp: number;
  timerId?: NodeJS.Timeout;
  pollIntervalId?: NodeJS.Timeout;
  currentAction: string;
  lastAgentMessage?: string;
  recentActions: string[];
  isStopped: boolean;
  pendingUpdate: boolean;
  totalStepsCount: number;
  turnDoneTimer?: NodeJS.Timeout;
}

export class LiveProgressService {
  private static trackers = new Map<string, ActiveTracker>();
  private static recentlyStoppedAt = new Map<string, number>();

  private static autoTrackingInterval: NodeJS.Timeout | null = null;

  /**
   * Starts tracking live progress for an Antigravity conversation.
   * Sends an initial WhatsApp status message and continuously edits it with real-time tool execution.
   */
  public static async startTracking(params: {
    conversationId: string;
    targetJid: string;
    account?: string;
    initialAction?: string;
  }): Promise<void> {
    const { conversationId, targetJid, initialAction } = params;
    const link = db.getAntigravityLink(targetJid);
    if (link && link.enableProgress === false) {
      return;
    }
    const account = link?.senderAccount || params.account || 'secundaria';

    // Stop any existing tracker for this conversation cleanly
    this.stopTracking(conversationId, false);

    const baseBrainDir = fs.existsSync(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'))
      ? path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')
      : path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

    const transcriptPath = path.join(
      baseBrainDir,
      conversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );

    let filePosition = 0;
    const recentActions: string[] = [];
    let initialCount = 0;

    if (fs.existsSync(transcriptPath)) {
      try {
        const stat = fs.statSync(transcriptPath);
        filePosition = stat.size;

        // Preload recent context from tail (up to 32KB)
        const readLen = Math.min(stat.size, 32 * 1024);
        const fd = fs.openSync(transcriptPath, 'r');
        const buffer = Buffer.alloc(readLen);
        fs.readSync(fd, buffer, 0, readLen, stat.size - readLen);
        fs.closeSync(fd);

        const lines = buffer.toString('utf-8').split('\n').filter((l) => l.trim().length > 0);
        for (const line of lines) {
          try {
            const step = JSON.parse(line);
            if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
              initialCount++;
              const tc = step.tool_calls[0];
              const tcArgs = typeof tc.args === 'string' ? JSON.parse(tc.args) : (tc.args || {});
              const desc = (tcArgs.toolAction || tcArgs.toolSummary || tc.name || '').replace(/^"|"$/g, '').trim();
              if (desc && !recentActions.includes(desc)) {
                recentActions.unshift(desc);
                if (recentActions.length > 3) recentActions.pop();
              }
            }
          } catch {}
        }
      } catch {
        filePosition = 0;
      }
    }

    const tracker: ActiveTracker = {
      conversationId,
      targetJid,
      senderAccount: account,
      transcriptPath,
      filePosition,
      lastEditTimestamp: 0,
      currentAction: initialAction || (recentActions.length > 0 ? recentActions[0] : 'Iniciando procesamiento...'),
      recentActions,
      isStopped: false,
      pendingUpdate: false,
      totalStepsCount: initialCount,
    };

    this.trackers.set(conversationId, tracker);

    // Send initial status message to WhatsApp
    try {
      const client = sessionManager.getSession(account);
      if (client.getStatus().isConnected) {
        let initialText = `⚡ *Antigravity en vivo*\n\n▶️ *Estado:* ${tracker.currentAction}\n`;
        if (tracker.recentActions.length > 0) {
          initialText += `\n📋 *Pasos recientes:*\n`;
          for (const act of tracker.recentActions) {
            initialText += `• ✓ ${act}\n`;
          }
        }
        initialText += `\n⏳ _Conectando con el agente..._`;
        const res = await client.sendText(targetJid, initialText);
        tracker.progressMessageId = res.messageId;
      }
    } catch (err: any) {
      console.warn(`[LiveProgress] Could not send initial progress message: ${err.message}`);
    }

    // Check transcript every 750ms for rapid incremental step detection
    tracker.pollIntervalId = setInterval(async () => {
      this.checkTranscript(tracker);

      // If idle for over 45s, verify if turn completed
      const idleTime = Date.now() - tracker.lastEditTimestamp;
      if (idleTime > 45_000 && tracker.lastEditTimestamp > 0) {
        try {
          const { AntigravityService } = await import('./antigravity.service.js');
          const tasksInfo = AntigravityService.getConversationTasks(tracker.conversationId);
          if (!tasksInfo.isCurrentlyBusy) {
            this.stopTracking(tracker.conversationId, true, '✅ *Antigravity:* En reposo.');
          }
        } catch {}
      }
    }, 750);

    // Safety timeout after 15 minutes
    tracker.timerId = setTimeout(() => {
      console.log(`[LiveProgress] Safety timeout reached for ${conversationId}`);
      this.stopTracking(conversationId, true, '⏱️ Finalizado (tiempo límite)');
    }, 15 * 60 * 1000);

    console.log(`[LiveProgress] Started live progress tracker for conv: ${conversationId} -> ${targetJid}`);
  }

  /**
   * Supervisor that polls all linked Antigravity chats every 3 seconds.
   * If any linked conversation becomes busy (from IDE, scheduled task, or background execution)
   * while not currently tracked, it automatically starts a live progress tracking session.
   */
  public static startAutoTrackingLinkedChats(intervalMs = 3000): void {
    if (this.autoTrackingInterval) return;

    this.autoTrackingInterval = setInterval(async () => {
      try {
        const { db } = await import('../db/database.js');
        const links = db.getAntigravityLinks();
        if (!links || links.length === 0) return;

        const { AntigravityService } = await import('./antigravity.service.js');

        for (const link of links) {
          if (!link.conversationId || !link.groupJid || link.enableProgress === false) continue;

          const isAlreadyTracking = this.trackers.has(link.conversationId);
          if (isAlreadyTracking) continue;

          // Don't auto-track if conversation was recently finished (< 60s cooldown)
          const lastStopped = LiveProgressService.recentlyStoppedAt.get(link.conversationId) || 0;
          if (Date.now() - lastStopped < 60_000) continue;

          const taskSummary = AntigravityService.getConversationTasks(link.conversationId);
          if (!taskSummary.isCurrentlyBusy) continue;

          // Only auto-track groups that have active user interactions in the last 4 hours
          // (avoids spamming pure background cron channels like background cron channels)
          const recentMsgs = db.getMessages(link.groupJid, 10);
          const hasRecentUserChat = recentMsgs.some(
            (m: any) => !m.fromMe && Date.now() - m.timestamp < 4 * 60 * 60 * 1000
          );

          if (hasRecentUserChat) {
            console.log(
              `[LiveProgress] Auto-tracking active task for user chat ${link.groupName || link.groupJid} (conv: ${link.conversationId})`
            );
            await this.startTracking({
              conversationId: link.conversationId,
              targetJid: link.groupJid,
              account: link.senderAccount || 'secundaria',
              initialAction: taskSummary.currentAction,
            });
          }
        }
      } catch (err: any) {
        console.warn(`[LiveProgress] Error in auto-tracking supervisor: ${err.message}`);
      }
    }, intervalMs);

    console.log('[LiveProgress] Auto-tracking supervisor started for linked chats.');
  }

  public static stopAutoTracking(): void {
    if (this.autoTrackingInterval) {
      clearInterval(this.autoTrackingInterval);
      this.autoTrackingInterval = null;
    }
  }

  private static checkTranscript(tracker: ActiveTracker): void {
    if (tracker.isStopped) return;
    if (!fs.existsSync(tracker.transcriptPath)) return;

    try {
      const stat = fs.statSync(tracker.transcriptPath);
      if (stat.size <= tracker.filePosition) return;

      const fd = fs.openSync(tracker.transcriptPath, 'r');
      const readLength = stat.size - tracker.filePosition;
      const buffer = Buffer.alloc(readLength);
      fs.readSync(fd, buffer, 0, readLength, tracker.filePosition);
      fs.closeSync(fd);

      tracker.filePosition = stat.size;

      const chunk = buffer.toString('utf-8');
      const lines = chunk.split('\n').filter((l) => l.trim().length > 0);

      for (const line of lines) {
        try {
          const step = JSON.parse(line);
          this.processStep(tracker, step);
        } catch {}
      }
    } catch (err: any) {
      console.warn(`[LiveProgress] Error reading transcript for ${tracker.conversationId}: ${err.message}`);
    }
  }

  private static processStep(tracker: ActiveTracker, step: any): void {
    if (tracker.isStopped) return;

    // Check if turn finished: model emitted response with no tool calls
    const isTurnDone =
      step.source === 'MODEL' &&
      step.type === 'PLANNER_RESPONSE' &&
      step.status === 'DONE' &&
      (!Array.isArray(step.tool_calls) || step.tool_calls.length === 0);

    if (isTurnDone) {
      // Extract agent final thought or summary if present
      if (step.content && typeof step.content === 'string') {
        const rawContent = step.content.trim();
        if (rawContent.length > 0) {
          const clean = rawContent
            .replace(/^#+\s+/gm, '')
            .replace(/\n+/g, ' ')
            .replace(/[*_~`]/g, '')
            .trim();
          if (clean.length > 0) {
            tracker.lastAgentMessage = clean.length > 180 ? clean.slice(0, 177) + '...' : clean;
          }
        }
      }

      // Do NOT stop instantly! Wait 8 seconds and check if agent is genuinely idle or continuing work.
      if (!tracker.turnDoneTimer) {
        tracker.turnDoneTimer = setTimeout(async () => {
          if (tracker.isStopped) return;
          try {
            const { AntigravityService } = await import('./antigravity.service.js');
            const tasksInfo = AntigravityService.getConversationTasks(tracker.conversationId);
            if (!tasksInfo.isCurrentlyBusy) {
              console.log(`[LiveProgress] Confirmed turn completed for conversation ${tracker.conversationId}`);
              this.stopTracking(tracker.conversationId, true, `✅ *Antigravity:* Tarea completada (${tracker.totalStepsCount} acciones ejecutadas).`);
            } else {
              console.log(`[LiveProgress] Agent still actively busy in ${tracker.conversationId}, keeping tracker active.`);
            }
          } catch (err: any) {
            console.warn(`[LiveProgress] Error checking busy state in turnDoneTimer: ${err.message}`);
          }
          tracker.turnDoneTimer = undefined;
        }, 8000);
      }
      return;
    }

    // New active step arrived! Cancel any pending turnDoneTimer
    if (tracker.turnDoneTimer) {
      clearTimeout(tracker.turnDoneTimer);
      tracker.turnDoneTimer = undefined;
    }

    let newAction: string | null = null;

    if (step.type === 'PLANNER_RESPONSE') {
      // 1. Extract agent update/progress message if present in IDE
      if (step.content && typeof step.content === 'string') {
        const rawContent = step.content.trim();
        if (rawContent.length > 0) {
          const clean = rawContent
            .replace(/^#+\s+/gm, '') // remove markdown headers
            .replace(/\n+/g, ' ')     // collapse multi-line
            .replace(/[*_~`]/g, '')   // remove formatting symbols
            .trim();

          if (clean.length > 0) {
            const preview = clean.length > 180 ? clean.slice(0, 177) + '...' : clean;
            tracker.lastAgentMessage = preview;
          }
        }
      }

      // 2. Process tool calls
      if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
        for (const tc of step.tool_calls) {
          tracker.totalStepsCount++;
          const name = tc.name;
          const args = typeof tc.args === 'string' ? JSON.parse(tc.args) : (tc.args || {});
          const actionDesc = (args.toolAction || args.toolSummary || args.Description || '').replace(/^"|"$/g, '').trim();

          if (actionDesc) {
            const icon =
              name === 'run_command'
                ? '⚙️'
                : name === 'replace_file_content' || name === 'write_to_file'
                ? '📝'
                : name === 'view_file'
                ? '📖'
                : name === 'grep_search' || name === 'find_by_name'
                ? '🔍'
                : name === 'call_mcp_tool'
                ? '🔌'
                : name === 'whatsapp_send_to_linked_chat'
                ? '💬'
                : '🛠️';
            newAction = `${icon} ${actionDesc}`;
          } else if (name === 'run_command') {
            const cmd = (args.CommandLine || '').replace(/^"|"$/g, '').trim();
            const preview = cmd.length > 70 ? cmd.slice(0, 67) + '...' : cmd;
            newAction = `⚙️ \`${preview}\``;
          } else if (name === 'replace_file_content' || name === 'write_to_file') {
            const target = args.TargetFile ? path.basename(args.TargetFile.replace(/^"|"$/g, '')) : 'código';
            newAction = `📝 Editando \`${target}\``;
          } else if (name === 'view_file') {
            const file = args.AbsolutePath ? path.basename(args.AbsolutePath.replace(/^"|"$/g, '')) : 'archivo';
            newAction = `📖 Leyendo \`${file}\``;
          } else if (name === 'grep_search' || name === 'find_by_name') {
            const q = (args.Query || args.Pattern || '').replace(/^"|"$/g, '').trim();
            const preview = q.length > 35 ? q.slice(0, 32) + '...' : q;
            newAction = `🔍 Buscando \`${preview}\``;
          } else if (name === 'call_mcp_tool') {
            newAction = `🔌 Tool \`${args.ToolName || 'mcp'}\``;
          } else if (name === 'whatsapp_send_to_linked_chat') {
            newAction = `💬 Enviando respuesta a WhatsApp...`;
          } else {
            newAction = `🛠️ \`${name}\``;
          }

          if (newAction) {
            this.pushAction(tracker, newAction);
          }
        }
      } else if (tracker.lastAgentMessage) {
        tracker.totalStepsCount++;
        newAction = `💬 "${tracker.lastAgentMessage}"`;
        this.pushAction(tracker, newAction);
      } else if (step.thinking && (!tracker.currentAction || tracker.currentAction.startsWith('🧠'))) {
        newAction = `🧠 Analizando próximos pasos...`;
        this.pushAction(tracker, newAction);
      }
    }
  }

  private static pushAction(tracker: ActiveTracker, action: string): void {
    if (tracker.currentAction === action) return;

    if (tracker.currentAction && !tracker.currentAction.startsWith('Iniciando')) {
      tracker.recentActions.unshift(tracker.currentAction);
      if (tracker.recentActions.length > 3) {
        tracker.recentActions.pop();
      }
    }

    tracker.currentAction = action;
    this.scheduleEdit(tracker);
  }

  private static scheduleEdit(tracker: ActiveTracker): void {
    const now = Date.now();
    const minIntervalMs = 2500; // minimum 2.5s between edits to avoid rate limits

    const timeSinceLastEdit = now - tracker.lastEditTimestamp;

    if (timeSinceLastEdit >= minIntervalMs) {
      this.performEdit(tracker);
    } else if (!tracker.pendingUpdate) {
      tracker.pendingUpdate = true;
      setTimeout(() => {
        if (!tracker.isStopped) {
          tracker.pendingUpdate = false;
          this.performEdit(tracker);
        }
      }, minIntervalMs - timeSinceLastEdit);
    }
  }

  private static async performEdit(tracker: ActiveTracker): Promise<void> {
    if (tracker.isStopped || !tracker.progressMessageId) return;

    tracker.lastEditTimestamp = Date.now();

    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    let text = `⚡ *Antigravity en ejecución*\n\n`;

    if (tracker.lastAgentMessage && !tracker.currentAction.includes(tracker.lastAgentMessage)) {
      text += `💬 *Avance del agente:*\n"${tracker.lastAgentMessage}"\n\n`;
    }

    text += `▶️ *Acción actual:*\n${tracker.currentAction}\n\n`;

    if (tracker.recentActions.length > 0) {
      text += `📋 *Pasos recientes:*\n`;
      for (const act of tracker.recentActions) {
        text += `• ✓ ${act}\n`;
      }
      text += `\n`;
    }

    text += `⏳ _Paso #${tracker.totalStepsCount} | Actualizado: ${timeStr}_`;

    try {
      const client = sessionManager.getSession(tracker.senderAccount);
      if (client.getStatus().isConnected) {
        await client.editText(tracker.targetJid, tracker.progressMessageId, text);
      }
    } catch (err: any) {
      console.warn(`[LiveProgress] Edit error: ${err.message}`);
    }
  }

  /**
   * Stops live progress tracking for a conversation and updates the message with completion state.
   */
  public static stopTracking(conversationId: string, markFinished = true, customStatus?: string): void {
    const tracker = this.trackers.get(conversationId);
    if (!tracker) return;

    tracker.isStopped = true;
    if (tracker.pollIntervalId) clearInterval(tracker.pollIntervalId);
    if (tracker.timerId) clearTimeout(tracker.timerId);
    if (tracker.turnDoneTimer) clearTimeout(tracker.turnDoneTimer);

    if (markFinished && tracker.progressMessageId) {
      const stepsStr = tracker.totalStepsCount > 0 ? ` (${tracker.totalStepsCount} acciones ejecutadas)` : '';
      const finalText = customStatus || `✅ *Antigravity:* Tarea completada${stepsStr}.`;
      const client = sessionManager.getSession(tracker.senderAccount);
      if (client.getStatus().isConnected) {
        client.editText(tracker.targetJid, tracker.progressMessageId, finalText).catch(() => {});
      }
    }

    this.trackers.delete(conversationId);
    this.recentlyStoppedAt.set(conversationId, Date.now());
    console.log(`[LiveProgress] Stopped tracking for conversation ${conversationId}`);
  }

  /**
   * Retrieves the active tracker for a conversation if running.
   */
  public static getActiveTracker(conversationId: string): {
    currentAction: string;
    recentActions: string[];
    totalStepsCount: number;
    targetJid: string;
  } | undefined {
    const t = this.trackers.get(conversationId);
    if (!t || t.isStopped) return undefined;
    return {
      currentAction: t.currentAction,
      recentActions: [...t.recentActions],
      totalStepsCount: t.totalStepsCount,
      targetJid: t.targetJid,
    };
  }
}
