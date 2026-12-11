import { store } from './store.js';
import { sessionManager } from './sessionManager.js';
import { db } from '../db/database.js';

export class MessageScheduler {
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  public start(intervalMs = 15000) {
    if (this.timer) {
      clearInterval(this.timer);
    }
    this.timer = setInterval(() => this.processPendingMessages(), intervalMs);
    console.log(`[Scheduler] Started message scheduler loop (${intervalMs}ms)`);
  }

  public stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async processPendingMessages() {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      const pending = store.getPendingScheduledMessages();
      for (const msg of pending) {
        try {
          let targetAccount = msg.account_id;
          const link = db.getAntigravityLink(msg.target_jid);
          if (link) {
            targetAccount = link.senderAccount || 'secundaria';
          }
          const client = sessionManager.getSession(targetAccount);
          if (!client || !client.getStatus().isConnected) {
            console.log(`[Scheduler] Cannot send scheduled msg ${msg.id}: Session ${targetAccount} not connected.`);
            continue;
          }

          // Mark as sending immediately to avoid duplicate processing by next tick
          store.updateScheduledMessageStatus(msg.id, 'sending');

          const payload = JSON.parse(msg.payload);
          
          if (msg.message_type === 'text') {
            await client.sendText(msg.target_jid, payload.text);
          } else if (msg.message_type === 'media') {
            await client.sendMedia({
              to: msg.target_jid,
              type: payload.mimeType,
              url: payload.mediaPath,
              caption: payload.caption,
              fileName: payload.fileName,
            });
          }

          store.updateScheduledMessageStatus(msg.id, 'sent');
          console.log(`[Scheduler] Successfully sent scheduled message ${msg.id} to ${msg.target_jid}`);
        } catch (err: any) {
          console.error(`[Scheduler] Error sending scheduled message ${msg.id}:`, err);
          // Mark as failed so it can be reviewed or retried manually later, or keep pending?
          // If we mark as 'failed', it stops retrying. We could keep 'pending' with a backoff, but 'failed' is safer.
          store.updateScheduledMessageStatus(msg.id, 'failed');
        }
      }
    } catch (err) {
      console.error('[Scheduler] Error checking pending messages:', err);
    } finally {
      this.isProcessing = false;
    }
  }
}

export const messageScheduler = new MessageScheduler();
