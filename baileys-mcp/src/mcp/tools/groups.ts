import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { whatsappClient } from '../../baileys/client.js';
import { store } from '../../baileys/store.js';

export function registerGroupTools(server: McpServer) {
  server.tool(
    'whatsapp_get_groups',
    'List WhatsApp groups you participate in with name, unread count, and last message timestamp.',
    {
      limit: z.number().min(1).max(100).optional().default(50).describe('Max groups to return (default 50)'),
      offset: z.number().min(0).optional().default(0).describe('Pagination offset'),
    },
    async ({ limit, offset }) => {
      const groups = store.getGroups(limit, offset);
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
    },
    async ({ groupId }) => {
      try {
        const data = await whatsappClient.getGroupMetadata(groupId);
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
    },
    async ({ title, participants }) => {
      try {
        const data = await whatsappClient.createGroup(title, participants || []);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  success: true,
                  group: data,
                  note: `Group "${title}" created successfully (ID: ${data.id}) and registered.`,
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
          content: [{ type: 'text', text: `Failed to create group: ${err.message}` }],
        };
      }
    }
  );
}
