import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { whatsappClient } from '../../baileys/client.js';
import { store } from '../../baileys/store.js';

export function registerChatTools(server: McpServer) {
  server.tool(
    'whatsapp_get_chats',
    'Get WhatsApp chats from SQLite database with summary, unread count, and last message info.',
    {
      limit: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .default(30)
        .describe('Maximum number of chats to return (default 30)'),
      offset: z
        .number()
        .min(0)
        .optional()
        .default(0)
        .describe('Offset for pagination (default 0)'),
    },
    async ({ limit, offset }) => {
      const chats = store.getChats(limit, offset);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                count: chats.length,
                offset,
                chats,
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
    'whatsapp_get_messages',
    'Get message history for a specific chat / phone number from SQLite database.',
    {
      chatId: z
        .string()
        .describe('Target phone number or chat JID (e.g. 5491123456789 or 5491123456789@s.whatsapp.net)'),
      limit: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .default(50)
        .describe('Maximum number of messages to return (default 50)'),
      offset: z
        .number()
        .min(0)
        .optional()
        .default(0)
        .describe('Offset for pagination (default 0)'),
    },
    async ({ chatId, limit, offset }) => {
      const jid = whatsappClient.formatJid(chatId);
      const messages = store.getMessages(jid, limit, offset);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                chatId: jid,
                count: messages.length,
                offset,
                messages,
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
    'whatsapp_search_messages',
    'Search through WhatsApp message history using SQLite Full-Text Search (FTS5).',
    {
      query: z
        .string()
        .describe('Search terms or keywords to look for in message history'),
      chatId: z
        .string()
        .optional()
        .describe('Optional: filter search to a specific phone number or chat JID'),
      fromMe: z
        .boolean()
        .optional()
        .describe('Optional: filter only messages sent by you (true) or received (false)'),
      limit: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .default(30)
        .describe('Maximum number of search results (default 30)'),
      offset: z
        .number()
        .min(0)
        .optional()
        .default(0)
        .describe('Offset for pagination (default 0)'),
    },
    async ({ query, chatId, fromMe, limit, offset }) => {
      const formattedChatId = chatId ? whatsappClient.formatJid(chatId) : undefined;
      const results = store.searchMessages({
        query,
        chatId: formattedChatId,
        fromMe,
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
                offset,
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
    'Get SQLite database statistics: total messages stored, total chats, date ranges and database file size.',
    {},
    async () => {
      const stats = store.getStats();
      const sizeMb = (stats.dbSizeBytes / (1024 * 1024)).toFixed(2);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ...stats,
                dbSizeFormatted: `${sizeMb} MB`,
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
    'whatsapp_check_number',
    'Check if a given phone number is registered on WhatsApp and return its valid JID.',
    {
      phoneNumber: z
        .string()
        .describe('Phone number with country code (e.g. +5491123456789 or 5491123456789)'),
    },
    async ({ phoneNumber }) => {
      try {
        const res = await whatsappClient.checkNumber(phoneNumber);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  phoneNumber,
                  isRegistered: res.exists,
                  jid: res.jid || null,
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
          content: [
            {
              type: 'text',
              text: `Failed to verify phone number: ${err?.message || err}`,
            },
          ],
        };
      }
    }
  );
}
