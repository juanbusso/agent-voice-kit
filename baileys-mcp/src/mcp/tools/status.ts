import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { whatsappClient } from '../../baileys/client.js';

export function registerStatusTools(server: McpServer) {
  server.tool(
    'whatsapp_get_status',
    'Get current WhatsApp connection state, user information, and QR / pairing status.',
    {},
    async () => {
      const status = whatsappClient.getStatus();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                status: status.status,
                isConnected: status.isConnected,
                user: status.user,
                pairingCode: status.pairingCode,
                hasQrCode: !!status.qrCode,
                lastDisconnectReason: status.lastDisconnectReason,
                updatedAt: status.updatedAt,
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
    'whatsapp_get_qr',
    'Get current WhatsApp QR code in ASCII format (for terminal view) and raw text.',
    {},
    async () => {
      const status = whatsappClient.getStatus();
      if (status.isConnected) {
        return {
          content: [
            {
              type: 'text',
              text: 'WhatsApp is already connected! No QR code needed.',
            },
          ],
        };
      }
      if (!status.qrCode) {
        return {
          content: [
            {
              type: 'text',
              text: `No QR code currently available (status: ${status.status}). If disconnected, try calling whatsapp_restart_session.`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: `QR Code is ready!\nScan it using WhatsApp on your phone (Linked Devices > Link a Device).\nOr open the web dashboard: http://localhost:3333\n\nRaw QR string: ${status.qrCode}`,
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_restart_session',
    'Restart the WhatsApp connection socket without deleting the existing credentials.',
    {},
    async () => {
      await whatsappClient.restart();
      return {
        content: [
          {
            type: 'text',
            text: 'WhatsApp client connection restart initiated.',
          },
        ],
      };
    }
  );

  server.tool(
    'whatsapp_logout',
    'Log out from WhatsApp and delete existing session tokens. A new QR code will be generated.',
    {
      confirm: z.boolean().describe('Must be true to confirm logging out'),
    },
    async ({ confirm }) => {
      if (!confirm) {
        return {
          content: [
            {
              type: 'text',
              text: 'Logout canceled. Please pass confirm: true to proceed.',
            },
          ],
        };
      }
      await whatsappClient.logout();
      return {
        content: [
          {
            type: 'text',
            text: 'Successfully logged out. Stored session removed. A new QR code will be generated shortly.',
          },
        ],
      };
    }
  );
}
