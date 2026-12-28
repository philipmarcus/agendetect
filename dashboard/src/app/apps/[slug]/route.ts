import { NextRequest } from 'next/server';
import { getHostedApp, getHostingOverview } from '@/lib/hosting-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderStatusPage(opts: {
  title: string;
  badge: string;
  badgeColor: string;
  heading: string;
  message: string;
  ctaHref: string;
  ctaLabel: string;
  secondaryHref?: string;
  secondaryLabel?: string;
  autoRefresh?: boolean;
}): string {
  const refreshMeta = opts.autoRefresh ? '<meta http-equiv="refresh" content="5" />' : '';
  const secondaryBtn =
    opts.secondaryHref && opts.secondaryLabel
      ? `<a class="btn-sec" href="${escapeHtml(opts.secondaryHref)}">${escapeHtml(opts.secondaryLabel)}</a>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${refreshMeta}
  <title>${escapeHtml(opts.title)} — AgenDetect Cloud</title>
  <style>
    :root {
      --bg: #070b14;
      --card: #0f172a;
      --border: rgba(148, 163, 184, 0.2);
      --text: #f8fafc;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
      background: radial-gradient(circle at 50% 0%, rgba(56, 189, 248, 0.12), transparent 50%), var(--bg);
      color: var(--text);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      max-width: 540px;
      width: 100%;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 18px;
      padding: 30px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }
    .badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 16px;
      color: ${opts.badgeColor};
      border: 1px solid ${opts.badgeColor};
      background: rgba(255, 255, 255, 0.03);
    }
    h1 { font-size: 21px; line-height: 1.35; margin-bottom: 10px; letter-spacing: -0.02em; }
    p { font-size: 14px; line-height: 1.6; color: var(--muted); margin-bottom: 22px; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; }
    .btn {
      display: inline-block;
      text-decoration: none;
      background: #38bdf8;
      color: #04121d;
      font-weight: 700;
      font-size: 13.5px;
      padding: 10px 16px;
      border-radius: 10px;
    }
    .btn-sec {
      display: inline-block;
      text-decoration: none;
      background: transparent;
      color: var(--text);
      border: 1px solid var(--border);
      font-weight: 600;
      font-size: 13.5px;
      padding: 10px 16px;
      border-radius: 10px;
    }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">${escapeHtml(opts.badge)}</span>
    <h1>${escapeHtml(opts.heading)}</h1>
    <p>${escapeHtml(opts.message)}</p>
    <div class="actions">
      <a class="btn" href="${escapeHtml(opts.ctaHref)}">${escapeHtml(opts.ctaLabel)}</a>
      ${secondaryBtn}
    </div>
  </div>
</body>
</html>`;
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const app = await getHostedApp(slug);

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, must-revalidate',
    'X-Deployed-By': 'agendetect-mcp',
    'Content-Security-Policy': "frame-ancestors 'self'",
  };

  if (!app) {
    const html404 = renderStatusPage({
      title: '404 App Not Found',
      badge: '404 • Not Deployed',
      badgeColor: '#f87171',
      heading: `No app deployed at /apps/${slug}`,
      message:
        'Deploy an application to this slug in seconds from Claude Code, Cursor, or Antigravity using the AgenDetect MCP deploy_app tool.',
      ctaHref: '/dashboard',
      ctaLabel: 'Open Cloud Dashboard',
      secondaryHref: '/docs',
      secondaryLabel: 'MCP Setup Docs',
    });

    return new Response(html404, {
      status: 404,
      headers: baseHeaders,
    });
  }

  if (app.status === 'awaiting_hitl') {
    const overview = await getHostingOverview();
    const pendingReq = overview.approvals.find(
      (r) => r.project_slug === app.slug && r.status === 'pending'
    );

    const waitingHtml = renderStatusPage({
      title: `${app.name} — Awaiting HITL Approval`,
      badge: 'Staged • HITL Gate Active',
      badgeColor: '#fbbf24',
      heading: `Deployment staged by ${app.agent_name} — awaiting Human-in-the-Loop approval`,
      message: `${app.name} (${app.active_version} • ${app.framework}) is hydrated in ${app.region} and ready to go live immediately once approved. This page auto-refreshes every 5 seconds.`,
      ctaHref: '/dashboard',
      ctaLabel: 'Review & Approve in Dashboard',
      secondaryHref: pendingReq ? `/approve/${pendingReq.id}` : undefined,
      secondaryLabel: pendingReq ? `Direct Approval (${pendingReq.id})` : undefined,
      autoRefresh: true,
    });

    return new Response(waitingHtml, {
      status: 200,
      headers: {
        ...baseHeaders,
        'X-Active-Version': app.active_version,
        'X-App-Status': 'awaiting_hitl',
      },
    });
  }

  if (app.status === 'rejected') {
    const rejectedHtml = renderStatusPage({
      title: `${app.name} — Deployment Rejected`,
      badge: 'HITL Rejected',
      badgeColor: '#f87171',
      heading: `Deployment for ${app.name} (${app.active_version}) was rejected during Human-in-the-Loop review`,
      message:
        'A human operator declined this release before traffic was routed. Push a revised bundle via deploy_app or roll back from the dashboard.',
      ctaHref: '/dashboard',
      ctaLabel: 'Return to Dashboard',
    });

    return new Response(rejectedHtml, {
      status: 403,
      headers: {
        ...baseHeaders,
        'X-Active-Version': app.active_version,
        'X-App-Status': 'rejected',
      },
    });
  }

  const activeBundle =
    app.versions.find((v) => v.version === app.active_version) || app.versions[0];
  const liveHtml = activeBundle?.html || '<!DOCTYPE html><html><body>Empty bundle</body></html>';

  return new Response(liveHtml, {
    status: 200,
    headers: {
      ...baseHeaders,
      'X-Active-Version': app.active_version,
      'X-App-Status': 'live',
    },
  });
}
