import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { whatsappClient } from '../../baileys/client.js';

export function registerMessageTools(server: McpServer) {
  server.tool(
    'whatsapp_send_text',
    'Send a WhatsApp text message to a phone number or group JID.',
    {
      to: z
        .string()
        .describe(
          'Target phone number (e.g. +5491123456789 or 5491123456789) or JID (e.g. 5491123456789@s.whatsapp.net or group ID @g.us)'
        ),
      message: z.string().describe('The text message content to send'),
    },
    async ({ to, message }) => {
      try {
        const res = await whatsappClient.sendText(to, message);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  success: true,
                  recipient: to,
                  messageId: res.messageId,
                  timestamp: res.timestamp,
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
              text: `Failed to send text message: ${err?.message || err}`,
            },
          ],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_reaction',
    'Send an emoji reaction (👍, ❤️, 😂, 😮, 😢, 🙏, or empty string to remove) to a specific WhatsApp message.',
    {
      to: z.string().describe('Target phone number or chat JID'),
      messageId: z.string().describe('The ID of the message to react to'),
      emoji: z.string().describe('The emoji to react with (e.g. 👍, ❤️, 😂) or empty string to remove reaction'),
    },
    async ({ to, messageId, emoji }) => {
      try {
        const res = await whatsappClient.sendReaction(to, messageId, emoji);
        return {
          content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to send reaction: ${err?.message || err}` }],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_media',
    'Send an image, video, audio file (voice note), or document to a phone number or group JID.',
    {
      to: z.string().describe('Target phone number or JID'),
      type: z
        .enum(['image', 'video', 'audio', 'document'])
        .describe('Type of media to send'),
      url: z
        .string()
        .optional()
        .describe('Public HTTP/HTTPS URL or absolute local file path on disk'),
      base64: z
        .string()
        .optional()
        .describe('Base64-encoded file content (with or without data URI prefix)'),
      caption: z
        .string()
        .optional()
        .describe('Optional caption for image, video, or document'),
      fileName: z
        .string()
        .optional()
        .describe('File name with extension (used for documents)'),
      mimetype: z
        .string()
        .optional()
        .describe('MIME type (e.g., image/jpeg, application/pdf, audio/mp4)'),
      ptt: z
        .boolean()
        .optional()
        .describe('If true and type is audio, sends as a WhatsApp push-to-talk voice note'),
    },
    async ({ to, type, url, base64, caption, fileName, mimetype, ptt }) => {
      if (!url && !base64) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Either "url" or "base64" parameter must be provided.',
            },
          ],
        };
      }

      try {
        const res = await whatsappClient.sendMedia({
          to,
          type,
          url,
          base64,
          caption,
          fileName,
          mimetype,
          ptt,
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  success: true,
                  recipient: to,
                  mediaType: type,
                  messageId: res.messageId,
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
              text: `Failed to send media: ${err?.message || err}`,
            },
          ],
        };
      }
    }
  );

  server.tool(
    'whatsapp_send_presence',
    'Update your WhatsApp presence status towards a contact or group (e.g. typing, recording audio).',
    {
      to: z.string().describe('Target phone number or JID'),
      presence: z
        .enum(['composing', 'recording', 'paused', 'available', 'unavailable'])
        .describe('Presence type: composing (typing...), recording (recording audio...), paused, available, unavailable'),
    },
    async ({ to, presence }) => {
      try {
        await whatsappClient.sendPresence(to, presence);
        return {
          content: [
            {
              type: 'text',
              text: `Presence "${presence}" sent to ${to}.`,
            },
          ],
        };
      } catch (err: any) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Failed to update presence: ${err?.message || err}`,
            },
          ],
        };
      }
    }
  );
}
