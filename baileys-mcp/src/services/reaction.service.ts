import { sessionManager } from '../baileys/sessionManager.js';
import { db, type PendingReactionRecord } from '../db/database.js';
import { CONFIG } from '../config/env.js';

interface PendingMessageReaction {
  conversationId: string;
  targetJid: string;
  messageId: string;
  participant?: string;
  account: string;
  timestamp: number;
}

export class ReactionService {
  private static pendingTasks: Map<string, PendingMessageReaction> = new Map();

  /**
   * Records a user's triggering message and reacts with an initial emoji (default: ⏳).
   */
  public static async recordAndReact(params: {
    conversationId: string;
    targetJid: string;
    messageId: string;
    participant?: string;
    account?: string;
    emoji?: string;
  }): Promise<void> {
    if (!CONFIG.ENABLE_AUTO_REACTIONS) return;
    const { conversationId, targetJid, messageId, participant } = params;
    const account = params.account || 'secundaria';
    const emoji = params.emoji || '⏳';

    // 1. Keep fast in-memory record
    this.pendingTasks.set(conversationId, {
      conversationId,
      targetJid,
      messageId,
      participant,
      account,
      timestamp: Date.now(),
    });

    // 2. Persist in SQLite so restarts / long waits survive
    try {
      db.savePendingReaction({
        messageId,
        conversationId,
        targetJid,
        participant,
        accountId: account,
      });
    } catch (dbErr: any) {
      console.warn(`[ReactionService] Failed to persist pending reaction to DB: ${dbErr.message}`);
    }

    // 3. Send initial reaction (⏳)
    try {
      const client = sessionManager.getSession(account);
      if (client.getStatus().isConnected) {
        await client.sendReaction(targetJid, messageId, emoji, participant);
        console.log(`[ReactionService] Reacted with '${emoji}' to message ${messageId} in ${targetJid}`);
      }
    } catch (err: any) {
      console.warn(`[ReactionService] Failed to send initial reaction: ${err.message}`);
    }
  }

  /**
   * Updates the reaction on the user's triggering message upon task completion (default: ✅).
   */
  public static async completeReaction(conversationId: string, finalEmoji = '✅'): Promise<void> {
    if (!CONFIG.ENABLE_AUTO_REACTIONS) return;
    const memPending = this.pendingTasks.get(conversationId);
    let dbPendings: PendingReactionRecord[] = [];
    try {
      dbPendings = db.getPendingReactions({ conversationId });
    } catch {}

    const tasksToComplete: Array<{
      targetJid: string;
      messageId: string;
      participant?: string | null;
      account: string;
    }> = [];

    if (memPending) {
      tasksToComplete.push({
        targetJid: memPending.targetJid,
        messageId: memPending.messageId,
        participant: memPending.participant,
        account: memPending.account,
      });
      this.pendingTasks.delete(conversationId);
    }

    for (const p of dbPendings) {
      if (!tasksToComplete.some((t) => t.messageId === p.id)) {
        tasksToComplete.push({
          targetJid: p.targetJid,
          messageId: p.id,
          participant: p.participant,
          account: p.accountId,
        });
      }
    }

    for (const task of tasksToComplete) {
      try {
        const client = sessionManager.getSession(task.account);
        if (client.getStatus().isConnected) {
          await client.sendReaction(task.targetJid, task.messageId, finalEmoji, task.participant || undefined);
          console.log(`[ReactionService] Updated reaction to '${finalEmoji}' on message ${task.messageId} (conv: ${conversationId})`);
        }
      } catch (err: any) {
        console.warn(`[ReactionService] Failed to complete reaction for ${task.messageId}: ${err.message}`);
      } finally {
        try {
          db.markPendingReactionCompleted(task.messageId);
        } catch {}
      }
    }
  }

  /**
   * Updates reactions on any pending messages matching a specific target JID (chat/group).
   */
  public static async completeReactionByJid(targetJid: string, finalEmoji = '✅'): Promise<void> {
    if (!CONFIG.ENABLE_AUTO_REACTIONS) return;
    // Check in-memory map
    for (const [convId, task] of this.pendingTasks.entries()) {
      if (task.targetJid === targetJid) {
        this.pendingTasks.delete(convId);
        await this.sendReactionAndMarkCompleted(task.targetJid, task.messageId, finalEmoji, task.account, task.participant);
      }
    }

    // Check SQLite DB
    try {
      const dbPendings = db.getPendingReactions({ targetJid });
      for (const p of dbPendings) {
        await this.sendReactionAndMarkCompleted(p.targetJid, p.id, finalEmoji, p.accountId, p.participant || undefined);
      }
    } catch (err: any) {
      console.warn(`[ReactionService] completeReactionByJid error: ${err.message}`);
    }
  }

  private static async sendReactionAndMarkCompleted(
    targetJid: string,
    messageId: string,
    finalEmoji: string,
    account: string,
    participant?: string
  ): Promise<void> {
    try {
      const client = sessionManager.getSession(account);
      if (client.getStatus().isConnected) {
        await client.sendReaction(targetJid, messageId, finalEmoji, participant);
        console.log(`[ReactionService] Updated reaction to '${finalEmoji}' on message ${messageId} in ${targetJid}`);
      }
    } catch (err: any) {
      console.warn(`[ReactionService] Failed to complete reaction on ${messageId}: ${err.message}`);
    } finally {
      try {
        db.markPendingReactionCompleted(messageId);
      } catch {}
    }
  }

  /**
   * Gets the last pending triggering message for a conversation.
   */
  public static getPending(conversationId: string): PendingMessageReaction | undefined {
    return this.pendingTasks.get(conversationId);
  }

  /**
   * Removes stale reactions older than 24 hours.
   */
  public static cleanupStale(): void {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [id, task] of this.pendingTasks.entries()) {
      if (task.timestamp < cutoff) {
        this.pendingTasks.delete(id);
      }
    }
    try {
      db.deleteStalePendingReactions(cutoff);
    } catch {}
  }
}

// Periodic cleanup every hour
setInterval(() => ReactionService.cleanupStale(), 60 * 60 * 1000);

