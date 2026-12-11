import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { whatsappClient } from '../../baileys/client.js';
import { store } from '../../baileys/store.js';

export function registerMediaTools(server: McpServer) {
  server.tool(
    'whatsapp_download_media',
    'Download an image, PDF invoice, audio, video, or document from a WhatsApp message to local disk for inspection.',
    {
      messageId: z.string().describe('The ID of the message containing media'),
    },
    async ({ messageId }) => {
      try {
        const res = await whatsappClient.downloadMedia(messageId);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  success: true,
                  messageId,
                  filePath: res.filePath,
                  mimeType: res.mimeType,
                  sizeBytes: res.size,
                  note: 'File has been saved locally on disk and is ready for inspection or processing.',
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
          content: [{ type: 'text', text: `Failed to download media: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_transcribe_audio',
    'Transcribe a WhatsApp voice note / audio message into text using Gemini AI.',
    {
      messageId: z.string().describe('The ID of the audio message to transcribe'),
    },
    async ({ messageId }) => {
      try {
        const transcript = await whatsappClient.transcribeAudio(messageId);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  success: true,
                  messageId,
                  transcript,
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
          content: [{ type: 'text', text: `Failed to transcribe audio: ${err.message}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_get_shared_links',
    'Extract all links/URLs shared in a chat or across all conversations.',
    {
      chatId: z.string().optional().describe('Optional: filter links to a specific chat JID or phone number'),
      limit: z.number().min(1).max(100).optional().default(50).describe('Max links to return (default 50)'),
    },
    async ({ chatId, limit }) => {
      let cleanChatId = chatId ? whatsappClient.formatJid(chatId) : undefined;
      const links = store.getSharedLinks(cleanChatId, limit);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: links.length, links }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_get_shared_media',
    'List all photos, videos, audios, and documents shared in a chat.',
    {
      chatId: z.string().optional().describe('Optional: filter media to a specific chat JID or phone number'),
      limit: z.number().min(1).max(100).optional().default(50).describe('Max media items to return (default 50)'),
    },
    async ({ chatId, limit }) => {
      let cleanChatId = chatId ? whatsappClient.formatJid(chatId) : undefined;
      const media = store.getSharedMedia(cleanChatId, limit);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: media.length, media }, null, 2),
          },
        ],
      };
    }
  );
}
