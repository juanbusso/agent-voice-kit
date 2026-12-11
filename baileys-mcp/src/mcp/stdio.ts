import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { store } from '../baileys/store.js';
import { db } from '../db/database.js';
import { CONFIG } from '../config/env.js';
import { AntigravityService } from '../services/antigravity.service.js';

async function callDaemonApi(path: string, method = 'GET', body?: any): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${CONFIG.PORT}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err: any) {
    throw new Error(`Daemon not reachable on port ${CONFIG.PORT}: ${err.message}`);
  }

  const text = await res.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${text.slice(0, 300)}`);
  }

  if (!res.ok && data?.error) {
    throw new Error(data.error);
  }

  return data;
}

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

function resolveAccountForTarget(targetJid: string, requestedAccount?: string): string {
  if (targetJid) {
    const link = findAntigravityLink(targetJid);
    if (link) {
      return link.senderAccount || 'secundaria';
    }
  }
  return requestedAccount || 'default';
}

export function createStdioMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: 'whatsapp-personal',
      version: '2.0.0',
    },
    {
      capabilities: {
        tools: {},
        logging: {},
      },
    }
  );

  // 1. Accounts & Multi-Session Management
  server.tool(
    'whatsapp_list_accounts',
    'List all registered WhatsApp accounts with their name, phone, connection status, message count, and chat count.',
    {},
    async () => {
      try {
        const data = await callDaemonApi('/api/accounts');
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error listing accounts: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_add_account',
    'Register and initialize a new WhatsApp account session. Generates QR code ready for scanning.',
    {
      id: z.string().describe('Unique identifier for this account session (e.g. "trabajo", "ventas", "cuenta2")'),
      name: z.string().optional().describe('Descriptive name for the account (e.g. "WhatsApp Trabajo")'),
    },
    async ({ id, name }) => {
      try {
        const data = await callDaemonApi('/api/accounts', 'POST', { id, name });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ...data,
                  note: `Account "${id}" created! Open http://localhost:${CONFIG.PORT} to scan the QR code.`,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error adding account: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_delete_account',
    'Disconnect and remove a WhatsApp account session and its auth credentials.',
    {
      id: z.string().describe('The account session ID to delete (cannot delete "default")'),
    },
    async ({ id }) => {
      try {
        const data = await callDaemonApi(`/api/accounts/${encodeURIComponent(id)}`, 'DELETE');
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error deleting account: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_get_status',
    'Get current WhatsApp connection state, user information, and QR status for an account.',
    {
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ account }) => {
      try {
        const accParam = account ? `?account=${encodeURIComponent(account)}` : '';
        const data = await callDaemonApi(`/api/status${accParam}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error checking status: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_restart_session',
    'Restart the WhatsApp connection socket for an account.',
    {
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ account }) => {
      try {
        const acc = account || 'default';
        const data = await callDaemonApi(`/api/accounts/${encodeURIComponent(acc)}/restart`, 'POST');
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error restarting session: ${err.message}` }],
        };
      }
    }
  );

function parseSchedule(val: string | number | undefined | null): number | null {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    if (val > 100000000000) return val;
    return Date.now() + val * 1000;
  }
  const str = String(val).trim();
  const relMatch = str.match(/^(\+)?\s*(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|hour|hours|d|day|days)?$/i);
  if (relMatch) {
    const amount = parseInt(relMatch[2], 10);
    const unit = (relMatch[3] || 's').toLowerCase();
    let mult = 1000;
    if (unit.startsWith('s')) mult = 1000;
    else if (unit.startsWith('m')) mult = 60 * 1000;
    else if (unit.startsWith('h')) mult = 3600 * 1000;
    else if (unit.startsWith('d')) mult = 86400 * 1000;
    return Date.now() + amount * mult;
  }
  const parsed = new Date(str).getTime();
  if (isNaN(parsed)) throw new Error(`Invalid schedule format: "${val}"`);
  return parsed;
}

  // 2. Messaging & Reactions
  server.tool(
    'whatsapp_send_text',
    'Send a WhatsApp text message to a phone number, group JID, or @lid JID. Supports phone numbers, @s.whatsapp.net, and @lid. Messages to contacts with an active LID thread will automatically route to their active chat.',
    {
      to: z
        .string()
        .describe(
          'Target phone number (e.g. +5491123456789 or 5491123456789) or JID (e.g. 5491123456789@s.whatsapp.net or 12345@lid)'
        ),
      message: z.string().describe('The text message content to send'),
      account: z.string().optional().describe('Account ID to send from (default: "default")'),
      schedule: z.union([z.string(), z.number()]).optional().describe('Optional schedule: relative time (e.g. "5m", "5 min", "300s", or delay in seconds number 300) or ISO 8601 date string. Aliases scheduledAt.'),
      scheduledAt: z.string().optional().describe('Optional ISO 8601 timestamp to schedule this message in the future (e.g. "2026-09-03T15:00:00Z"). Leave empty to send immediately.'),
    },
    async ({ to, message, account, schedule, scheduledAt }) => {
      try {
        const acc = resolveAccountForTarget(to, account);
        const timestamp = parseSchedule(schedule ?? scheduledAt);
        if (timestamp !== null) {
          if (timestamp <= Date.now()) throw new Error('Schedule time must be in the future');
          const id = 'sched_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
          store.addScheduledMessage({
            id,
            targetJid: to,
            messageType: 'text',
            payload: JSON.stringify({ text: message }),
            accountId: acc,
            scheduledAt: timestamp,
          });
          return {
            content: [{ type: 'text', text: `Message successfully scheduled for ${new Date(timestamp).toLocaleString()} (ID: ${id})` }],
          };
        }

        const res = await callDaemonApi(`/api/send-message?account=${encodeURIComponent(acc)}`, 'POST', {
          to,
          text: message,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to send/schedule text message: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_edit_message',
    'Edit an existing text message previously sent by the bot.',
    {
      to: z.string().describe('Target phone number or chat/group JID'),
      messageId: z.string().describe('The ID of the message to edit'),
      text: z.string().describe('The new updated text content for the message'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ to, messageId, text, account }) => {
      try {
        const acc = resolveAccountForTarget(to, account);
        const res = await callDaemonApi(`/api/edit-message?account=${encodeURIComponent(acc)}`, 'POST', {
          to,
          messageId,
          text,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to edit message: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_table',
    'Send a native Meta AI interactive table to a WhatsApp chat or group using the GenATableUXPrimitive protocol.',
    {
      to: z
        .string()
        .describe('Target phone number (e.g. +5491123456789) or group JID (e.g. 120363000000000000@g.us)'),
      title: z.string().describe('Table title'),
      headers: z.array(z.string()).describe('Array of column header names (e.g. ["ID", "Tienda", "Total"])'),
      rows: z
        .array(z.array(z.string()))
        .describe('2D array of rows with column values (e.g. [["kW194", "Kaypacha", "$229.207"], ["kW419", "Coquitos", "$217.015"]])'),
      account: z.string().optional().describe('Account ID to send from (e.g. "secundaria" or "default")'),
    },
    async ({ to, title, headers, rows, account }) => {
      try {
        const acc = resolveAccountForTarget(to, account);
        const res = await callDaemonApi(`/api/send-table?account=${encodeURIComponent(acc)}`, 'POST', {
          to,
          title,
          headers,
          rows,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to send table: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_forward_message',
    'Forward an existing message by its messageId to another chat or group. The message will display the native "Reenviado" (Forwarded) badge in WhatsApp.',
    {
      to: z
        .string()
        .describe('Target phone number (e.g. +5491123456789) or group JID (e.g. 120363000000000000@g.us)'),
      messageId: z.string().describe('The ID of the message to forward'),
      account: z.string().optional().describe('Account ID to send from (e.g. "secundaria" or "default")'),
      score: z
        .number()
        .optional()
        .describe('Forwarding score (1 for standard "Reenviado", 5+ for "Reenviado muchas veces"). Default: 1'),
    },
    async ({ to, messageId, account, score }) => {
      try {
        const acc = resolveAccountForTarget(to, account);
        const res = await callDaemonApi(`/api/forward-message?account=${encodeURIComponent(acc)}`, 'POST', {
          to,
          messageId,
          score,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to forward message: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_media',
    'Send a multimedia file (image, document/PDF, video, audio) to a WhatsApp user or group. Supports local absolute file path or public HTTP/HTTPS URL.',
    {
      to: z
        .string()
        .describe(
          'Target phone number (e.g. +5491123456789) or group JID (e.g. 120363000000000000@g.us)'
        ),
      type: z.enum(['image', 'document', 'video', 'audio']).describe('Media type'),
      url: z.string().describe('Absolute file path on disk (e.g. /Users/.../photo.jpg) or public HTTP/HTTPS URL'),
      caption: z.string().optional().describe('Optional caption/text to send alongside the image or media'),
      fileName: z.string().optional().describe('Optional custom file name for documents'),
      account: z.string().optional().describe('Account ID to send from (e.g. "secundaria" or "default")'),
      schedule: z.union([z.string(), z.number()]).optional().describe('Optional schedule: relative time (e.g. "5m", "300s", 300) or ISO 8601 string. Aliases scheduledAt.'),
      scheduledAt: z.string().optional().describe('Optional ISO 8601 timestamp to schedule this media message in the future. Leave empty to send immediately.'),
    },
    async ({ to, type, url, caption, fileName, account, schedule, scheduledAt }) => {
      try {
        const acc = resolveAccountForTarget(to, account);
        const timestamp = parseSchedule(schedule ?? scheduledAt);
        if (timestamp !== null) {
          if (timestamp <= Date.now()) throw new Error('Schedule time must be in the future');
          const id = 'sched_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
          store.addScheduledMessage({
            id,
            targetJid: to,
            messageType: 'media',
            payload: JSON.stringify({ mediaPath: url, mimeType: type, caption, fileName }),
            accountId: acc,
            scheduledAt: timestamp,
          });
          return {
            content: [{ type: 'text', text: `Media message successfully scheduled for ${new Date(timestamp).toLocaleString()} (ID: ${id})` }],
          };
        }

        const res = await callDaemonApi(`/api/send-media?account=${encodeURIComponent(acc)}`, 'POST', {
          to,
          type,
          url,
          caption,
          fileName,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to send/schedule media: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_list_scheduled_messages',
    'List all scheduled WhatsApp messages waiting to be sent, or filter by status (pending, sent, cancelled, failed, all).',
    {
      status: z.enum(['pending', 'sent', 'cancelled', 'failed', 'all']).optional().default('pending').describe('Filter by status (default: "pending")'),
      limit: z.number().min(1).max(100).optional().default(50).describe('Max messages to return (default 50)'),
    },
    async ({ status, limit }) => {
      try {
        const res = await callDaemonApi(`/api/scheduled-messages?status=${encodeURIComponent(status || 'pending')}&limit=${limit || 50}`, 'GET');
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to list scheduled messages: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_cancel_scheduled_message',
    'Cancel a pending scheduled WhatsApp message before it is sent.',
    {
      id: z.string().describe('The ID of the scheduled message to cancel (e.g. "sched_1789033859070_348")'),
    },
    async ({ id }) => {
      try {
        const res = await callDaemonApi(`/api/scheduled-messages/${encodeURIComponent(id)}/cancel`, 'POST');
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to cancel scheduled message: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_reaction',
    'React to a specific WhatsApp message with an emoji.',
    {
      to: z.string().describe('Phone number or JID of the chat'),
      messageId: z.string().describe('The ID of the message to react to'),
      emoji: z.string().describe('Emoji character (e.g. "👍", "❤️", "🔥", "😂") or empty string to remove reaction'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ to, messageId, emoji, account }) => {
      try {
        const acc = resolveAccountForTarget(to, account);
        const res = await callDaemonApi(`/api/reaction?account=${encodeURIComponent(acc)}`, 'POST', {
          to,
          messageId,
          emoji,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to send reaction: ${err.message}` }],
        };
      }
    }
  );

  // 3. Contacts & Number Verification
  server.tool(
    'whatsapp_check_number',
    'Verify if a phone number is registered on WhatsApp.',
    {
      phone: z.string().describe('Phone number to check (e.g. +5491123456789)'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ phone, account }) => {
      try {
        const acc = account || 'default';
        const res = await callDaemonApi(`/api/check-number?phone=${encodeURIComponent(phone)}&account=${encodeURIComponent(acc)}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to check number: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_search_contacts',
    'Search through contacts in SQLite by name, phone number, or pushName. Contacts may appear with @s.whatsapp.net and/or @lid. You can safely send to either JID (the system auto-routes to their active chat thread).',
    {
      query: z.string().describe('Contact name or phone query to search'),
      limit: z.number().min(1).max(50).optional().default(20).describe('Max results to return (default 20)'),
      account: z.string().optional().describe('Account ID filter, or "all" to search across all accounts (default: "all")'),
    },
    async ({ query, limit, account }) => {
      const contacts = store.searchContacts(query, limit, account || 'all');
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: contacts.length, query, contacts }, null, 2),
          },
        ],
      };
    }
  );

  // 4. Groups Management
  server.tool(
    'whatsapp_get_groups',
    'List WhatsApp groups you participate in with name, unread count, and last message timestamp.',
    {
      limit: z.number().min(1).max(100).optional().default(50).describe('Max groups to return (default 50)'),
      offset: z.number().min(0).optional().default(0).describe('Pagination offset'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ limit, offset, account }) => {
      const groups = store.getGroups(limit, offset, account);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: groups.length, offset, groups }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_get_group_metadata',
    'Get full group details: subject, description, creation date, and list of participants/admins.',
    {
      groupId: z.string().describe('Group JID (e.g. 5491100000000-1345669656@g.us or ID without @g.us)'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ groupId, account }) => {
      try {
        const acc = account || 'default';
        const data = await callDaemonApi(`/api/group-metadata?groupId=${encodeURIComponent(groupId)}&account=${encodeURIComponent(acc)}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to get group metadata: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_create_group',
    'Create a new WhatsApp group with a title and optional participant phone numbers.',
    {
      title: z.string().describe('The name/title of the WhatsApp group (e.g. "🤖 Antigravity AI")'),
      participants: z
        .array(z.string())
        .optional()
        .describe('Optional array of participant phone numbers or JIDs to add to the group'),
      account: z.string().optional().describe('Account ID to create the group from (default: "default")'),
    },
    async ({ title, participants, account }) => {
      try {
        const acc = account || 'default';
        const data = await callDaemonApi(`/api/create-group?account=${encodeURIComponent(acc)}`, 'POST', { title, participants });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(data, null, 2),
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to create group: ${err.message}` }],
        };
      }
    }
  );

  // 5. Unread Summary & Daily Brief
  server.tool(
    'whatsapp_get_unread_summary',
    'Get a compact summary of all chats with unread messages and their latest message snippet.',
    {
      account: z.string().optional().describe('Account ID filter, or "all" for all accounts (default: "all")'),
    },
    async ({ account }) => {
      const unread = store.getUnreadSummary(account || 'all');
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: unread.length, unreadChats: unread }, null, 2),
          },
        ],
      };
    }
  );

  // 6. Media & Audio Transcription
  server.tool(
    'whatsapp_download_media',
    'Download and cache an attached image, video, audio voice note, document, or sticker to local disk.',
    {
      messageId: z.string().describe('The ID of the message containing multimedia'),
      account: z.string().optional().describe('Account ID (default: "default")'),
      returnImageContent: z.boolean().optional().describe('If true and the media is an image, returns the image directly in the MCP response as base64. Use this to view images sent via WhatsApp.'),
      conversationId: z.string().optional().describe('Optional. Your conversation ID. If provided, copies the file into your safe brain directory so you can read it without hitting sandbox permission prompts.'),
    },
    async ({ messageId, account, returnImageContent, conversationId }) => {
      try {
        const acc = account || 'default';
        const res = await callDaemonApi(`/api/download-media?account=${encodeURIComponent(acc)}`, 'POST', { messageId });
        
        const fs = await import('fs/promises');
        const path = await import('path');

        if (returnImageContent && res.mimeType?.startsWith('image/')) {
          const base64Data = await fs.readFile(res.filePath, { encoding: 'base64' });
          return {
            content: [{ type: 'image', data: base64Data, mimeType: res.mimeType }],
          };
        }

        if (conversationId) {
          const os = await import('os');
          const homedir = os.homedir();
          const targetDir = path.join(homedir, '.gemini/antigravity/brain', conversationId, '.tempmediaStorage');
          await fs.mkdir(targetDir, { recursive: true });
          const targetPath = path.join(targetDir, path.basename(res.filePath));
          await fs.copyFile(res.filePath, targetPath);
          res.filePath = targetPath;
        }

        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to download media: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_transcribe_audio',
    'Transcribe a WhatsApp audio voice note message using Google Gemini AI.',
    {
      messageId: z.string().describe('The ID of the audio message to transcribe'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ messageId, account }) => {
      try {
        const acc = account || 'default';
        const res = await callDaemonApi(`/api/transcribe-audio?account=${encodeURIComponent(acc)}`, 'POST', { messageId });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to transcribe audio: ${err.message}` }],
        };
      }
    }
  );

  // 7. Shared Links & Media
  server.tool(
    'whatsapp_get_shared_links',
    'Extract all HTTP/HTTPS links shared in a chat or globally across WhatsApp messages.',
    {
      chatId: z.string().optional().describe('Optional chat JID or phone number to filter links'),
      limit: z.number().min(1).max(100).optional().default(50).describe('Max links to return (default 50)'),
      account: z.string().optional().describe('Account ID filter (default: "all")'),
    },
    async ({ chatId, limit, account }) => {
      const links = store.getSharedLinks(chatId, limit, account || 'all');
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: links.length, chatId, links }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_get_shared_media',
    'List all media messages (images, videos, audio, documents) in a specific chat with captions and timestamps.',
    {
      chatId: z.string().describe('Chat JID or phone number'),
      limit: z.number().min(1).max(100).optional().default(50).describe('Max media items to return (default 50)'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ chatId, limit, account }) => {
      const media = store.getSharedMedia(chatId, limit, account);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: media.length, chatId, media }, null, 2),
          },
        ],
      };
    }
  );

  // 8. Chat & Message Browsing
  server.tool(
    'whatsapp_get_chats',
    'List recent WhatsApp chats with last message preview and unread counters.',
    {
      limit: z.number().min(1).max(100).optional().default(30).describe('Max chats to return (default 30)'),
      offset: z.number().min(0).optional().default(0).describe('Pagination offset'),
      account: z.string().optional().describe('Account ID filter, or "all" for all accounts (default: "default")'),
    },
    async ({ limit, offset, account }) => {
      const chats = store.getChats(limit, offset, account);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: chats.length, offset, chats }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_get_messages',
    'Get chronological message history for a specific WhatsApp chat from SQLite. IMPORTANT: If a person has both a @lid and a @s.whatsapp.net JID, you MUST pass BOTH in an array to get their complete merged chat history.',
    {
      chatId: z
        .union([z.string(), z.array(z.string())])
        .describe('The chat JID or array of JIDs to fetch merged history (e.g. "123@s.whatsapp.net" or ["123@s.whatsapp.net", "456@lid"])'),
      limit: z.number().min(1).max(100).optional().default(50).describe('Number of messages to retrieve (default 50)'),
      offset: z.number().min(0).optional().default(0).describe('Pagination offset'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ chatId, limit, offset, account }) => {
      const messages = store.getMessages(chatId, limit, offset, account);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ chatId, count: messages.length, offset, messages }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_search_messages',
    'Search through WhatsApp message history using fast Full-Text Search (FTS5).',
    {
      query: z.string().describe('Search query text (e.g. "factura", "presupuesto", "link de pago", "reunion")'),
      chatId: z.string().optional().describe('Optional chat JID or phone number to restrict search to a single chat'),
      limit: z.number().min(1).max(100).optional().default(30).describe('Max results to return (default 30)'),
      offset: z.number().min(0).optional().default(0).describe('Pagination offset'),
      account: z.string().optional().describe('Account ID filter, or "all" to search across all accounts (default: "all")'),
    },
    async ({ query, chatId, limit, offset, account }) => {
      const results = store.searchMessages({
        query,
        chatId,
        accountId: account && account !== 'all' ? account : undefined,
        limit,
        offset,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                query,
                totalFound: results.total,
                returned: results.messages.length,
                offset: results.offset,
                messages: results.messages,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_get_db_stats',
    'Get SQLite storage metrics: total stored messages, chats, contacts, and database size in MB.',
    {
      account: z.string().optional().describe('Account ID filter, or "all" for global totals (default: "all")'),
    },
    async ({ account }) => {
      const stats = store.getStats(account && account !== 'all' ? account : undefined);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ...stats,
                dbSizeFormatted: `${(stats.dbSizeBytes / (1024 * 1024)).toFixed(2)} MB`,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_get_recent_conversations',
    'Get active WhatsApp conversations from the last N hours with unread counts and recent messages snippet.',
    {
      hours: z.number().optional().describe('Number of hours to look back (default: 24)'),
      limit: z.number().optional().describe('Max number of conversations to return (default: 20)'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ hours, limit, account }) => {
      try {
        const queryParams = new URLSearchParams();
        if (hours) queryParams.set('hours', String(hours));
        if (limit) queryParams.set('limit', String(limit));
        if (account) queryParams.set('account', account);

        const data = await callDaemonApi(`/api/recent-conversations?${queryParams.toString()}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error fetching recent conversations: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_mark_as_read',
    'Mark a WhatsApp chat as read and clear unread count in SQLite.',
    {
      chatId: z.string().describe('Chat or group JID to mark as read'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ chatId, account }) => {
      try {
        const data = await callDaemonApi('/api/mark-read', 'POST', { chatId, account });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error marking chat as read: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_get_group_invite_link',
    'Generate or retrieve the WhatsApp group invite link for a specific group.',
    {
      groupId: z.string().describe('The group JID (e.g. 120363000000000000@g.us)'),
      account: z.string().optional().describe('Account ID (default: "default")'),
    },
    async ({ groupId, account }) => {
      try {
        const queryParams = new URLSearchParams({ groupId });
        if (account) queryParams.set('account', account);

        const data = await callDaemonApi(`/api/group-invite-link?${queryParams.toString()}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error getting group invite link: ${err.message}` }],
        };
      }
    }
  );

  // --- Subscriptions Tools ---

  server.tool(
    'whatsapp_subscribe_to_chat',
    'Subscribe an Antigravity conversation to receive automatic notifications whenever a new message arrives in a specific WhatsApp contact or group.',
    {
      chatJid: z.string().describe('Phone number or group JID (e.g. 5491123456789@s.whatsapp.net or 120363000000000000@g.us)'),
      conversationId: z.string().describe('The Antigravity Conversation ID that will receive the notification'),
      chatName: z.string().optional().describe('Descriptive name of the contact or group'),
      senderAccount: z.string().optional().describe('Account to use for future responses (default: "secundaria")'),
    },
    async ({ chatJid, conversationId, chatName, senderAccount }) => {
      try {
        const data = await callDaemonApi('/api/subscriptions', 'POST', {
          chatJid,
          conversationId,
          chatName,
          senderAccount,
          isActive: true,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error subscribing to chat: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_unsubscribe_from_chat',
    'Unsubscribe an Antigravity conversation from receiving new message notifications for a specific WhatsApp contact or group.',
    {
      chatJid: z.string().describe('Phone number or group JID'),
      conversationId: z.string().optional().describe('Specific Antigravity Conversation ID (or omit to remove all subscriptions for this chat)'),
    },
    async ({ chatJid, conversationId }) => {
      try {
        // Query to find matching subscription ID
        const subsData = await callDaemonApi(`/api/subscriptions?chatJid=${encodeURIComponent(chatJid)}`);
        const matching = (subsData.subscriptions || []).filter((s: any) => !conversationId || s.conversationId === conversationId);
        
        for (const sub of matching) {
          await callDaemonApi(`/api/subscriptions/${sub.id}`, 'DELETE');
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, removedCount: matching.length, chatJid, conversationId }, null, 2),
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error unsubscribing: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_list_subscriptions',
    'List active subscriptions where Antigravity conversations are listening to WhatsApp contacts or groups.',
    {
      chatJid: z.string().optional().describe('Optional filter by chat JID'),
    },
    async ({ chatJid }) => {
      try {
        const queryParams = chatJid ? `?chatJid=${encodeURIComponent(chatJid)}` : '';
        const data = await callDaemonApi(`/api/subscriptions${queryParams}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error listing subscriptions: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_to_linked_chat',
    'Send a message, update, or media to the WhatsApp group or chat linked to an Antigravity conversation ID without needing to know the target WhatsApp JID or account.',
    {
      conversationId: z.string().describe('The Antigravity Conversation ID (UUID)'),
      message: z.string().optional().describe('Text message to send'),
      sendVoiceNote: z.boolean().optional().describe('If true, synthesizes and sends an audio voice note (PTT with waveform) along with the text message'),
      voiceNoteText: z.string().optional().describe('Custom text for the voice note. If omitted and sendVoiceNote is true, speaks the message text'),
      voice: z.string().optional().describe('Optional voice provider/name (default: "gemini:Aoede", or "whisper", "elevenlabs", "es-UY-MateoNeural")'),
      presence: z.enum(['composing', 'recording', 'paused']).optional().describe('Presence status: "composing" (escribiendo...), "recording" (grabando audio...), or "paused"'),
      reaction: z.string().optional().describe('Emoji to react to the user message with (default on finish: "✅")'),
      mediaPath: z.string().optional().describe('Absolute file path to local media file (image/pdf/audio/video)'),
      mediaUrl: z.string().optional().describe('Public HTTP URL of media to send'),
      mediaType: z.enum(['image', 'video', 'audio', 'document']).optional().describe('Media type if sending media (default: image)'),
      caption: z.string().optional().describe('Caption text when sending media'),
      fileName: z.string().optional().describe('Original filename for documents'),
      editMessageId: z.string().optional().describe('Optional message ID to edit in place instead of sending a new message'),
    },
    async ({ conversationId, message, editMessageId, sendVoiceNote, voiceNoteText, voice, presence, reaction, mediaPath, mediaUrl, mediaType, caption, fileName }) => {
      try {
        const data = await callDaemonApi('/api/antigravity-links/send', 'POST', {
          conversationId,
          message,
          editMessageId,
          sendVoiceNote,
          voiceNoteText,
          voice,
          presence,
          reaction,
          mediaPath,
          mediaUrl,
          mediaType,
          caption,
          fileName,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error sending to linked chat: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_reprocess_group_message',
    'Re-processes an incoming WhatsApp message by its messageId, ensuring it is transcribed (if audio) and routed to the corresponding linked Antigravity conversation.',
    {
      messageId: z.string().describe('The WhatsApp messageId to reprocess and route to Antigravity'),
    },
    async ({ messageId }) => {
      try {
        const data = await callDaemonApi('/api/antigravity-links/reprocess-message', 'POST', { messageId });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error reprocessing message: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_start_live_progress',
    'Start a live progress message in the linked WhatsApp group that continuously edits itself with real-time tool execution from transcript.jsonl.',
    {
      conversationId: z.string().describe('The Antigravity Conversation ID (UUID)'),
    },
    async ({ conversationId }) => {
      try {
        const data = await callDaemonApi('/api/antigravity-links/live-progress/start', 'POST', { conversationId });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error starting live progress: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_stop_live_progress',
    'Stop live progress tracking and mark the edited progress message as completed in the linked WhatsApp group.',
    {
      conversationId: z.string().describe('The Antigravity Conversation ID (UUID)'),
      statusText: z.string().optional().describe('Custom final text for the progress message (e.g. "✅ Tarea completada")'),
    },
    async ({ conversationId, statusText }) => {
      try {
        const data = await callDaemonApi('/api/antigravity-links/live-progress/stop', 'POST', { conversationId, customStatus: statusText });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error stopping live progress: ${err.message}` }],
        };
      }
    }
  );


  server.tool(
    'whatsapp_set_presence',
    'Update or control WhatsApp presence status (typing / composing, recording audio, or paused) for a specific chat or Antigravity conversation.',
    {
      presence: z.enum(['composing', 'recording', 'paused']).describe('Presence state: "composing" (escribiendo...), "recording" (grabando audio...), or "paused" (detener)'),
      conversationId: z.string().optional().describe('Antigravity Conversation ID (UUID) to update linked WhatsApp chat presence'),
      to: z.string().optional().describe('Target phone number or group JID (e.g. 120363000000000001@g.us)'),
      account: z.string().optional().describe('Account ID (e.g. "secundaria" or "default")'),
    },
    async ({ presence, conversationId, to, account }) => {
      try {
        let acc = account || 'secundaria';
        if (to) {
          acc = resolveAccountForTarget(to, account);
        } else if (conversationId) {
          const targets = db.getLinksByConversationId(conversationId);
          if (targets[0]?.senderAccount) {
            acc = targets[0].senderAccount;
          }
        }
        const res = await callDaemonApi(`/api/presence?account=${encodeURIComponent(acc)}`, 'POST', {
          presence,
          conversationId,
          to,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to set presence: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_voice_note',
    'Synthesizes text into natural speech and sends it as an official WhatsApp voice note (PTT with interactive sound wave bars).',
    {
      to: z
        .string()
        .describe('Target phone number (e.g. +5491123456789) or group JID (e.g. 120363000000000000@g.us)'),
      text: z.string().describe('The text message to synthesize into spoken audio'),
      voice: z.string().optional().describe('Optional voice name (default: "gemini:Aoede", or "whisper", "elevenlabs", "es-UY-MateoNeural")'),
      account: z.string().optional().describe('Account ID to send from (e.g. "secundaria" or "default")'),
    },
    async ({ to, text, voice, account }) => {
      try {
        const acc = resolveAccountForTarget(to, account);
        const res = await callDaemonApi(`/api/send-voice-note?account=${encodeURIComponent(acc)}`, 'POST', {
          to,
          text,
          voice,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to send voice note: ${err.message}` }],
        };
      }
    }
  );

  // 11. Antigravity Projects & Conversations
  server.tool(
    'whatsapp_list_antigravity_projects',
    'List all available Google Antigravity projects configured on this machine, including their project IDs (UUIDs), display names, workspace folders, and permission summaries.',
    {
      query: z.string().optional().describe('Optional filter by project name or ID'),
    },
    async ({ query }) => {
      try {
        const projects = AntigravityService.listProjects(query);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  count: projects.length,
                  projects,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to list Antigravity projects: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_create_antigravity_conversation',
    'Creates a new Google Antigravity conversation under a specified project ID (UUID), sends an initial prompt/message, and optionally links a WhatsApp group/chat to the new conversation so that future messages in that group are routed to this conversation.',
    {
      projectId: z
        .string()
        .describe('The target Antigravity Project ID (UUID), e.g. "00000000-0000-0000-0000-000000000001" for your workspace'),
      prompt: z.string().describe('Initial instruction or message to start the conversation with'),
      title: z.string().optional().describe('Optional conversation title (e.g. "[WhatsApp] Proyecto Demo")'),
      model: z.enum(['flash_lite', 'flash', 'pro']).optional().describe('Model to use (default: "flash")'),
      linkChatJid: z
        .string()
        .optional()
        .describe('Optional WhatsApp group or chat JID (e.g. "120363000000000000@g.us") to link to this new conversation'),
      linkChatName: z.string().optional().describe('Optional descriptive name for the linked chat/group'),
      senderAccount: z.string().optional().describe('Optional WhatsApp account session to use for replies (default: "secundaria")'),
    },
    async ({ projectId, prompt, title, model, linkChatJid, linkChatName, senderAccount }) => {
      try {
        const res = await AntigravityService.createConversation({
          projectId,
          prompt,
          title,
          model,
          linkChatJid,
          linkChatName,
          senderAccount,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to create Antigravity conversation: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_get_conversation_tasks',
    'Get background tasks, scheduled crons, timers, command jobs, and live execution status for an Antigravity conversation.',
    {
      conversationId: z.string().describe('The Antigravity Conversation ID (UUID)'),
    },
    async ({ conversationId }) => {
      try {
        const data = await callDaemonApi(`/api/antigravity/tasks?conversationId=${encodeURIComponent(conversationId)}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error fetching Antigravity conversation tasks: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_sync_chat_history',
    'Request on-demand history sync from the primary phone for specific chat(s) to recover recent messages into SQLite.',
    {
      chatJids: z.union([z.string(), z.array(z.string())]).describe('Single JID or array of JIDs to sync (e.g. "1234567890123@lid" or ["1234567890123@lid", "120363000000000000@g.us"])'),
      count: z.number().optional().default(50).describe('Number of messages to request per chat (default: 50)'),
      account: z.string().optional().default('default').describe('Account ID to sync (default: "default")'),
    },
    async ({ chatJids, count, account }) => {
      try {
        const data = await callDaemonApi('/api/sync-history', 'POST', {
          chatJids,
          count: count || 50,
          account: account || 'default',
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Error requesting history sync: ${err.message}` }],
        };
      }
    }
  );

  return server;
}

export async function runStdioServer() {
  const server = createStdioMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[Baileys MCP] Stdio server running');
}

runStdioServer().catch((err) => {
  console.error('[Baileys MCP] Fatal error in stdio server:', err);
  process.exit(1);
});
