#!/usr/bin/env node
// Generated MCP stdio entry; maintained source is tool/src/mcp-entry.cts.
import path from 'node:path';
const { startMcpServer } = require(path.join(__dirname, '../dist/tool/src/mcp/server.js')) as typeof import('./mcp/server.js');
startMcpServer();
