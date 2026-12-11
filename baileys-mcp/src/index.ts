import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CONFIG } from './config/env.js';
import { sessionManager } from './baileys/sessionManager.js';
import { createWebServer } from './server/web.js';
import { createMcpServer } from './mcp/server.js';

async function main() {
  const isStdioMode = process.argv.includes('--stdio');

  console.log('---------------------------------------------------------');
  console.log('  ⚡ Baileys Multi-Account WhatsApp MCP Server');
  console.log('---------------------------------------------------------');
  console.log(`- Auth Directory: ${CONFIG.AUTH_DIR}`);
  console.log(`- HTTP / Web UI Port: ${CONFIG.PORT}`);
  console.log(`- Mode: ${isStdioMode ? 'STDIO + Daemon' : 'HTTP/SSE Daemon'}`);
  console.log('---------------------------------------------------------');

  // Verify and auto-apply Baileys patches on startup (in case user installed with --ignore-scripts)
  try {
    const patchPath = (await import('path')).resolve(process.cwd(), 'scripts/patch-baileys.js');
    const fs = await import('fs');
    if (fs.existsSync(patchPath)) {
      const { applyBaileysPatches } = await import(patchPath);
      if (typeof applyBaileysPatches === 'function') {
        const didPatch = applyBaileysPatches();
        if (didPatch) {
          console.log('[Startup] Verified and applied Baileys patches successfully.');
        }
      }
    }
  } catch (err: any) {
    console.warn(`[Startup] Could not verify Baileys patches: ${err.message}`);
  }

  // Start All WhatsApp Account Sessions in Parallel
  await sessionManager.startAll();

  // Start Background Scheduler
  const { messageScheduler } = await import('./baileys/scheduler.js');
  messageScheduler.start();

  // Start smart Live Progress auto-tracking for user-active linked chats
  const { LiveProgressService } = await import('./services/liveProgress.service.js');
  LiveProgressService.startAutoTrackingLinkedChats(3000);

  // Start HTTP Web Server & MCP SSE Transport
  const app = createWebServer();
  const server = app.listen(CONFIG.PORT, CONFIG.HOST, () => {
    console.log(`[HTTP] Web Dashboard & MCP SSE listening at http://${CONFIG.HOST}:${CONFIG.PORT}`);
    console.log(`[MCP]  SSE Endpoint: http://localhost:${CONFIG.PORT}/sse`);
    console.log(`[UI]   Open in browser: http://localhost:${CONFIG.PORT}`);
  });

  // If running in stdio mode (e.g. spawned directly by Claude or Cursor via stdio)
  if (isStdioMode) {
    console.log('[MCP] Initializing STDIO transport...');
    const stdioTransport = new StdioServerTransport();
    const mcpServer = createMcpServer();
    await mcpServer.connect(stdioTransport);
  }

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\nReceived ${signal}. Shutting down gracefully...`);
    server.close();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason: any) => {
    const msg = reason?.message || String(reason);
    if (msg.includes('Timed Out') || reason?.output?.statusCode === 408 || reason?.code === 'EPIPE') {
      console.warn(`[Process] Caught transient Baileys socket timeout/EPIPE in unhandledRejection: ${msg}`);
      return;
    }
    console.error('[Process] Unhandled Rejection:', reason);
  });

  process.on('uncaughtException', (err: any) => {
    const msg = err?.message || String(err);
    if (msg.includes('Timed Out') || err?.output?.statusCode === 408 || err?.code === 'EPIPE') {
      console.warn(`[Process] Caught transient Baileys socket error in uncaughtException: ${msg}`);
      return;
    }
    console.error('[Process] Uncaught Exception:', err);
  });
}

main().catch((err) => {
  console.error('Fatal error in Baileys MCP Server:', err);
  process.exit(1);
});
