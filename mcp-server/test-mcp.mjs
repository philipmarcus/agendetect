#!/usr/bin/env node
/**
 * Self-contained protocol framing & Streamable HTTP bridge test for agendetect-mcp.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_STDIO_BIN = path.join(__dirname, 'index.mjs');
const PUBLIC_STDIO_BIN = path.resolve(__dirname, '../dashboard/public/mcp/agendetect-mcp.mjs');

const EXPECTED_TOOLS = [
  'agent_signup',
  'check_hitl_approval',
  'deploy_app',
  'set_environment',
  'list_apps',
  'get_deploy_logs',
  'rollback_app',
];

function startMockUpstream() {
  const observedRequests = [];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const rpc = JSON.parse(raw);
      observedRequests.push({
        headers: req.headers,
        body: rpc,
      });

      if (!('id' in rpc) || rpc.id === undefined) {
        res.writeHead(202, { 'Mcp-Session-Id': 'mcp_sess_test_001' });
        res.end();
        return;
      }

      if (rpc.method === 'initialize') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': 'mcp_sess_test_001',
        });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: 'agendetect-cloud', version: '2.0.0' },
            },
          })
        );
        return;
      }

      if (rpc.method === 'ping') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
        return;
      }

      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: EXPECTED_TOOLS.map((name) => ({
                name,
                inputSchema: { type: 'object', properties: {} },
              })),
            },
          })
        );
        return;
      }

      if (rpc.method === 'tools/call') {
        const payload = {
          status: 'pending_hitl',
          live_url: `https://agendetect.com/apps/${rpc.params.arguments.project_slug}`,
          approval_id: 'apr_test1234',
          approval_url: 'https://agendetect.com/approve/apr_test1234',
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
              structuredContent: payload,
              isError: false,
            },
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          error: { code: -32601, message: 'Method not found' },
        })
      );
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        observedRequests,
      });
    });
  });
}

async function runBridgeSession(scriptPath, endpointUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        AGENDETECT_MCP_URL: endpointUrl,
        AGENDETECT_MCP_TOKEN: 'ag_mcp_unit_token',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrBuf = '';

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });
    child.on('error', reject);

    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'claude-code', version: '1.0.0' },
        },
      },
      {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'ping',
      },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'deploy_app',
          arguments: {
            project_slug: 'hello-agent-saas',
            agent_name: 'Claude Code',
          },
        },
      },
    ];

    for (const m of messages) {
      child.stdin.write(`${JSON.stringify(m)}\n`);
    }
    child.stdin.end();

    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Bridge exited with code ${code}: ${stderrBuf}`));
        return;
      }
      const lines = stdoutBuf
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      resolve(lines);
    });
  });
}

const { server, port, observedRequests } = await startMockUpstream();
const endpoint = `http://127.0.0.1:${port}/api/mcp`;

try {
  for (const bin of [MCP_STDIO_BIN, PUBLIC_STDIO_BIN]) {
    observedRequests.length = 0;
    const responses = await runBridgeSession(bin, endpoint);

    // 5 inputs sent (4 requests + 1 notification) => exactly 4 stdout JSON-RPC responses
    assert.equal(responses.length, 4, `Expected 4 JSON-RPC responses from ${bin}`);
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, 'agendetect-cloud');

    assert.equal(responses[1].id, 2);
    assert.deepEqual(responses[1].result, {});

    assert.equal(responses[2].id, 3);
    assert.equal(responses[2].result.tools.length, 7);

    assert.equal(responses[3].id, 4);
    assert.equal(responses[3].result.structuredContent.status, 'pending_hitl');
    assert.equal(
      responses[3].result.structuredContent.live_url,
      'https://agendetect.com/apps/hello-agent-saas'
    );

    // Verify auth header & Mcp-Session-Id propagation after initialize
    assert.equal(observedRequests.length, 5);
    assert.equal(observedRequests[0].headers.authorization, 'Bearer ag_mcp_unit_token');
    assert.equal(observedRequests[1].headers['mcp-session-id'], 'mcp_sess_test_001');
    assert.equal(observedRequests[4].headers['mcp-session-id'], 'mcp_sess_test_001');
  }

  console.log('✓ MCP stdio JSON-RPC 2.0 framing, 202 notification handling, Bearer auth & Mcp-Session-Id verified for both index.mjs and public/mcp/agendetect-mcp.mjs');
} finally {
  server.close();
}
