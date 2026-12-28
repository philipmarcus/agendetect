import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  agentSignupTool,
  checkApprovalTool,
  deployAppTool,
  getAppLogsTool,
  getHostingOverview,
  recordMcpAudit,
  rollbackAppTool,
  setEnvironmentTool,
} from '@/lib/hosting-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, Accept',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'agent_signup',
    description:
      'Register an autonomous coding agent workspace on AgenDetect Cloud and generate a Human-in-the-Loop (HITL) approval URL for the human owner to unlock deploy permissions.',
    inputSchema: {
      type: 'object',
      properties: {
        agent_name: {
          type: 'string',
          description: 'Display name of the coding agent (e.g. "Claude Code", "Cursor Agent", "Antigravity").',
        },
        owner_email: {
          type: 'string',
          description: 'Human owner email address who will approve the workspace.',
        },
        workspace_name: {
          type: 'string',
          description: 'Optional workspace identifier (e.g. "acme-prod").',
        },
        project_slug: {
          type: 'string',
          description: 'Optional initial project slug to bind to this workspace.',
        },
      },
      required: ['agent_name', 'owner_email'],
      additionalProperties: false,
    },
  },
  {
    name: 'check_hitl_approval',
    description:
      'Poll the status of a Human-in-the-Loop (HITL) signup, deployment, or secret update request. Once status is "approved", returns the unlocked api_token.',
    inputSchema: {
      type: 'object',
      properties: {
        approval_id: {
          type: 'string',
          description: 'The HITL approval ID (e.g. "apr_9d4e2f1a").',
        },
        session_token: {
          type: 'string',
          description: 'The session_token returned by agent_signup or deploy_app.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'deploy_app',
    description:
      'Deploy a web application to AgenDetect Cloud instant edge hosting (/apps/<project_slug>). Unapproved sessions stage the app behind a HITL approval gate; approved session_tokens deploy live in < 500ms.',
    inputSchema: {
      type: 'object',
      properties: {
        project_slug: {
          type: 'string',
          description: 'URL-safe application slug (e.g. "invoice-copilot" -> https://agendetect.com/apps/invoice-copilot).',
        },
        app_name: {
          type: 'string',
          description: 'Human-friendly application title.',
        },
        framework: {
          type: 'string',
          enum: ['Next.js', 'React / Vite', 'FastAPI', 'HTML / Tailwind', 'Node.js'],
          description: 'Application runtime / framework label.',
        },
        summary: {
          type: 'string',
          description: 'Release changelog summary describing what the agent built or changed.',
        },
        html: {
          type: 'string',
          description: 'Optional standalone HTML bundle to serve directly at /apps/<project_slug>. If omitted, a tailored interactive app shell is synthesized.',
        },
        agent_name: {
          type: 'string',
          description: 'Coding agent name (e.g. "Claude Code").',
        },
        owner_email: {
          type: 'string',
          description: 'Human owner email for HITL approval notifications.',
        },
        session_token: {
          type: 'string',
          description: 'Approved MCP session token (ag_mcp_...) or pass via Authorization: Bearer header.',
        },
        require_hitl: {
          type: 'boolean',
          description: 'Force Human-in-the-Loop approval gate before going live (defaults to true for unapproved tokens, false for fast iteration with an approved session_token).',
        },
      },
      required: ['project_slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_environment',
    description:
      'Configure or rotate encrypted environment variables for a hosted app, gated by Human-in-the-Loop secret approval.',
    inputSchema: {
      type: 'object',
      properties: {
        project_slug: {
          type: 'string',
          description: 'Target hosted application slug.',
        },
        env_vars: {
          type: 'object',
          description: 'Key-value map of environment variable names and values.',
          additionalProperties: { type: 'string' },
        },
        agent_name: {
          type: 'string',
          description: 'Name of the requesting coding agent.',
        },
        session_token: {
          type: 'string',
          description: 'Optional approved MCP session token.',
        },
        require_hitl: {
          type: 'boolean',
          description: 'Whether human approval is required before mounting secrets (default: true).',
        },
      },
      required: ['project_slug', 'env_vars'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_apps',
    description:
      'List all hosted applications, active versions, live URLs, and HITL deployment statuses in the AgenDetect Cloud workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['live', 'awaiting_hitl', 'rejected'],
          description: 'Optional status filter.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_deploy_logs',
    description:
      'Fetch build, edge hydration, secret vault, and HITL audit logs for a hosted application.',
    inputSchema: {
      type: 'object',
      properties: {
        project_slug: {
          type: 'string',
          description: 'Target application slug.',
        },
      },
      required: ['project_slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'rollback_app',
    description:
      'Instantly roll back a hosted application to its previous version (or a specified target_version) with zero downtime.',
    inputSchema: {
      type: 'object',
      properties: {
        project_slug: {
          type: 'string',
          description: 'Target application slug to roll back.',
        },
        target_version: {
          type: 'string',
          description: 'Optional version tag (e.g. "v1"). Defaults to the immediately preceding version.',
        },
        agent_name: {
          type: 'string',
          description: 'Name of the agent executing the rollback.',
        },
      },
      required: ['project_slug'],
      additionalProperties: false,
    },
  },
];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function extractBearerToken(req: NextRequest): string | undefined {
  const auth = req.headers.get('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    return token || undefined;
  }
  return undefined;
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

export async function GET() {
  const discovery = {
    name: 'agendetect-cloud-mcp',
    version: '2.0.0',
    protocolVersion: '2024-11-05',
    transport: 'streamable-http',
    endpoint: 'https://agendetect.com/api/mcp',
    alt_endpoint: 'https://mcp.agendetect.com/mcp',
    stdio_bridge_url: 'https://agendetect.com/mcp/agendetect-mcp.mjs',
    description:
      'Hosting for agentic-coded apps, deployed in seconds — with built-in Human-in-the-Loop (HITL) approval gates.',
    capabilities: {
      tools: { listChanged: false },
    },
    tools: MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      required: t.inputSchema.required || [],
    })),
    setup: {
      claude_code: 'claude mcp add --transport http agendetect https://agendetect.com/api/mcp',
      cursor_mcp_json: {
        mcpServers: {
          agendetect: {
            url: 'https://agendetect.com/api/mcp',
          },
        },
      },
      stdio_fallback: {
        command: 'npx',
        args: ['-y', 'agendetect-mcp'],
        alt_curl:
          'curl -fsSL https://agendetect.com/mcp/agendetect-mcp.mjs -o ~/.agendetect-mcp.mjs && node ~/.agendetect-mcp.mjs',
      },
    },
  };

  return NextResponse.json(discovery, {
    status: 200,
    headers: CORS_HEADERS,
  });
}

async function handleSingleRpc(
  rpc: JsonRpcRequest,
  bearerToken: string | undefined,
  sessionHeader: { sessionId: string }
): Promise<JsonRpcResponse | null> {
  const isNotification = !('id' in rpc) || rpc.id === undefined;
  const id = rpc.id ?? null;
  const method = typeof rpc.method === 'string' ? rpc.method : '';
  const params =
    rpc.params && typeof rpc.params === 'object' && !Array.isArray(rpc.params)
      ? rpc.params
      : {};

  if (isNotification) {
    // Per MCP Streamable HTTP & JSON-RPC 2.0: notifications (e.g. notifications/initialized) yield no response object.
    return null;
  }

  if (!method) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request: missing method' },
    };
  }

  if (method === 'initialize') {
    if (!sessionHeader.sessionId) {
      sessionHeader.sessionId = `mcp_sess_${crypto.randomBytes(8).toString('hex')}`;
    }
    const clientProtocol =
      typeof params.protocolVersion === 'string' && params.protocolVersion.trim()
        ? params.protocolVersion.trim()
        : '2024-11-05';

    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: clientProtocol,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'agendetect-cloud',
          version: '2.0.0',
        },
        instructions:
          'Agent-native cloud hosting with Human-in-the-Loop (HITL) approval. Call agent_signup or deploy_app, share the approval_url with the human, then deploy and manage apps.',
      },
    };
  }

  if (method === 'ping') {
    return {
      jsonrpc: '2.0',
      id,
      result: {},
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: MCP_TOOLS,
      },
    };
  }

  if (method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { resources: [] },
    };
  }

  if (method === 'prompts/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { prompts: [] },
    };
  }

  if (method === 'tools/call') {
    const startMs = Date.now();
    const toolName = typeof params.name === 'string' ? params.name.trim() : '';
    const rawArgs =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    const sessionToken =
      (typeof rawArgs.session_token === 'string' && rawArgs.session_token.trim()) || bearerToken;
    const agentName =
      (typeof rawArgs.agent_name === 'string' && rawArgs.agent_name.trim()) || 'MCP Agent';

    if (!toolName) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Missing tool "name" in tools/call params' },
      };
    }

    try {
      let payload: unknown;
      let outcome: 'ok' | 'hitl_required' | 'error' = 'ok';
      let projectSlug: string | undefined =
        typeof rawArgs.project_slug === 'string' ? rawArgs.project_slug : undefined;
      let summary = `Executed ${toolName}`;

      switch (toolName) {
        case 'agent_signup': {
          const ownerEmail =
            typeof rawArgs.owner_email === 'string' ? rawArgs.owner_email : 'founder@acme.dev';
          const res = await agentSignupTool({
            agent_name: agentName,
            owner_email: ownerEmail,
            workspace_name:
              typeof rawArgs.workspace_name === 'string' ? rawArgs.workspace_name : undefined,
            project_slug: projectSlug,
          });
          outcome = 'hitl_required';
          projectSlug = res.request.project_slug;
          summary = `Signup requested by ${res.request.agent_name} for ${res.request.owner_email} (${res.request.id})`;
          payload = {
            status: 'pending_hitl',
            approval_id: res.request.id,
            approval_url: res.request.approval_url,
            session_token: res.session_token,
            message: `Share ${res.request.approval_url} with ${res.request.owner_email} to approve workspace access.`,
            request: res.request,
          };
          break;
        }

        case 'check_hitl_approval': {
          const res = await checkApprovalTool({
            approval_id:
              typeof rawArgs.approval_id === 'string' ? rawArgs.approval_id : undefined,
            session_token: sessionToken,
          });
          outcome =
            res.status === 'approved'
              ? 'ok'
              : res.status === 'pending'
                ? 'hitl_required'
                : 'error';
          projectSlug = res.request?.project_slug;
          summary = `Checked HITL status (${res.request?.id || 'token'}): ${res.status}`;
          payload = res;
          break;
        }

        case 'deploy_app': {
          const slugInput =
            typeof rawArgs.project_slug === 'string' && rawArgs.project_slug.trim()
              ? rawArgs.project_slug.trim()
              : '';
          if (!slugInput) {
            throw new Error('deploy_app requires a non-empty "project_slug"');
          }
          const res = await deployAppTool({
            project_slug: slugInput,
            app_name: typeof rawArgs.app_name === 'string' ? rawArgs.app_name : undefined,
            framework: typeof rawArgs.framework === 'string' ? rawArgs.framework : undefined,
            summary: typeof rawArgs.summary === 'string' ? rawArgs.summary : undefined,
            html: typeof rawArgs.html === 'string' ? rawArgs.html : undefined,
            agent_name: typeof rawArgs.agent_name === 'string' ? rawArgs.agent_name : undefined,
            owner_email:
              typeof rawArgs.owner_email === 'string' ? rawArgs.owner_email : undefined,
            session_token: sessionToken,
            require_hitl:
              typeof rawArgs.require_hitl === 'boolean' ? rawArgs.require_hitl : undefined,
          });
          outcome = res.status === 'live' ? 'ok' : 'hitl_required';
          projectSlug = res.app.slug;
          summary =
            res.status === 'live'
              ? `Deployed ${res.app.slug} (${res.app.active_version}) live to ${res.app.live_url}`
              : `Staged ${res.app.slug} (${res.app.active_version}) — awaiting HITL (${res.approval?.id})`;
          payload = {
            status: res.status,
            live_url: res.app.live_url,
            active_version: res.app.active_version,
            deploy_time_ms: res.app.deploy_time_ms,
            ...(res.approval
              ? {
                  approval_id: res.approval.id,
                  approval_url: res.approval.approval_url,
                  session_token: res.approval.session_token,
                  next_step: `Share ${res.approval.approval_url} with the human owner to publish ${res.app.live_url} live.`,
                }
              : {}),
            app: {
              ...res.app,
              versions: res.app.versions.map(({ html: _html, ...v }) => v),
            },
          };
          break;
        }

        case 'set_environment': {
          const slugInput =
            typeof rawArgs.project_slug === 'string' ? rawArgs.project_slug.trim() : '';
          if (!slugInput) {
            throw new Error('set_environment requires "project_slug"');
          }
          const envObj: Record<string, string> = {};
          if (rawArgs.env_vars && typeof rawArgs.env_vars === 'object') {
            for (const [k, v] of Object.entries(rawArgs.env_vars as Record<string, unknown>)) {
              envObj[k] = String(v ?? '');
            }
          }
          const res = await setEnvironmentTool({
            project_slug: slugInput,
            env_vars: envObj,
            agent_name: typeof rawArgs.agent_name === 'string' ? rawArgs.agent_name : undefined,
            session_token: sessionToken,
            require_hitl:
              typeof rawArgs.require_hitl === 'boolean' ? rawArgs.require_hitl : undefined,
          });
          outcome = res.status === 'applied' ? 'ok' : 'hitl_required';
          projectSlug = slugInput;
          summary =
            res.status === 'applied'
              ? `Applied ${res.env_keys.length} env key(s) on ${slugInput}`
              : `Staged ${res.env_keys.length} env key(s) on ${slugInput} — HITL ${res.approval?.id}`;
          payload = res;
          break;
        }

        case 'list_apps': {
          const overview = await getHostingOverview();
          const statusFilter =
            typeof rawArgs.status === 'string' ? rawArgs.status.trim() : undefined;
          const filtered = statusFilter
            ? overview.apps.filter((a) => a.status === statusFilter)
            : overview.apps;
          summary = `Listed ${filtered.length} hosted app(s)`;
          payload = {
            stats: overview.stats,
            count: filtered.length,
            apps: filtered.map(({ versions, ...rest }) => ({
              ...rest,
              versions_count: versions.length,
            })),
          };
          break;
        }

        case 'get_deploy_logs': {
          const slugInput =
            typeof rawArgs.project_slug === 'string' ? rawArgs.project_slug.trim() : '';
          if (!slugInput) {
            throw new Error('get_deploy_logs requires "project_slug"');
          }
          const res = await getAppLogsTool({ project_slug: slugInput });
          projectSlug = res.slug;
          summary = `Fetched ${res.logs.length} log line(s) for ${res.slug}`;
          payload = res;
          break;
        }

        case 'rollback_app': {
          const slugInput =
            typeof rawArgs.project_slug === 'string' ? rawArgs.project_slug.trim() : '';
          if (!slugInput) {
            throw new Error('rollback_app requires "project_slug"');
          }
          const res = await rollbackAppTool({
            project_slug: slugInput,
            target_version:
              typeof rawArgs.target_version === 'string' ? rawArgs.target_version : undefined,
            agent_name: typeof rawArgs.agent_name === 'string' ? rawArgs.agent_name : undefined,
          });
          outcome = res.ok ? 'ok' : 'error';
          projectSlug = slugInput;
          summary = res.message;
          payload = {
            ok: res.ok,
            message: res.message,
            app: res.app
              ? {
                  ...res.app,
                  versions: res.app.versions.map(({ html: _html, ...v }) => v),
                }
              : null,
          };
          break;
        }

        default: {
          await recordMcpAudit({
            method: 'tools/call',
            tool: toolName,
            agent_name: agentName,
            project_slug: projectSlug,
            outcome: 'error',
            latency_ms: Math.max(1, Date.now() - startMs),
            summary: `Unknown MCP tool requested: ${toolName}`,
          });
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: `Unknown tool: "${toolName}". Call tools/list to inspect supported tools.`,
            },
          };
        }
      }

      const latencyMs = Math.max(4, Date.now() - startMs);
      await recordMcpAudit({
        method: 'tools/call',
        tool: toolName,
        agent_name: agentName,
        project_slug: projectSlug,
        outcome,
        latency_ms: latencyMs,
        summary,
      });

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2),
            },
          ],
          structuredContent: payload,
          isError: false,
        },
      };
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : 'Tool execution failed';
      await recordMcpAudit({
        method: 'tools/call',
        tool: toolName,
        agent_name: agentName,
        project_slug:
          typeof rawArgs.project_slug === 'string' ? rawArgs.project_slug : undefined,
        outcome: 'error',
        latency_ms: Math.max(2, Date.now() - startMs),
        summary: `Error in ${toolName}: ${errMessage}`,
      });

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: errMessage }, null, 2),
            },
          ],
          structuredContent: { error: errMessage },
          isError: true,
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}

export async function POST(request: NextRequest) {
  const bearerToken = extractBearerToken(request);
  const incomingSession = request.headers.get('mcp-session-id') || '';
  const sessionHolder = { sessionId: incomingSession };

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON payload' },
      },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const buildHeaders = (): Record<string, string> => ({
    ...CORS_HEADERS,
    ...(sessionHolder.sessionId ? { 'Mcp-Session-Id': sessionHolder.sessionId } : {}),
  });

  if (Array.isArray(body)) {
    if (body.length === 0) {
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request: empty JSON-RPC batch' },
        },
        { status: 400, headers: buildHeaders() }
      );
    }

    const responses: JsonRpcResponse[] = [];
    for (const item of body) {
      if (!item || typeof item !== 'object') {
        responses.push({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request item in batch' },
        });
        continue;
      }
      const res = await handleSingleRpc(item as JsonRpcRequest, bearerToken, sessionHolder);
      if (res) {
        responses.push(res);
      }
    }

    if (responses.length === 0) {
      return new NextResponse(null, { status: 202, headers: buildHeaders() });
    }

    return NextResponse.json(responses, { status: 200, headers: buildHeaders() });
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request payload' },
      },
      { status: 400, headers: buildHeaders() }
    );
  }

  const response = await handleSingleRpc(body as JsonRpcRequest, bearerToken, sessionHolder);
  if (!response) {
    return new NextResponse(null, { status: 202, headers: buildHeaders() });
  }

  return NextResponse.json(response, { status: 200, headers: buildHeaders() });
}
