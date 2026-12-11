import { createStdioMcpServer } from './stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export function createMcpServer(): McpServer {
  return createStdioMcpServer();
}
