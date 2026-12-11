import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { store } from '../../baileys/store.js';

export function registerContactTools(server: McpServer) {
  server.tool(
    'whatsapp_search_contacts',
    'Search WhatsApp contacts by name, nickname, notify name, or phone number to find their JID.',
    {
      query: z.string().describe('Name, nickname, or number to search for (e.g. "Gabriel", "Martina", "54911...")'),
      limit: z.number().min(1).max(50).optional().default(20).describe('Max results to return (default 20)'),
    },
    async ({ query, limit }) => {
      const contacts = store.searchContacts(query, limit);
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

  server.tool(
    'whatsapp_get_unread_summary',
    'Get summary of all unread WhatsApp chats and messages for a daily brief or inbox review.',
    {},
    async () => {
      const unread = store.getUnreadSummary();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ totalUnreadChats: unread.length, unreadChats: unread }, null, 2),
          },
        ],
      };
    }
  );
}
