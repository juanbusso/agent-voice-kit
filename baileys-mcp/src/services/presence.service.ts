import type { WAPresence } from '@whiskeysockets/baileys';
import { sessionManager } from '../baileys/sessionManager.js';
import { db } from '../db/database.js';
import { CONFIG } from '../config/env.js';

interface ActivePresenceState {
  targetJid: string;
  account: string;
  presence: 'composing' | 'recording';
  intervalId: NodeJS.Timeout;
  timeoutId: NodeJS.Timeout;
  conversationId?: string;
  startedAt: number;
}

export class PresenceService {
  private static activePresences: Map<string, ActivePresenceState> = new Map();

  /**
   * Starts or refreshes a repeating presence heartbeat for a chat/group.
   * Sends presence every 7 seconds so WhatsApp keeps displaying 'escribiendo...' or 'grabando audio...'.
   * Automatically expires after maxDurationMs (default: 5 minutes) as a safety measure.
   */
  public static startPresence(params: {
    targetJid: string;
    presence: 'composing' | 'recording';
    account?: string;
    conversationId?: string;
    maxDurationMs?: number;
  }): void {
    if (!CONFIG.ENABLE_PRESENCE) {
      return;
    }
    const { targetJid, presence, conversationId } = params;
    const link = db.getAntigravityLink(targetJid);
    const account = link?.senderAccount || params.account || 'secundaria';
    const maxDurationMs = params.maxDurationMs || 5 * 60 * 1000;

    // Clear previous if active
    this.stopPresence(targetJid, false);

    const send = async () => {
      try {
        const client = sessionManager.getSession(account);
        if (client.getStatus().isConnected) {
          await client.sendPresence(targetJid, presence);
        }
      } catch (err: any) {
        console.warn(`[PresenceService] Could not send presence to ${targetJid}: ${err.message}`);
      }
    };

    // Send first ping immediately
    send();

    // Heartbeat every 7 seconds
    const intervalId = setInterval(send, 7000);

    // Safety timeout
    const timeoutId = setTimeout(() => {
      console.log(`[PresenceService] Heartbeat auto-cleared after timeout for ${targetJid}`);
      PresenceService.stopPresence(targetJid);
    }, maxDurationMs);

    this.activePresences.set(targetJid, {
      targetJid,
      account,
      presence,
      intervalId,
      timeoutId,
      conversationId,
      startedAt: Date.now(),
    });

    console.log(`[PresenceService] Active presence '${presence}' started for ${targetJid} (conv: ${conversationId || 'none'})`);
  }

  /**
   * Stops the repeating presence and notifies WhatsApp with 'paused'.
   */
  public static stopPresence(targetJid: string, notifyPaused = true): void {
    const existing = this.activePresences.get(targetJid);
    if (existing) {
      clearInterval(existing.intervalId);
      clearTimeout(existing.timeoutId);
      this.activePresences.delete(targetJid);

      if (notifyPaused) {
        const client = sessionManager.getSession(existing.account);
        if (client.getStatus().isConnected) {
          client.sendPresence(targetJid, 'paused').catch(() => {});
        }
      }
      console.log(`[PresenceService] Presence stopped for ${targetJid}`);
    }
  }

  /**
   * Stops all active presence heartbeats linked to a conversationId.
   */
  public static stopByConversationId(conversationId: string): void {
    for (const [targetJid, state] of this.activePresences.entries()) {
      if (state.conversationId === conversationId) {
        this.stopPresence(targetJid, true);
      }
    }
  }

  /**
   * Starts presence for all WhatsApp targets linked to a conversationId.
   */
  public static startForConversation(params: {
    conversationId: string;
    presence: 'composing' | 'recording';
    account?: string;
    maxDurationMs?: number;
  }): boolean {
    if (!CONFIG.ENABLE_PRESENCE) {
      return false;
    }
    const targets = db.getLinksByConversationId(params.conversationId);
    if (targets.length === 0) return false;

    for (const target of targets) {
      this.startPresence({
        targetJid: target.targetJid,
        presence: params.presence,
        account: target.senderAccount || params.account || 'secundaria',
        conversationId: params.conversationId,
        maxDurationMs: params.maxDurationMs,
      });
    }
    return true;
  }

  /**
   * Returns list of currently active presences.
   */
  public static getActivePresences(): Array<{
    targetJid: string;
    presence: string;
    account: string;
    conversationId?: string;
    elapsedSec: number;
  }> {
    const now = Date.now();
    return Array.from(this.activePresences.values()).map((p) => ({
      targetJid: p.targetJid,
      presence: p.presence,
      account: p.account,
      conversationId: p.conversationId,
      elapsedSec: Math.round((now - p.startedAt) / 1000),
    }));
  }
}
