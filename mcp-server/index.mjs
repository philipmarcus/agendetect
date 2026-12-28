#!/usr/bin/env node
/**
 * AgenDetect Cloud — Zero-Dependency Stdio MCP Bridge (Node.js 18+)
 *
 * Bridges newline-delimited JSON-RPC 2.0 over stdin/stdout to the AgenDetect
 * Streamable HTTP MCP server (`https://agendetect.com/api/mcp`).
 *
 * Environment variables:
 *   AGENDETECT_MCP_URL    Override upstream MCP endpoint (default: https://agendetect.com/api/mcp)
 *   AGENDETECT_MCP_TOKEN  Optional approved session token (ag_mcp_...) sent as Bearer auth
 *   AGENDETECT_DEBUG      Set to "1" to write diagnostic logs to stderr
 */

import readline from 'node:readline';

const MCP_URL = (process.env.AGENDETECT_MCP_URL || 'https://agendetect.com/api/mcp').trim();
const MCP_TOKEN = (
  process.env.AGENDETECT_MCP_TOKEN ||
  process.env.AGENDETECT_TOKEN ||
  ''
).trim();
const DEBUG = process.env.AGENDETECT_DEBUG === '1';

let sessionId = '';

function debugLog(msg) {
  if (DEBUG) {
    process.stderr.write(`[agendetect-mcp] ${msg}\n`);
  }
}

function writeStdoutJson(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function isNotificationMessage(msg) {
  if (Array.isArray(msg)) {
    return msg.every((item) => item && typeof item === 'object' && !('id' in item));
  }
  return Boolean(msg && typeof msg === 'object' && !('id' in msg));
}

async function forwardRpcLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    writeStdoutJson({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32700,
        message: `Parse error on stdin: ${err instanceof Error ? err.message : String(err)}`,
      },
    });
    return;
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'agendetect-mcp-stdio/2.0.0',
  };
  if (MCP_TOKEN) {
    headers.Authorization = `Bearer ${MCP_TOKEN}`;
  }
  if (sessionId) {
    headers['Mcp-Session-Id'] = sessionId;
  }

  const isNotification = isNotificationMessage(parsed);

  try {
    debugLog(`-> POST ${MCP_URL} (${parsed?.method || 'batch'})`);
    const response = await fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(parsed),
    });

    const returnedSession = response.headers.get('mcp-session-id');
    if (returnedSession) {
      sessionId = returnedSession;
    }

    if (response.status === 202 || response.status === 204) {
      debugLog(`<- HTTP ${response.status} (notification acknowledged)`);
      return;
    }

    const rawText = await response.text();
    if (!rawText.trim()) {
      return;
    }

    try {
      const rpcResp = JSON.parse(rawText);
      writeStdoutJson(rpcResp);
    } catch {
      if (!isNotification) {
        writeStdoutJson({
          jsonrpc: '2.0',
          id: !Array.isArray(parsed) && 'id' in parsed ? parsed.id : null,
          error: {
            code: -32603,
            message: `Upstream returned non-JSON HTTP ${response.status}: ${rawText.slice(0, 200)}`,
          },
        });
      }
    }
  } catch (err) {
    debugLog(`!! fetch error: ${err instanceof Error ? err.message : String(err)}`);
    if (!isNotification) {
      writeStdoutJson({
        jsonrpc: '2.0',
        id: !Array.isArray(parsed) && 'id' in parsed ? parsed.id : null,
        error: {
          code: -32603,
          message: `Failed to reach AgenDetect MCP server (${MCP_URL}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        },
      });
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
  terminal: false,
});

let queue = Promise.resolve();

rl.on('line', (line) => {
  queue = queue.then(() => forwardRpcLine(line));
});

rl.on('close', () => {
  queue.finally(() => {
    process.exit(0);
  });
});
