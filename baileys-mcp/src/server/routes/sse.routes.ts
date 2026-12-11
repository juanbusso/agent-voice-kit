import { Router, type Request, type Response } from 'express';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { createMcpServer } from '../../mcp/server.js';

export const sseRouter: Router = Router();

// Map to store active SSE transports per session
const mcpTransports = new Map<string, SSEServerTransport>();

// --- MCP SSE Endpoint ---
sseRouter.get('/sse', async (req: Request, res: Response) => {
  console.log('[MCP] New SSE client connecting...');
  try {
    const transport = new SSEServerTransport('/message', res);
    const mcpServer = createMcpServer();

    const sessionId = transport.sessionId;
    mcpTransports.set(sessionId, transport);

    transport.onclose = () => {
      console.log(`[MCP] SSE client disconnected: ${sessionId}`);
      mcpTransports.delete(sessionId);
    };

    await mcpServer.connect(transport);
    console.log(`[MCP] SSE connection established: ${sessionId}`);
  } catch (err) {
    console.error('[MCP] Error handling SSE connection:', err);
    if (!res.headersSent) {
      res.status(500).send('Error establishing MCP SSE connection');
    }
  }
});

// --- MCP Message Handler ---
sseRouter.post('/message', async (req: Request, res: Response) => {
  const sessionId = req.query.sessionId as string;
  if (!sessionId) {
    res.status(400).send('Missing sessionId parameter');
    return;
  }

  const transport = mcpTransports.get(sessionId);
  if (!transport) {
    res.status(404).send(`Session ${sessionId} not found or expired`);
    return;
  }

  try {
    await transport.handlePostMessage(req, res);
  } catch (err) {
    console.error('[MCP] Error handling message:', err);
    if (!res.headersSent) {
      res.status(500).send('Error processing MCP message');
    }
  }
});
