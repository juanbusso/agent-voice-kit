import { Router, type Request, type Response } from 'express';
import { getAccountId } from '../helpers.js';
import { sessionManager } from '../../baileys/sessionManager.js';
import { store } from '../../baileys/store.js';
import { db } from '../../db/database.js';
import { parseWhatsAppTxt } from '../../importer/txtParser.js';
import { PresenceService } from '../../services/presence.service.js';
import { ReactionService } from '../../services/reaction.service.js';
import { WhatsAppFormatter } from '../../services/formatter.service.js';

import baileysPkg from '@whiskeysockets/baileys';
const { proto } = baileysPkg as any;
import crypto from 'node:crypto';
import fs from 'node:fs';
import { exec, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
function findAntigravityLink(target?: string) {
  if (!target) return null;
  const direct = db.getAntigravityLink(target);
  if (direct) return direct;
  if (!target.includes('@')) {
    const asGroup = db.getAntigravityLink(`${target}@g.us`);
    if (asGroup) return asGroup;
    const asUser = db.getAntigravityLink(`${target}@s.whatsapp.net`);
    if (asUser) return asUser;
  }
  return null;
}

async function waitForClientConnection(client: any, maxWaitMs = 6000): Promise<boolean> {
  if (client?.getStatus()?.isConnected) return true;
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (client?.getStatus()?.isConnected) return true;
  }
  return false;
}

async function resolveClientForTarget(req: Request, targetJid?: string) {
  const requestedAccountId = getAccountId(req);
  let effectiveAccountId = requestedAccountId;

  if (targetJid) {
    const link = findAntigravityLink(targetJid);
    if (link) {
      const designated = link.senderAccount || 'secundaria';
      if (requestedAccountId !== designated) {
        console.warn(
          `[Antigravity Shield] Target "${targetJid}" is linked to Antigravity. Overriding requested account "${requestedAccountId}" with designated bot account "${designated}".`
        );
      }
      effectiveAccountId = designated;
    }
  }

  const client = sessionManager.getSession(effectiveAccountId);
  if (!client.getStatus().isConnected) {
    await waitForClientConnection(client, 6000);
  }
  return { client, effectiveAccountId };
}

export const whatsappRouter: Router = Router();

// Account status and statistics
whatsappRouter.get('/status', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const status = client.getStatus();
  const chats = store.getChats(15, 0, accountId);
  const stats = store.getStats(accountId);
  res.json({
    accountId: client.sessionId,
    accountName: client.sessionName,
    ...status,
    stats: {
      ...stats,
      dbSizeFormatted: `${(stats.dbSizeBytes / (1024 * 1024)).toFixed(2)} MB`,
    },
    recentChats: chats,
  });
});

// Search contacts
whatsappRouter.get('/contacts', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const q = (req.query.q as string) || '';
  const limit = Number(req.query.limit) || 20;
  const contacts = store.searchContacts(q, limit, accountId);
  res.json({ count: contacts.length, contacts });
});

// Check if phone number is registered on WhatsApp
whatsappRouter.get('/check-number', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const phone = req.query.phone as string;
  if (!phone) {
    res.status(400).json({ error: 'Missing phone query parameter' });
    return;
  }
  try {
    const result = await client.checkNumber(phone);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get groups with recent sorting and search (with real-time WhatsApp sync)
whatsappRouter.get('/groups', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const limit = Number(req.query.limit) || 300;
  const offset = Number(req.query.offset) || 0;
  const search = (req.query.q as string) || undefined;
  const shouldSync = req.query.sync === 'true';

  const syncClients = async () => {
    if (accountId === 'all') {
      const sessions = sessionManager.getAllSessions();
      for (const s of sessions) {
        if (s.getStatus().isConnected) {
          await s.syncAllGroups().catch(() => {});
        }
      }
    } else {
      try {
        const client = sessionManager.getSession(accountId);
        if (client && client.getStatus().isConnected) {
          await client.syncAllGroups().catch(() => {});
        }
      } catch {}
    }
  };

  if (shouldSync) {
    await syncClients();
  }

  let groups = store.getGroups(limit, offset, accountId, search);

  // If searching or 0 groups found locally, sync on-the-fly from WhatsApp
  if ((shouldSync || (search && groups.length === 0))) {
    await syncClients();
    groups = store.getGroups(limit, offset, accountId, search);
  }

  res.json({ count: groups.length, groups });
});

// Get group metadata from WhatsApp
whatsappRouter.get('/group-metadata', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const groupId = req.query.groupId as string;
  if (!groupId) {
    res.status(400).json({ error: 'Missing groupId query parameter' });
    return;
  }
  try {
    const data = await client.getGroupMetadata(groupId);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get unread summary
whatsappRouter.get('/unread-summary', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const unread = store.getUnreadSummary(accountId);
  res.json({ count: unread.length, unreadChats: unread });
});

// Get rich recent conversations with last messages
whatsappRouter.get('/recent-conversations', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const hours = Number(req.query.hours) || 24;
  const limit = Number(req.query.limit) || 20;
  const conversations = store.getRecentConversations(hours, limit, accountId);
  res.json({ count: conversations.length, hours, conversations });
});

// Mark chat as read
whatsappRouter.post('/mark-read', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { chatId } = req.body;
  if (!chatId) {
    res.status(400).json({ error: 'Missing chatId in body' });
    return;
  }
  try {
    await client.markChatAsRead(chatId);
    res.json({ success: true, chatId });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get group invite link
whatsappRouter.get('/group-invite-link', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const groupId = req.query.groupId as string;
  if (!groupId) {
    res.status(400).json({ error: 'Missing groupId query parameter' });
    return;
  }
  try {
    const inviteLink = await client.getGroupInviteLink(groupId);
    res.json({ success: true, groupId, inviteLink });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get shared links
whatsappRouter.get('/shared-links', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const chatId = req.query.chatId ? client.formatJid(req.query.chatId as string) : undefined;
  const limit = Number(req.query.limit) || 50;
  const links = store.getSharedLinks(chatId, limit, accountId);
  res.json({ count: links.length, links });
});

// Get shared media
whatsappRouter.get('/shared-media', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const chatId = req.query.chatId ? client.formatJid(req.query.chatId as string) : undefined;
  const limit = Number(req.query.limit) || 50;
  const media = store.getSharedMedia(chatId, limit, accountId);
  res.json({ count: media.length, media });
});

// Create a group
whatsappRouter.post('/create-group', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { title, participants } = req.body;
  if (!title) {
    res.status(400).json({ error: 'Missing title property' });
    return;
  }
  try {
    const group = await client.createGroup(title, participants || []);
    res.json({ success: true, group });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Send text message
whatsappRouter.post('/send-message', async (req: Request, res: Response) => {
  const { to, text } = req.body;
  if (!to || !text) {
    res.status(400).json({ error: 'Missing "to" or "text"' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const formattedText = WhatsAppFormatter.format(text);
    const result = await client.sendText(to, formattedText);
    const isProgress = text.trim().startsWith('🚀') || text.trim().startsWith('⏳') || text.trim().startsWith('🔐');
    if (!isProgress) {
      ReactionService.completeReactionByJid(to, '✅').catch(() => {});
      PresenceService.stopPresence(to);
    }
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Send Meta AI native table
whatsappRouter.post('/send-table', async (req: Request, res: Response) => {
  const { to, title, headers, rows } = req.body;
  if (!to || !headers || !rows) {
    res.status(400).json({ error: 'Missing "to", "headers", or "rows"' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const result = await client.sendTable(to, title || 'Tabla', headers, rows);
    ReactionService.completeReactionByJid(to, '✅').catch(() => {});
    PresenceService.stopPresence(to);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Forward an existing message by its messageId
whatsappRouter.post('/forward-message', async (req: Request, res: Response) => {
  const { to, messageId, score, forceForward } = req.body;
  if (!to || !messageId) {
    res.status(400).json({ error: 'Missing "to" or "messageId"' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const result = await client.forwardMessage(to, messageId, { score, forceForward });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Send table only from an existing rich message
whatsappRouter.post('/send-table-from-message', async (req: Request, res: Response) => {
  const { to, messageId } = req.body;
  if (!to || !messageId) {
    res.status(400).json({ error: 'Missing "to" or "messageId"' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const result = await client.sendTableFromMessage(to, messageId);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Send media (image, audio, video, document)
whatsappRouter.post('/send-media', async (req: Request, res: Response) => {
  const { to, type, url, base64, caption, fileName, mimetype, ptt } = req.body;
  if (!to || !type) {
    res.status(400).json({ error: 'Missing "to" or "type"' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const result = await client.sendMedia({
      to,
      type,
      url,
      base64,
      caption,
      fileName,
      mimetype,
      ptt,
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Update profile picture for user or group
whatsappRouter.post('/update-profile-picture', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { jid, filePath } = req.body;
  if (!jid || !filePath) {
    res.status(400).json({ error: 'Missing "jid" or "filePath"' });
    return;
  }
  try {
    const fs = await import('node:fs');
    const child_process = await import('node:child_process');
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `File not found: ${filePath}` });
      return;
    }
    const tmpResized = `/tmp/wa_pfp_${Date.now()}.jpg`;
    child_process.execSync(`/usr/bin/sips -s format jpeg -s formatOptions 60 -z 640 640 "${filePath}" --out "${tmpResized}"`);
    const img = fs.readFileSync(tmpResized);
    try { fs.unlinkSync(tmpResized); } catch (_) {}

    const cleanJid = jid.includes('@') ? jid : `${jid}@g.us`;
    if (!client.sock || !client.getStatus().isConnected) {
      throw new Error(`WhatsApp client (${client.sessionId}) is not connected`);
    }
    await client.sock.query({
      tag: 'iq',
      attrs: {
        target: cleanJid,
        to: 's.whatsapp.net',
        type: 'set',
        xmlns: 'w:profile:picture'
      },
      content: [
        {
          tag: 'picture',
          attrs: { type: 'image' },
          content: img
        }
      ]
    });
    res.json({ success: true, jid: cleanJid, account: client.sessionId });
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

whatsappRouter.post('/restart-daemon', (_req: Request, res: Response) => {
  res.json({ success: true, message: 'Restarting daemon...' });
  setTimeout(() => {
    process.exit(0);
  }, 200);
});

// Send audio voice note with TTS
whatsappRouter.post('/send-voice-note', async (req: Request, res: Response) => {
  const { to, text, voice } = req.body;
  if (!to || !text) {
    res.status(400).json({ error: 'Missing "to" or "text"' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const result = await client.sendVoiceNote(to, text, voice);
    ReactionService.completeReactionByJid(to, '✅').catch(() => {});
    PresenceService.stopPresence(to);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Edit existing message
whatsappRouter.post('/edit-message', async (req: Request, res: Response) => {
  const { to, messageId, text } = req.body;
  if (!to || !messageId || !text) {
    res.status(400).json({ error: 'Missing "to", "messageId", or "text"' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const result = await client.editText(to, messageId, text);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Update or toggle presence status (composing, recording, paused)
whatsappRouter.post('/presence', async (req: Request, res: Response) => {
  const { to, conversationId, presence, keepRepeating, durationMs } = req.body;
  if (!presence) {
    res.status(400).json({ error: 'Missing "presence" parameter ("composing", "recording", or "paused")' });
    return;
  }
  try {
    if (presence === 'paused') {
      if (conversationId) {
        PresenceService.stopByConversationId(conversationId);
      }
      if (to) {
        PresenceService.stopPresence(to, true);
      }
      res.json({ success: true, presence: 'paused' });
      return;
    }

    if (conversationId) {
      const targets = db.getLinksByConversationId(conversationId);
      const designatedAccount = targets[0]?.senderAccount || 'secundaria';
      const started = PresenceService.startForConversation({
        conversationId,
        presence,
        account: designatedAccount,
        maxDurationMs: durationMs,
      });
      res.json({ success: true, conversationId, presence, started });
      return;
    }

    if (to) {
      const { client, effectiveAccountId } = await resolveClientForTarget(req, to);
      if (keepRepeating !== false) {
        PresenceService.startPresence({
          targetJid: to,
          presence,
          account: effectiveAccountId,
          maxDurationMs: durationMs,
        });
      } else {
        await client.sendPresence(to, presence);
      }
      res.json({ success: true, to, presence, account: effectiveAccountId });
      return;
    }

    res.status(400).json({ error: 'Must provide either "to" (target JID) or "conversationId"' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// List active presence heartbeats
whatsappRouter.get('/presence', (_req: Request, res: Response) => {
  res.json({ active: PresenceService.getActivePresences() });
});

// Send reaction emoji
whatsappRouter.post('/reaction', async (req: Request, res: Response) => {
  const { to, messageId, emoji } = req.body;
  if (!to || !messageId) {
    res.status(400).json({ error: 'Missing to or messageId' });
    return;
  }
  try {
    const { client } = await resolveClientForTarget(req, to);
    const result = await client.sendReaction(to, messageId, emoji || '');
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Download media from message
whatsappRouter.post('/download-media', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { messageId } = req.body;
  if (!messageId) {
    res.status(400).json({ error: 'Missing messageId' });
    return;
  }
  try {
    const downloaded = await client.downloadMedia(messageId);
    res.json({ success: true, ...downloaded });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Transcribe voice note audio with Gemini
whatsappRouter.post('/transcribe-audio', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { messageId } = req.body;
  if (!messageId) {
    res.status(400).json({ error: 'Missing messageId' });
    return;
  }
  try {
    const transcript = await client.transcribeAudio(messageId);
    res.json({ success: true, messageId, transcript });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Get chat messages
whatsappRouter.get('/messages', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const chatId = req.query.chatId as string;
  const limit = Number(req.query.limit) || 50;
  const offset = Number(req.query.offset) || 0;
  if (!chatId) {
    res.status(400).json({ error: 'Missing chatId query param' });
    return;
  }
  const jid = client.formatJid(chatId);
  const messages = store.getMessages(jid, limit, offset, accountId);
  res.json({ chatId: jid, count: messages.length, messages });
});

// Search message history with SQLite FTS5
whatsappRouter.get('/search', (req: Request, res: Response) => {
  const accountId = req.query.account as string | undefined;
  const query = (req.query.q as string) || '';
  const chatId = req.query.chatId ? (req.query.chatId as string) : undefined;
  const limit = Number(req.query.limit) || 30;
  const offset = Number(req.query.offset) || 0;

  const results = store.searchMessages({
    query,
    chatId,
    accountId: accountId && accountId !== 'all' ? accountId : undefined,
    limit,
    offset,
  });
  res.json(results);
});

// Import exported chat (.txt)
whatsappRouter.post('/import-chat', (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  try {
    const { text, chatName, phone, myNames } = req.body;
    if (!text || typeof text !== 'string') {
      res.status(400).json({ success: false, error: 'Missing "text" property in request body' });
      return;
    }

    const parsed = parseWhatsAppTxt({
      rawText: text,
      chatName: chatName?.trim() || undefined,
      targetJid: phone ? client.formatJid(phone) : undefined,
      myNames: myNames ? myNames.split(',').map((n: string) => n.trim()) : undefined,
    });

    if (parsed.messages.length === 0) {
      res.status(400).json({ success: false, error: 'No valid WhatsApp messages found in text' });
      return;
    }

    // Upsert contact and chat in database for this account
    db.upsertContact(parsed.targetJid, parsed.chatName, parsed.chatName, accountId);

    // Perform deduplicated batch insert
    const result = db.importMessagesDeduplicated(parsed.messages, accountId);
    const stats = db.getStats(accountId);

    res.json({
      success: true,
      totalParsed: parsed.totalParsed,
      inserted: result.inserted,
      skippedDuplicates: result.skipped,
      chatName: parsed.chatName,
      targetJid: parsed.targetJid,
      dbStats: stats,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Create and assign WhatsApp label
whatsappRouter.post('/labels/create-and-assign', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { name, color, chatIds } = req.body;

  if (!name) {
    res.status(400).json({ error: 'Missing label name' });
    return;
  }

  try {
    const labelResult = await client.addLabel(name, color || 1);
    const assigned: any[] = [];

    if (Array.isArray(chatIds)) {
      for (const chatId of chatIds) {
        try {
          await client.addChatLabel(chatId, labelResult.labelId);
          assigned.push({ chatId, success: true });
        } catch (err: any) {
          assigned.push({ chatId, success: false, error: err.message });
        }
      }
    }

    res.json({
      success: true,
      labelId: labelResult.labelId,
      name,
      assignedCount: assigned.filter(a => a.success).length,
      assigned,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Newsletter queries
whatsappRouter.get('/newsletter/resolve', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const code = (req.query.code as string) || '';
  if (!code) {
    res.status(400).json({ error: 'Missing code' });
    return;
  }
  if (!client.sock || !client.getStatus().isConnected) {
    res.status(500).json({ error: 'WhatsApp client is not connected' });
    return;
  }
  try {
    const cleanCode = code.replace(/.*whatsapp\.com\/channel\//, '').trim();
    const queryId = (req.query.queryId as string) || '6563316087068696';
    const payload = {
      variables: {
        fetch_creation_time: true,
        fetch_full_image: true,
        fetch_viewer_metadata: false,
        input: {
          key: cleanCode,
          type: 'INVITE'
        }
      }
    };
    const node = {
      tag: 'iq',
      attrs: {
        to: 's.whatsapp.net',
        type: 'get',
        xmlns: 'w:mex'
      },
      content: [
        {
          tag: 'query',
          attrs: {
            query_id: queryId
          },
          content: Buffer.from(JSON.stringify(payload))
        }
      ]
    };
    const result = await (client.sock as any).query(node, 10000);
    // If result has content with buffer, try to stringify
    let parsed: any = null;
    try {
      const child = result.content?.find?.((c: any) => c.tag === 'result');
      if (child && child.content) {
        parsed = Buffer.isBuffer(child.content) ? JSON.parse(child.content.toString('utf8')) : child.content;
      }
    } catch (_) {}
    res.json({ success: true, result, parsed });
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

whatsappRouter.get('/newsletter/subscribed', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  if (!client.sock || !client.getStatus().isConnected) {
    res.status(500).json({ error: 'WhatsApp client is not connected' });
    return;
  }
  try {
    const queryId = (req.query.queryId as string) || '6388546374527196';
    const node = {
      tag: 'iq',
      attrs: {
        to: 's.whatsapp.net',
        type: 'get',
        xmlns: 'w:mex'
      },
      content: [
        {
          tag: 'query',
          attrs: {
            query_id: queryId
          },
          content: Buffer.from(JSON.stringify({ variables: {} }))
        }
      ]
    };
    const result = await (client.sock as any).query(node, 10000);
    let parsed: any = null;
    try {
      const child = result.content?.find?.((c: any) => c.tag === 'result');
      if (child && child.content) {
        parsed = Buffer.isBuffer(child.content) ? JSON.parse(child.content.toString('utf8')) : child.content;
      }
    } catch (_) {}
    res.json({ success: true, result, parsed });
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

whatsappRouter.post('/newsletter/send-audio', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { to, url, filePath } = req.body;
  const targetJid = to || '';
  const audioPath = filePath || url;

  if (!audioPath || !fs.existsSync(audioPath)) {
    res.status(400).json({ error: `Audio file not found: ${audioPath}` });
    return;
  }
  if (!client.sock || !client.getStatus().isConnected) {
    res.status(500).json({ error: 'WhatsApp client is not connected' });
    return;
  }

  try {
    const oggPath = `/tmp/ptt_${Date.now()}.ogg`;
    const isTemp = true;
    const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
    await execFileAsync(ffmpeg, [
      '-y',
      '-i', audioPath,
      '-map_metadata', '-1',
      '-c:a', 'libopus',
      '-b:a', '32k',
      '-vbr', 'on',
      '-compression_level', '10',
      '-frame_duration', '20',
      '-application', 'voip',
      '-ar', '48000',
      '-ac', '1',
      oggPath
    ]);

    const buffer = fs.readFileSync(oggPath);
    let durationSeconds = 15;
    try {
      const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', oggPath]);
      durationSeconds = Math.round(parseFloat(stdout.trim())) || 15;
    } catch (_) {}

    const mediaConn = await (client.sock as any).refreshMediaConn(false);
    const host = mediaConn.hosts[0].hostname;
    const auth = encodeURIComponent(mediaConn.auth);

    const hash = crypto.createHash('sha256').update(buffer).digest();
    const token = hash.toString('base64url');

    const uploadUrl = `https://${host}/newsletter/newsletter-audio/${token}?auth=${auth}&token=${token}`;
    const uploadRes = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Origin': 'https://web.whatsapp.com',
        'Referer': 'https://web.whatsapp.com/',
      },
      body: buffer,
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text();
      res.status(500).json({ error: `Upload failed HTTP ${uploadRes.status}`, details: errText });
      return;
    }

    const uploadData = await uploadRes.json() as any;

    const waveform = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      const val = Math.floor(20 + Math.sin(i * 0.3) * 35 + Math.random() * 25);
      waveform[i] = Math.min(100, Math.max(5, val));
    }

    const msgId = '3EB0' + Array.from({ length: 18 }, () => Math.floor(Math.random() * 16).toString(16).toUpperCase()).join('');
    const audioMessage = {
      url: uploadData.url,
      directPath: uploadData.direct_path,
      fileSha256: hash,
      fileLength: buffer.length,
      mimetype: 'audio/ogg; codecs=opus',
      seconds: durationSeconds,
      ptt: true,
      waveform: waveform,
    };

    const bytes = proto.Message.encode({ audioMessage }).finish();
    const stanza = {
      tag: 'message',
      attrs: {
        to: targetJid,
        id: msgId,
        type: 'media',
        ...(uploadData.handle ? { media_id: uploadData.handle } : {})
      },
      content: [
        {
          tag: 'plaintext',
          attrs: { mediatype: 'audio' },
          content: bytes
        }
      ]
    };

    await (client.sock as any).sendNode(stanza);

    if (isTemp && fs.existsSync(oggPath)) {
      try { fs.unlinkSync(oggPath); } catch (_) {}
    }

    res.json({
      success: true,
      messageId: msgId,
      uploadData,
      durationSeconds,
      targetJid
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// Scheduled Messages: List
whatsappRouter.get('/scheduled-messages', (req: Request, res: Response) => {
  const status = req.query.status as string | undefined;
  const limit = Number(req.query.limit) || 50;
  const messages = store.getAllScheduledMessages(status, limit);
  const formatted = messages.map((m: any) => {
    let payload = m.payload;
    try {
      payload = JSON.parse(m.payload);
    } catch {}
    return {
      ...m,
      payload,
      scheduledAtReadable: new Date(m.scheduled_at).toLocaleString(),
      createdAtReadable: new Date(m.created_at).toLocaleString(),
    };
  });
  res.json({ count: formatted.length, scheduledMessages: formatted });
});

// Scheduled Messages: Cancel
whatsappRouter.post('/scheduled-messages/:id/cancel', (req: Request, res: Response) => {
  const id = String(req.params.id);
  const existing = store.getScheduledMessageById(id);
  if (!existing) {
    res.status(404).json({ error: `Scheduled message not found: ${id}` });
    return;
  }
  if (existing.status !== 'pending') {
    res.status(400).json({ error: `Cannot cancel scheduled message ${id} with status "${existing.status}"` });
    return;
  }
  const cancelled = store.cancelScheduledMessage(id);
  res.json({ success: cancelled, id, status: 'cancelled' });
});

// Scheduled Messages: Delete
whatsappRouter.delete('/scheduled-messages/:id', (req: Request, res: Response) => {
  const id = String(req.params.id);
  const deleted = store.deleteScheduledMessage(id);
  res.json({ success: deleted, id });
});

// On-Demand History Sync from Phone
whatsappRouter.post('/sync-history', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { chatJids, count } = req.body;

  if (!chatJids || (Array.isArray(chatJids) && chatJids.length === 0)) {
    res.status(400).json({ error: 'Missing chatJids in request body' });
    return;
  }

  const targets = Array.isArray(chatJids) ? chatJids : [chatJids];
  const results: any[] = [];

  for (const jid of targets) {
    try {
      const msgId = await client.syncChatHistory(jid, Number(count) || 50);
      results.push({ chatJid: jid, success: true, requestMsgId: msgId });
    } catch (err: any) {
      results.push({ chatJid: jid, success: false, error: err.message });
    }
  }

  res.json({ count: results.length, results });
});

// Request placeholder resend for dropped/undecrypted messages
whatsappRouter.post('/messages/resend', async (req: Request, res: Response) => {
  const accountId = getAccountId(req);
  const client = sessionManager.getSession(accountId);
  const { keys } = req.body;

  if (!keys || !Array.isArray(keys) || keys.length === 0) {
    res.status(400).json({ error: 'Missing keys array in request body' });
    return;
  }

  const results: any[] = [];
  for (const k of keys) {
    try {
      const result = await client.requestPlaceholderResend(k);
      results.push({ key: k, success: true, result });
    } catch (err: any) {
      results.push({ key: k, success: false, error: err.message });
    }
  }

  res.json({ count: results.length, results });
});
