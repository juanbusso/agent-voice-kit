import { Router, type Request, type Response } from 'express';
import { db } from '../../db/database.js';
import { sessionManager } from '../../baileys/sessionManager.js';
import { CONFIG } from '../../config/env.js';
import { MediaService } from '../../services/media.service.js';
import { PresenceService } from '../../services/presence.service.js';
import { ReactionService } from '../../services/reaction.service.js';
import { AntigravityService } from '../../services/antigravity.service.js';
import { LiveProgressService } from '../../services/liveProgress.service.js';
import { WhatsAppFormatter } from '../../services/formatter.service.js';

export const antigravityRouter: Router = Router();

// List all Antigravity projects
antigravityRouter.get('/projects', (req: Request, res: Response) => {
  try {
    const query = typeof req.query.q === 'string' ? req.query.q : undefined;
    const projects = AntigravityService.listProjects(query);
    res.json({ count: projects.length, projects });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get tasks, crons, and background status for an Antigravity conversation
antigravityRouter.get('/tasks', (req: Request, res: Response) => {
  try {
    const conversationId = typeof req.query.conversationId === 'string' ? req.query.conversationId : undefined;
    if (!conversationId) {
      res.status(400).json({ error: 'Missing conversationId query parameter' });
      return;
    }
    const data = AntigravityService.getConversationTasks(conversationId);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Create a new Antigravity conversation under a specific project
antigravityRouter.post('/conversations', async (req: Request, res: Response) => {
  try {
    const { projectId, prompt, title, model, linkChatJid, linkChatName, senderAccount } = req.body;
    if (!projectId || !prompt) {
      res.status(400).json({ error: 'Missing projectId or prompt in body' });
      return;
    }
    const result = await AntigravityService.createConversation({
      projectId,
      prompt,
      title,
      model,
      linkChatJid,
      linkChatName,
      senderAccount,
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// List all Antigravity group links
antigravityRouter.get('/', (_req: Request, res: Response) => {
  const links = db.getAntigravityLinks();
  res.json({ count: links.length, links });
});

async function waitForClientConnection(client: any, maxWaitMs = 6000): Promise<boolean> {
  if (client?.getStatus()?.isConnected) return true;
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (client?.getStatus()?.isConnected) return true;
  }
  return false;
}

// Send message to the WhatsApp group/chat linked to a specific Antigravity conversationId
antigravityRouter.post('/send', async (req: Request, res: Response) => {
  const {
    conversationId,
    message,
    editMessageId,
    mediaUrl,
    mediaPath,
    mediaBase64,
    mediaType,
    caption,
    mimetype,
    fileName,
    sendVoiceNote,
    voiceNoteText,
    voice,
    presence,
    reaction,
  } = req.body;

  if (!conversationId) {
    res.status(400).json({ error: 'Missing conversationId in body' });
    return;
  }

  if (!message && !mediaUrl && !mediaPath && !mediaBase64 && !voiceNoteText) {
    res.status(400).json({ error: 'Missing message or media content in body' });
    return;
  }

  try {
    const targets = db.getLinksByConversationId(conversationId);

    if (targets.length === 0) {
      if (CONFIG.ANTIGRAVITY_GROUP_JID) {
        targets.push({
          targetJid: CONFIG.ANTIGRAVITY_GROUP_JID,
          targetName: '🤖 Antigravity Default',
          senderAccount: 'secundaria',
          enableProgress: true,
          source: 'link',
        });
      } else {
        res.status(404).json({
          error: `No linked WhatsApp group or subscription found for conversationId: "${conversationId}". Link it in the dashboard or specify targetJid explicitly.`,
        });
        return;
      }
    }

    const dispatched: any[] = [];

    for (const target of targets) {
      const designatedAccount = target.senderAccount || 'secundaria';
      const client = sessionManager.getSession(designatedAccount);
      if (!client.getStatus().isConnected) {
        // Wait up to 6s for socket reconnection if it's currently reconnecting
        const connected = await waitForClientConnection(client, 6000);
        if (!connected) {
          console.warn(
            `[Antigravity Links] Account "${designatedAccount}" is not connected. Aborting dispatch for target "${target.targetJid}" to prevent unauthorized fallback to personal account.`
          );
          dispatched.push({
            targetJid: target.targetJid,
            targetName: target.targetName,
            account: designatedAccount,
            success: false,
            error: `WhatsApp account "${designatedAccount}" is currently not connected`,
          });
          continue;
        }
      }

      // Check if progress updates are disabled for this group
      if (target.enableProgress === false && message && !mediaUrl && !mediaPath && !mediaBase64 && !editMessageId && !sendVoiceNote) {
        const trimmed = message.trim();
        const isProgress = trimmed.startsWith('🚀') || trimmed.startsWith('⏳') || trimmed.startsWith('🔐');
        if (isProgress) {
          console.log(`[Antigravity Links] Suppressed progress update for "${target.targetJid}" (enableProgress is disabled for this chat).`);
          dispatched.push({
            targetJid: target.targetJid,
            targetName: target.targetName,
            account: client.sessionId,
            success: true,
            suppressed: true,
            reason: 'Progress notifications disabled for this linked chat',
          });
          continue;
        }
      }

      if (mediaUrl || mediaPath || mediaBase64) {
        let base64Data = mediaBase64;
        let finalMime = mimetype;

        if (mediaPath) {
          const resolved = await MediaService.resolveMediaBuffer({ filePath: mediaPath });
          base64Data = resolved.buffer.toString('base64');
          if (!finalMime) finalMime = resolved.mimeType;
        }

        const formattedCaption = caption
          ? WhatsAppFormatter.format(caption)
          : message
          ? WhatsAppFormatter.format(message)
          : undefined;

        const resMedia = await client.sendMedia({
          to: target.targetJid,
          type: (mediaType || 'image') as any,
          url: mediaUrl,
          base64: base64Data,
          caption: formattedCaption,
          fileName,
          mimetype: finalMime,
        });

        dispatched.push({
          targetJid: target.targetJid,
          targetName: target.targetName,
          account: client.sessionId,
          ...resMedia,
        });
      } else if (message) {
        const formattedText = WhatsAppFormatter.format(message);
        if (editMessageId) {
          const resText = await client.editText(target.targetJid, editMessageId, formattedText);
          dispatched.push({
            targetJid: target.targetJid,
            targetName: target.targetName,
            account: client.sessionId,
            ...resText,
          });
        } else {
          const chunks = WhatsAppFormatter.chunk(formattedText);
          for (const chunk of chunks) {
            const resText = await client.sendText(target.targetJid, chunk);
            dispatched.push({
              targetJid: target.targetJid,
              targetName: target.targetName,
              account: client.sessionId,
              ...resText,
            });
          }
        }
      }

      // If requested, synthesize and send voice note in tandem
      if (sendVoiceNote) {
        const textToSpeak = voiceNoteText || message;
        if (textToSpeak) {
          try {
            await client.sendPresence(target.targetJid, 'recording');
            const resVn = await client.sendVoiceNote(target.targetJid, textToSpeak, voice);
            dispatched.push({
              targetJid: target.targetJid,
              targetName: target.targetName,
              account: client.sessionId,
              type: 'voiceNote',
              ...resVn,
            });
          } catch (vnErr: any) {
            console.warn(`[Antigravity Links] Failed to send voice note: ${vnErr.message}`);
          }
        }
      }
    }

    // Auto-manage presence and reaction lifecycle:
    if (presence === 'paused') {
      PresenceService.stopByConversationId(conversationId);
      LiveProgressService.stopTracking(conversationId, true);
      for (const target of targets) {
        PresenceService.stopPresence(target.targetJid);
      }
    } else if (presence === 'composing' || presence === 'recording') {
      PresenceService.startForConversation({ conversationId, presence });
    } else {
      const { AntigravityService } = await import('../../services/antigravity.service.js');
      const tasksInfo = AntigravityService.getConversationTasks(conversationId);

      if (!tasksInfo.isCurrentlyBusy) {
        // Agent is truly done and idle: complete presence and stop tracking
        PresenceService.stopByConversationId(conversationId);
        LiveProgressService.stopTracking(conversationId, true);
        for (const target of targets) {
          PresenceService.stopPresence(target.targetJid);
        }
        if (CONFIG.ENABLE_AUTO_REACTIONS) {
          const finalReaction = reaction || '✅';
          ReactionService.completeReaction(conversationId, finalReaction).catch(() => {});
          for (const target of targets) {
            ReactionService.completeReactionByJid(target.targetJid, finalReaction).catch(() => {});
          }
        }
      } else {
        // Agent is still active and working: keep presence alive and DO NOT stop tracking!
        PresenceService.startForConversation({
          conversationId,
          presence: sendVoiceNote ? 'recording' : 'composing',
        });
      }
    }

    if (reaction && !message && CONFIG.ENABLE_AUTO_REACTIONS) {
      ReactionService.completeReaction(conversationId, reaction).catch(() => {});
      for (const target of targets) {
        ReactionService.completeReactionByJid(target.targetJid, reaction).catch(() => {});
      }
    }

    res.json({
      success: true,
      conversationId,
      dispatchedCount: dispatched.length,
      dispatched,
    });
  } catch (err: any) {
    if (CONFIG.ENABLE_AUTO_REACTIONS) {
      ReactionService.completeReaction(conversationId, '⚠️').catch(() => {});
    }
    res.status(500).json({ error: err.message });
  }
});

// Save or update an Antigravity group link
antigravityRouter.post('/', (req: Request, res: Response) => {
  const { groupJid, groupName, conversationId, senderAccount, isActive, enableProgress } = req.body;
  if (!groupJid || !conversationId) {
    res.status(400).json({ error: 'Missing groupJid or conversationId' });
    return;
  }
  try {
    db.saveAntigravityLink({
      groupJid,
      groupName,
      conversationId,
      senderAccount: senderAccount || 'secundaria',
      isActive: isActive !== false,
      enableProgress: enableProgress !== false,
    });
    const link = db.getAntigravityLink(groupJid);
    res.json({ success: true, link });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle progress notifications for an Antigravity group link
antigravityRouter.patch('/:groupJid/toggle-progress', (req: Request, res: Response) => {
  const groupJid = decodeURIComponent(String(req.params.groupJid));
  try {
    const existing = db.getAntigravityLink(groupJid);
    if (!existing) {
      res.status(404).json({ error: `Link for group "${groupJid}" not found` });
      return;
    }
    const newEnableProgress =
      req.body?.enableProgress !== undefined ? Boolean(req.body.enableProgress) : !existing.enableProgress;

    db.toggleAntigravityLinkProgress(groupJid, newEnableProgress);
    const updated = db.getAntigravityLink(groupJid);
    res.json({ success: true, link: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Delete an Antigravity group link
antigravityRouter.delete('/:groupJid', (req: Request, res: Response) => {
  const groupJid = decodeURIComponent(String(req.params.groupJid));
  try {
    db.deleteAntigravityLink(groupJid);
    res.json({ success: true, message: `Link for group "${groupJid}" deleted` });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Reprocess a message by ID and route it to Antigravity
antigravityRouter.post('/reprocess-message', async (req: Request, res: Response) => {
  const { messageId } = req.body;
  if (!messageId) {
    res.status(400).json({ error: 'Missing messageId' });
    return;
  }
  const msgRecord = db.getMessageById(messageId);
  if (!msgRecord) {
    res.status(404).json({ error: `Message ${messageId} not found in DB` });
    return;
  }

  const { AntigravityBridgeService } = await import('../../services/bridge.service.js');
  const { BaileysClient } = await import('../../baileys/client.js');
  const client = sessionManager.getSession('secundaria');
  BaileysClient.processingMessageIds.delete(messageId);
  let rawJson: any = null;
  if (msgRecord.rawJson) {
    try {
      rawJson = typeof msgRecord.rawJson === 'string' ? JSON.parse(msgRecord.rawJson) : msgRecord.rawJson;
    } catch {}
  }

  try {
    await AntigravityBridgeService.handleGroupMessage(client, msgRecord, rawJson);
    res.json({ success: true, messageId, remoteJid: msgRecord.remoteJid });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Start live progress tracking manually for an Antigravity conversation
antigravityRouter.post('/live-progress/start', async (req: Request, res: Response) => {
  const { conversationId } = req.body;
  if (!conversationId) {
    res.status(400).json({ error: 'Missing conversationId' });
    return;
  }
  const targets = db.getLinksByConversationId(conversationId);
  if (targets.length === 0) {
    res.status(404).json({ error: 'No linked WhatsApp chat found' });
    return;
  }
  for (const target of targets) {
    await LiveProgressService.startTracking({
      conversationId,
      targetJid: target.targetJid,
      account: target.senderAccount || 'secundaria',
    });
  }
  res.json({ success: true, conversationId });
});

// Stop live progress tracking manually for an Antigravity conversation
antigravityRouter.post('/live-progress/stop', async (req: Request, res: Response) => {
  const { conversationId, customStatus } = req.body;
  if (!conversationId) {
    res.status(400).json({ error: 'Missing conversationId' });
    return;
  }
  LiveProgressService.stopTracking(conversationId, true, customStatus);
  res.json({ success: true, conversationId });
});


