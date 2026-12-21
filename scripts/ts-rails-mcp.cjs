#!/usr/bin/env node
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// Generated MCP stdio entry; maintained source is tool/src/mcp-entry.cts.
const node_path_1 = __importDefault(require("node:path"));
const { startMcpServer } = require(node_path_1.default.join(__dirname, '../dist/tool/src/mcp/server.js'));
startMcpServer();
