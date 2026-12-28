import crypto from 'crypto';
import { getRedis } from '@/lib/redis';

export type HitlKind = 'agent_signup' | 'deploy_app' | 'env_update';
export type HitlStatus = 'pending' | 'approved' | 'rejected';

export interface HitlRequest {
  id: string;                // e.g. "apr_8f3c2a1b"
  kind: HitlKind;
  status: HitlStatus;
  agent_name: string;        // e.g. "Claude Code", "Cursor Agent", "Antigravity"
  agent_client: string;      // e.g. "claude-code/1.0"
  owner_email: string;       // e.g. "founder@acme.dev"
  workspace_name: string;    // e.g. "acme-prod"
  project_slug: string;      // e.g. "invoice-copilot"
  summary: string;           // Human-readable summary of what the agent wants to do
  details: {
    framework?: string;
    region?: string;
    estimated_cost?: string;
    env_keys?: string[];
    version?: string;
    files_count?: number;
  };
  session_token?: string;    // "ag_mcp_..." token unlocked once approved
  created_at: number;        // unix ms
  resolved_at?: number;
  resolved_by?: string;
  approval_url: string;      // e.g. "https://agendetect.com/approve/apr_..."
}

export interface HostedApp {
  slug: string;              // URL-safe slug, e.g. "invoice-copilot"
  name: string;
  framework: string;         // "Next.js" | "React / Vite" | "FastAPI" | "HTML / Tailwind" | "Node.js"
  status: 'live' | 'awaiting_hitl' | 'rejected';
  live_url: string;          // e.g. "https://agendetect.com/apps/invoice-copilot"
  agent_name: string;
  owner_email: string;
  region: string;            // "us-west-2"
  active_version: string;    // e.g. "v3"
  deploy_time_ms: number;    // e.g. 380
  env_keys: string[];
  updated_at: number;
  created_at: number;
  versions: Array<{
    version: string;
    deployed_at: number;
    agent_name: string;
    summary: string;
    html: string;
  }>;
}

export interface McpAuditLog {
  id: string;
  ts: number;
  method: string;            // e.g. "tools/call"
  tool?: string;             // e.g. "deploy_app"
  agent_name: string;
  project_slug?: string;
  outcome: 'ok' | 'hitl_required' | 'error';
  latency_ms: number;
  summary: string;
}

export interface HostingOverview {
  stats: {
    live_apps: number;
    pending_approvals: number;
    total_mcp_deploys: number;
    avg_deploy_ms: number;
  };
  approvals: HitlRequest[];
  apps: HostedApp[];
  audit_logs: McpAuditLog[];
}

interface InternalHostingState {
  approvals: HitlRequest[];
  apps: HostedApp[];
  audit_logs: McpAuditLog[];
  approved_tokens: string[];
  pending_env_updates: Record<string, Record<string, string>>;
  app_env_values: Record<string, Record<string, string>>;
  total_mcp_deploys: number;
}

const REDIS_STATE_KEY = 'ag:hosting:state_v1';

const PUBLIC_BASE_URL = (
  process.env.NEXT_PUBLIC_APP_URL ||
  process.env.AGENDETECT_PUBLIC_URL ||
  'https://agendetect.com'
).replace(/\/+$/, '');

declare global {
  // eslint-disable-next-line no-var
  var __agHostingState: InternalHostingState | undefined;
}

function randomHex(bytes = 4): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function slugify(raw: string): string {
  const cleaned = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.slice(0, 48) || 'agent-app';
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function titleFromSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function inferAgentClient(agentName: string): string {
  const lower = agentName.toLowerCase();
  if (lower.includes('claude')) return 'claude-code/1.0.28';
  if (lower.includes('cursor')) return 'cursor-agent/0.49.2';
  if (lower.includes('antigravity')) return 'antigravity-mcp/2.1.0';
  if (lower.includes('codex') || lower.includes('openai')) return 'codex-cli/0.9.4';
  return `${slugify(agentName)}/1.0.0`;
}

// ---------------------------------------------------------------------------
// Pre-seeded Standalone Interactive Mini-SaaS HTML Applications
// ---------------------------------------------------------------------------

function buildPulseAnalyticsHtml(versionLabel = 'v3'): string {
  const isV2 = versionLabel === 'v2';
  const accent = isV2 ? '#38bdf8' : '#10b981';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pulse Analytics — Real-Time Revenue &amp; Agent Telemetry (${escapeHtml(versionLabel)})</title>
  <style>
    :root {
      --bg: #070b12;
      --panel: #0e1524;
      --panel-2: #131c30;
      --border: rgba(148, 163, 184, 0.16);
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: ${accent};
      --accent-soft: rgba(16, 185, 129, 0.14);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
      background: radial-gradient(circle at 15% 0%, rgba(16, 185, 129, 0.12), transparent 42%), var(--bg);
      color: var(--text);
      min-height: 100vh;
      padding: 24px;
    }
    .shell { max-width: 1120px; margin: 0 auto; }
    .topbar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 14px; padding-bottom: 20px; border-bottom: 1px solid var(--border); margin-bottom: 22px;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .dot {
      width: 11px; height: 11px; border-radius: 50%; background: var(--accent);
      box-shadow: 0 0 14px var(--accent);
    }
    .brand h1 { font-size: 19px; font-weight: 700; letter-spacing: -0.02em; }
    .badge {
      font-size: 11px; padding: 3px 9px; border-radius: 999px;
      background: var(--accent-soft); color: var(--accent); border: 1px solid rgba(16, 185, 129, 0.35);
      font-weight: 600;
    }
    .controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .seg-btn {
      background: var(--panel); color: var(--muted); border: 1px solid var(--border);
      padding: 7px 12px; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .seg-btn.active { background: var(--accent); color: #04130d; border-color: var(--accent); }
    .sim-btn {
      background: #1e293b; color: #e2e8f0; border: 1px solid rgba(255,255,255,0.14);
      padding: 7px 13px; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .sim-btn:hover { border-color: var(--accent); color: #fff; }
    .kpis {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px; margin-bottom: 20px;
    }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 18px;
    }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
    .kpi-val { font-size: 28px; font-weight: 700; margin: 8px 0 6px; letter-spacing: -0.03em; }
    .kpi-delta { font-size: 12px; color: var(--accent); font-weight: 600; }
    .main-grid { display: grid; grid-template-columns: 1.6fr 1fr; gap: 16px; }
    @media (max-width: 860px) { .main-grid { grid-template-columns: 1fr; } }
    .section-head {
      display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px;
    }
    .section-head h2 { font-size: 14px; font-weight: 600; color: #e2e8f0; }
    .bars {
      display: flex; align-items: flex-end; gap: 10px; height: 190px;
      padding: 16px 8px 6px; border-bottom: 1px solid var(--border);
    }
    .bar-col { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 8px; height: 100%; justify-content: flex-end; }
    .bar {
      width: 100%; border-radius: 6px 6px 2px 2px;
      background: linear-gradient(180deg, var(--accent), rgba(16, 185, 129, 0.22));
      transition: height 0.25s ease;
    }
    .bar-lbl { font-size: 11px; color: var(--muted); }
    .feed { display: flex; flex-direction: column; gap: 9px; max-height: 235px; overflow-y: auto; }
    .feed-item {
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 12px; border-radius: 10px; background: var(--panel-2); border: 1px solid var(--border);
      font-size: 12.5px;
    }
    .feed-meta { color: var(--muted); font-size: 11px; }
    .footer {
      margin-top: 22px; padding-top: 14px; border-top: 1px solid var(--border);
      display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px;
      font-size: 11.5px; color: var(--muted);
    }
  </style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <div class="brand">
        <span class="dot"></span>
        <h1>Pulse Analytics</h1>
        <span class="badge">LIVE • ${escapeHtml(versionLabel)}</span>
      </div>
      <div class="controls">
        <button class="seg-btn" onclick="setRange('24h', this)">24h</button>
        <button class="seg-btn active" onclick="setRange('7d', this)">7d</button>
        <button class="seg-btn" onclick="setRange('30d', this)">30d</button>
        <button class="sim-btn" onclick="simulateConversion()">+ Simulate Conversion</button>
      </div>
    </div>

    <div class="kpis">
      <div class="card">
        <div class="kpi-label">Net Recurring Revenue</div>
        <div class="kpi-val" id="mrr">$84,920</div>
        <div class="kpi-delta" id="mrr-delta">+18.4% vs prior window</div>
      </div>
      <div class="card">
        <div class="kpi-label">Active AI Workflows</div>
        <div class="kpi-val" id="workflows">12,480</div>
        <div class="kpi-delta">+31.2% autonomous completion</div>
      </div>
      <div class="card">
        <div class="kpi-label">Checkout Conversion</div>
        <div class="kpi-val" id="conv">6.84%</div>
        <div class="kpi-delta">+1.12 pts after v3 funnel</div>
      </div>
      <div class="card">
        <div class="kpi-label">Edge Query P95</div>
        <div class="kpi-val" id="lat">42 ms</div>
        <div class="kpi-delta">ClickHouse us-west-2</div>
      </div>
    </div>

    <div class="main-grid">
      <div class="card">
        <div class="section-head">
          <h2>Revenue Velocity by Cohort</h2>
          <span class="feed-meta" id="chart-sub">Last 7 days • UTC</span>
        </div>
        <div class="bars" id="bars"></div>
      </div>

      <div class="card">
        <div class="section-head">
          <h2>Live Stream</h2>
          <span class="badge" id="event-count">4 events</span>
        </div>
        <div class="feed" id="feed"></div>
      </div>
    </div>

    <div class="footer">
      <span>Built &amp; shipped by <strong>Claude Code</strong> via AgenDetect MCP</span>
      <span>Region: <strong>us-west-2</strong> • Release <strong>${escapeHtml(versionLabel)}</strong></span>
    </div>
  </div>

  <script>
    const datasets = {
      '24h': { mrr: 14280, wf: 2190, conv: '7.15%', lat: '38 ms', sub: 'Last 24 hours • Hourly buckets', bars: [['00h',42],['04h',56],['08h',74],['12h',91],['16h',85],['20h',96],['Now',100]] },
      '7d':  { mrr: 84920, wf: 12480, conv: '6.84%', lat: '42 ms', sub: 'Last 7 days • UTC', bars: [['Mon',54],['Tue',66],['Wed',61],['Thu',79],['Fri',88],['Sat',74],['Sun',95]] },
      '30d': { mrr: 342600, wf: 51940, conv: '6.51%', lat: '45 ms', sub: 'Last 30 days • Weekly cohorts', bars: [['W1',48],['W2',62],['W3',75],['W4',89],['W5',97]] }
    };
    let currentRange = '7d';
    let bonusMrr = 0;
    const events = [
      { who: 'vercel-team@acme.io', action: 'Upgraded to Pro ($290/mo)', ts: 'just now' },
      { who: 'ops@raycast-demo.dev', action: 'Activated ClickHouse Sync', ts: '1m ago' },
      { who: 'eng@linearflow.ai', action: 'Added 6 Enterprise seats ($540/mo)', ts: '4m ago' },
      { who: 'founder@retell.io', action: 'Completed Usage Webhook setup', ts: '9m ago' }
    ];

    function render() {
      const d = datasets[currentRange];
      document.getElementById('mrr').textContent = '$' + (d.mrr + bonusMrr).toLocaleString();
      document.getElementById('workflows').textContent = (d.wf + Math.floor(bonusMrr / 40)).toLocaleString();
      document.getElementById('conv').textContent = d.conv;
      document.getElementById('lat').textContent = d.lat;
      document.getElementById('chart-sub').textContent = d.sub;

      const barsEl = document.getElementById('bars');
      barsEl.innerHTML = d.bars.map(([lbl, pct]) =>
        '<div class="bar-col"><div class="bar" style="height:' + Math.min(100, pct) + '%"></div><span class="bar-lbl">' + lbl + '</span></div>'
      ).join('');

      document.getElementById('event-count').textContent = events.length + ' events';
      document.getElementById('feed').innerHTML = events.map((e) =>
        '<div class="feed-item"><div><strong>' + e.who + '</strong><div class="feed-meta">' + e.action + '</div></div><span class="feed-meta">' + e.ts + '</span></div>'
      ).join('');
    }

    function setRange(range, btn) {
      currentRange = range;
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      render();
    }

    function simulateConversion() {
      const plans = [190, 290, 490, 750];
      const amount = plans[Math.floor(Math.random() * plans.length)];
      const orgs = ['growth@supabase-demo.io', 'cto@warp.dev', 'ai@perplexity-lab.com', 'billing@resend.com'];
      const who = orgs[Math.floor(Math.random() * orgs.length)];
      bonusMrr += amount;
      events.unshift({ who, action: 'New subscription (+$' + amount + '/mo)', ts: 'live' });
      render();
    }

    render();
  </script>
</body>
</html>`;
}

function buildStripeQuoteAgentHtml(versionLabel = 'v2'): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Stripe Quote Copilot — Instant Enterprise CPQ (${escapeHtml(versionLabel)})</title>
  <style>
    :root {
      --bg: #090a14;
      --card: #121528;
      --border: rgba(129, 140, 248, 0.2);
      --text: #f8fafc;
      --muted: #94a3b8;
      --brand: #6366f1;
      --brand-2: #a855f7;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
      background: radial-gradient(circle at 80% 0%, rgba(99, 102, 241, 0.16), transparent 45%), var(--bg);
      color: var(--text); min-height: 100vh; padding: 28px 20px;
    }
    .wrap { max-width: 980px; margin: 0 auto; }
    .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; flex-wrap: wrap; gap: 12px; }
    .header h1 { font-size: 20px; font-weight: 700; }
    .pill { font-size: 11px; padding: 4px 10px; border-radius: 999px; background: rgba(99, 102, 241, 0.18); color: #a5b4fc; border: 1px solid var(--border); font-weight: 600; }
    .grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 18px; }
    @media (max-width: 800px) { .grid { grid-template-columns: 1fr; } }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 22px; }
    label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 6px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    input[type="text"], select {
      width: 100%; padding: 10px 12px; border-radius: 9px; border: 1px solid var(--border);
      background: #0b0d1a; color: #fff; font-size: 14px; margin-bottom: 16px;
    }
    input[type="range"] { width: 100%; accent-color: var(--brand); margin-bottom: 16px; }
    .addon {
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 9px;
      background: rgba(255,255,255,0.02); cursor: pointer; font-size: 13px;
    }
    .summary-row { display: flex; justify-content: space-between; padding: 9px 0; border-bottom: 1px solid rgba(255,255,255,0.07); font-size: 13.5px; }
    .total { font-size: 30px; font-weight: 800; margin: 14px 0 4px; color: #c7d2fe; }
    .btn {
      width: 100%; margin-top: 16px; padding: 12px; border-radius: 10px; border: none;
      background: linear-gradient(135deg, var(--brand), var(--brand-2)); color: #fff;
      font-weight: 700; font-size: 14px; cursor: pointer;
    }
    .link-box {
      margin-top: 14px; padding: 11px; border-radius: 9px; background: #080a13;
      border: 1px dashed rgba(165, 180, 252, 0.4); font-family: monospace; font-size: 12px; color: #86efac;
      display: none; word-break: break-all;
    }
    .foot { margin-top: 20px; font-size: 11.5px; color: var(--muted); display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div>
        <h1>Stripe Quote Copilot</h1>
        <p style="font-size:13px;color:var(--muted);margin-top:3px;">Agent-generated CPQ &amp; instant Stripe Checkout link issuer</p>
      </div>
      <span class="pill">Cursor Agent • ${escapeHtml(versionLabel)} • us-west-2</span>
    </div>

    <div class="grid">
      <div class="card">
        <label>Customer Organization</label>
        <input type="text" id="customer" value="Figma Enterprise Ops" oninput="recalc()" />

        <label>Base Tier</label>
        <select id="tier" onchange="recalc()">
          <option value="49">Growth — $49 / seat / mo</option>
          <option value="99" selected>Enterprise — $99 / seat / mo</option>
          <option value="169">Dedicated Cloud — $169 / seat / mo</option>
        </select>

        <label>Committed Seats: <strong id="seat-lbl" style="color:#fff">35</strong></label>
        <input type="range" id="seats" min="5" max="250" step="5" value="35" oninput="recalc()" />

        <label>Enterprise Add-ons</label>
        <label class="addon"><span><input type="checkbox" id="soc2" checked onchange="recalc()" /> SOC2 &amp; HIPAA Audit Stream</span><span>+$350/mo</span></label>
        <label class="addon"><span><input type="checkbox" id="sla" onchange="recalc()" /> 99.99% Dedicated Slack SLA</span><span>+$500/mo</span></label>
        <label class="addon"><span><input type="checkbox" id="annual" checked onchange="recalc()" /> Annual Prepay Discount (15% off)</span><span style="color:#86efac">-15%</span></label>
      </div>

      <div class="card">
        <label>Live Quote Breakdown</label>
        <div class="summary-row"><span>Customer</span><strong id="q-cust">Figma Enterprise Ops</strong></div>
        <div class="summary-row"><span>Seat License Subtotal</span><span id="q-seats">$3,465/mo</span></div>
        <div class="summary-row"><span>Compliance &amp; SLA Add-ons</span><span id="q-addons">$350/mo</span></div>
        <div class="summary-row"><span>Annual Prepay Savings</span><span id="q-disc" style="color:#86efac">-$572/mo</span></div>
        <div class="total" id="q-total">$3,243 <span style="font-size:14px;font-weight:500;color:var(--muted)">/ mo</span></div>
        <div style="font-size:12px;color:var(--muted)" id="q-arr">Annual Contract Value (ACV): $38,913</div>

        <button class="btn" onclick="issueQuote()">Mint Signed Stripe Quote Link</button>
        <div class="link-box" id="link-box"></div>
      </div>
    </div>

    <div class="foot">
      <span>Hosted on AgenDetect Cloud • Zero-downtime instant deploy</span>
      <span>Env mounted: STRIPE_SECRET_KEY, WEBHOOK_SIGNING_SECRET</span>
    </div>
  </div>

  <script>
    function recalc() {
      const cust = document.getElementById('customer').value || 'Enterprise Buyer';
      const rate = Number(document.getElementById('tier').value);
      const seats = Number(document.getElementById('seats').value);
      const soc2 = document.getElementById('soc2').checked ? 350 : 0;
      const sla = document.getElementById('sla').checked ? 500 : 0;
      const annual = document.getElementById('annual').checked;

      document.getElementById('seat-lbl').textContent = seats;
      document.getElementById('q-cust').textContent = cust;

      const seatSub = rate * seats;
      const addons = soc2 + sla;
      const gross = seatSub + addons;
      const discount = annual ? Math.round(gross * 0.15) : 0;
      const net = gross - discount;

      document.getElementById('q-seats').textContent = '$' + seatSub.toLocaleString() + '/mo';
      document.getElementById('q-addons').textContent = '$' + addons.toLocaleString() + '/mo';
      document.getElementById('q-disc').textContent = discount > 0 ? '-$' + discount.toLocaleString() + '/mo' : '$0';
      document.getElementById('q-total').innerHTML = '$' + net.toLocaleString() + ' <span style="font-size:14px;font-weight:500;color:var(--muted)">/ mo</span>';
      document.getElementById('q-arr').textContent = 'Annual Contract Value (ACV): $' + (net * 12).toLocaleString();
    }

    function issueQuote() {
      const slug = (document.getElementById('customer').value || 'quote').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const token = Math.random().toString(36).slice(2, 10);
      const box = document.getElementById('link-box');
      box.style.display = 'block';
      box.textContent = '✓ Stripe Quote Ready: https://checkout.stripe.com/c/pay/qt_' + slug + '_' + token;
    }

    recalc();
  </script>
</body>
</html>`;
}

function buildSupportTriageHtml(versionLabel = 'v2'): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Support Triage Console — AI Resolution Desk (${escapeHtml(versionLabel)})</title>
  <style>
    :root {
      --bg: #090d16;
      --panel: #111827;
      --border: rgba(148, 163, 184, 0.18);
      --text: #f3f4f6;
      --muted: #9ca3af;
      --cyan: #06b6d4;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: var(--bg); color: var(--text); padding: 24px; min-height: 100vh; }
    .container { max-width: 1060px; margin: 0 auto; }
    .top { display: flex; justify-content: space-between; align-items: center; padding-bottom: 16px; border-bottom: 1px solid var(--border); margin-bottom: 18px; }
    .top h1 { font-size: 19px; font-weight: 700; }
    .tag { font-size: 11px; padding: 4px 10px; border-radius: 999px; background: rgba(6, 182, 212, 0.15); color: #67e8f9; border: 1px solid rgba(6, 182, 212, 0.3); font-weight: 600; }
    .layout { display: grid; grid-template-columns: 1fr 1.35fr; gap: 16px; }
    @media (max-width: 820px) { .layout { grid-template-columns: 1fr; } }
    .panel { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 16px; }
    .ticket {
      padding: 12px; border-radius: 10px; border: 1px solid var(--border); margin-bottom: 10px;
      cursor: pointer; background: rgba(255,255,255,0.02);
    }
    .ticket.active { border-color: var(--cyan); background: rgba(6, 182, 212, 0.08); }
    .prio { font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 6px; text-transform: uppercase; }
    .p0 { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
    .p1 { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }
    .done { background: rgba(16, 185, 129, 0.2); color: #6ee7b7; }
    textarea {
      width: 100%; min-height: 125px; margin-top: 10px; padding: 12px; border-radius: 10px;
      background: #0b101b; color: #e5e7eb; border: 1px solid var(--border); font-size: 13px; line-height: 1.5;
    }
    .actions { display: flex; gap: 10px; margin-top: 12px; }
    .btn-primary { background: var(--cyan); color: #041318; border: none; padding: 9px 15px; border-radius: 8px; font-weight: 700; font-size: 13px; cursor: pointer; }
    .btn-sec { background: transparent; color: var(--text); border: 1px solid var(--border); padding: 9px 15px; border-radius: 8px; font-weight: 600; font-size: 13px; cursor: pointer; }
  </style>
</head>
<body>
  <div class="container">
    <div class="top">
      <div>
        <h1>Support Triage Console</h1>
        <p style="font-size:12.5px;color:var(--muted);margin-top:2px;">Deployed by Antigravity • Automated root-cause &amp; human-verified replies</p>
      </div>
      <span class="tag" id="open-badge">3 Open Tickets • ${escapeHtml(versionLabel)}</span>
    </div>
    <div class="layout">
      <div class="panel" id="list"></div>
      <div class="panel" id="detail"></div>
    </div>
  </div>
  <script>
    const tickets = [
      {
        id: 'TKT-409', prio: 'P0 Urgent', cls: 'p0', customer: 'sre@scalegrid.io',
        subject: 'Webhook signature mismatch after key rotation',
        cause: 'Secondary signing secret still cached on customer worker v1.4.',
        draft: 'Hi ScaleGrid SRE — we verified your rotation event at 18:04 UTC. Your edge consumers are still validating against whsec_old_*. Flush your worker secret cache or allow dual-header validation for 15m and deliveries will turn green immediately.',
        resolved: false
      },
      {
        id: 'TKT-410', prio: 'P1 Billing', cls: 'p1', customer: 'finance@mercury-demo.com',
        subject: 'Requesting split invoice by cost-center workspace',
        cause: 'Multi-workspace consolidated billing enabled on org.',
        draft: 'Hi team — I enabled per-workspace cost-center breakdown on your upcoming May 1 invoice and emailed a CSV preview to finance@mercury-demo.com.',
        resolved: false
      },
      {
        id: 'TKT-411', prio: 'P1 SSO', cls: 'p1', customer: 'it@notion-labs.dev',
        subject: 'Okta SAML group attribute mapping for read-only auditors',
        cause: 'Group claim "auditors" needs mapping to role viewer.',
        draft: 'Hello! Map your Okta SAML attribute "role_group=auditors" to "viewer" under Settings → Security → SCIM. We pre-enabled SAML JIT on your tenant so your next test login will apply it.',
        resolved: false
      }
    ];
    let selected = 0;

    function render() {
      const openCount = tickets.filter((t) => !t.resolved).length;
      document.getElementById('open-badge').textContent = openCount + ' Open Tickets • ${escapeHtml(versionLabel)}';
      document.getElementById('list').innerHTML = tickets.map((t, idx) =>
        '<div class="ticket ' + (idx === selected ? 'active' : '') + '" onclick="pick(' + idx + ')">' +
          '<div style="display:flex;justify-content:space-between;margin-bottom:6px;">' +
            '<strong style="font-size:12.5px">' + t.id + ' • ' + t.customer + '</strong>' +
            '<span class="prio ' + (t.resolved ? 'done' : t.cls) + '">' + (t.resolved ? 'Resolved' : t.prio) + '</span>' +
          '</div>' +
          '<div style="font-size:13px;color:#e5e7eb">' + t.subject + '</div>' +
        '</div>'
      ).join('');

      const cur = tickets[selected];
      document.getElementById('detail').innerHTML =
        '<div style="font-size:12px;color:var(--muted);margin-bottom:4px;">' + cur.id + ' • ' + cur.customer + '</div>' +
        '<h2 style="font-size:16px;margin-bottom:10px;">' + cur.subject + '</h2>' +
        '<div style="padding:10px 12px;border-radius:9px;background:rgba(6,182,212,0.09);border:1px solid rgba(6,182,212,0.25);font-size:12.5px;margin-bottom:12px;">' +
          '<strong>AI Diagnosis:</strong> ' + cur.cause +
        '</div>' +
        '<label style="font-size:12px;color:var(--muted);font-weight:600;">Suggested Reply (Editable)</label>' +
        '<textarea id="reply-box">' + cur.draft + '</textarea>' +
        '<div class="actions">' +
          '<button class="btn-primary" onclick="resolveCurrent()">' + (cur.resolved ? '✓ Sent & Resolved' : 'Approve & Send Reply') + '</button>' +
          '<button class="btn-sec" onclick="escalateCurrent()">Escalate to #eng-oncall</button>' +
        '</div>';
    }

    function pick(i) { selected = i; render(); }
    function resolveCurrent() {
      tickets[selected].draft = document.getElementById('reply-box').value;
      tickets[selected].resolved = true;
      render();
    }
    function escalateCurrent() {
      tickets[selected].prio = 'Escalated';
      render();
    }
    render();
  </script>
</body>
</html>`;
}

function buildInvoiceCopilotHtml(versionLabel = 'v1'): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Invoice Copilot — Autonomous AP Ledger (${escapeHtml(versionLabel)})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #090d16; color: #f8fafc; margin: 0; padding: 28px; }
    .box { max-width: 960px; margin: 0 auto; }
    .card { background: #111827; border: 1px solid rgba(148,163,184,0.18); border-radius: 14px; padding: 20px; margin-top: 18px; }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    th, td { text-align: left; padding: 11px 10px; border-bottom: 1px solid rgba(148,163,184,0.12); }
    th { color: #94a3b8; font-size: 11.5px; text-transform: uppercase; }
    .btn { background: #10b981; color: #04130d; border: none; padding: 7px 12px; border-radius: 7px; font-weight: 700; cursor: pointer; font-size: 12px; }
    .ok { color: #6ee7b7; font-weight: 600; }
  </style>
</head>
<body>
  <div class="box">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <div>
        <h1 style="font-size:20px;margin:0;">Invoice Copilot</h1>
        <p style="color:#94a3b8;font-size:13px;margin:4px 0 0;">AI PDF extraction &amp; GL reconciliation • Built by Claude Code</p>
      </div>
      <span style="font-size:12px;padding:4px 10px;border-radius:999px;background:rgba(16,185,129,0.16);color:#6ee7b7;">LIVE • ${escapeHtml(versionLabel)}</span>
    </div>
    <div class="card">
      <table>
        <thead><tr><th>Vendor</th><th>Invoice #</th><th>Amount</th><th>GL Account</th><th>Confidence</th><th>Status</th></tr></thead>
        <tbody id="rows"></tbody>
      </table>
    </div>
  </div>
  <script>
    const items = [
      { vendor: 'AWS Cloud Services', num: 'INV-98241', amt: '$4,820.00', gl: '6100 • Cloud Infra', conf: '99.4%', approved: true },
      { vendor: 'Anthropic PBC', num: 'INV-44109', amt: '$2,150.00', gl: '6120 • AI Inference', conf: '98.9%', approved: false },
      { vendor: 'Snowflake Inc.', num: 'INV-77310', amt: '$1,640.00', gl: '6115 • Data Warehouse', conf: '97.8%', approved: false }
    ];
    function draw() {
      document.getElementById('rows').innerHTML = items.map((r, i) =>
        '<tr><td><strong>' + r.vendor + '</strong></td><td>' + r.num + '</td><td>' + r.amt + '</td><td>' + r.gl + '</td><td>' + r.conf + '</td>' +
        '<td>' + (r.approved ? '<span class="ok">✓ Synced to NetSuite</span>' : '<button class="btn" onclick="approve(' + i + ')">Approve</button>') + '</td></tr>'
      ).join('');
    }
    function approve(i) { items[i].approved = true; draw(); }
    draw();
  </script>
</body>
</html>`;
}

export function buildGeneratedAppHtml(opts: {
  slug: string;
  name: string;
  framework: string;
  agentName: string;
  version: string;
  summary: string;
  snippetHtml?: string;
}): string {
  const safeName = escapeHtml(opts.name);
  const safeFramework = escapeHtml(opts.framework);
  const safeAgent = escapeHtml(opts.agentName);
  const safeVersion = escapeHtml(opts.version);
  const safeSummary = escapeHtml(opts.summary);
  const safeSlug = escapeHtml(opts.slug);

  const customBlock = opts.snippetHtml
    ? `<div class="card" style="margin-bottom:16px;border-color:rgba(56,189,248,0.35);">
        <div style="font-size:11px;color:#38bdf8;text-transform:uppercase;font-weight:700;margin-bottom:8px;">Agent Custom View</div>
        <div>${opts.snippetHtml}</div>
      </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Hosted on AgenDetect Cloud</title>
  <style>
    :root {
      --bg: #070b14;
      --panel: #101829;
      --border: rgba(148, 163, 184, 0.18);
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --green: #10b981;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
      background: radial-gradient(circle at 20% 0%, rgba(56, 189, 248, 0.14), transparent 45%), var(--bg);
      color: var(--text); min-height: 100vh; padding: 28px 20px;
    }
    .wrap { max-width: 1020px; margin: 0 auto; }
    .nav {
      display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;
      padding-bottom: 18px; border-bottom: 1px solid var(--border); margin-bottom: 22px;
    }
    .title-row { display: flex; align-items: center; gap: 10px; }
    .pulse { width: 10px; height: 10px; border-radius: 50%; background: var(--green); box-shadow: 0 0 12px var(--green); }
    .pill {
      font-size: 11px; font-weight: 600; padding: 4px 10px; border-radius: 999px;
      background: rgba(56, 189, 248, 0.14); color: var(--accent); border: 1px solid rgba(56, 189, 248, 0.3);
    }
    .hero {
      background: var(--panel); border: 1px solid var(--border); border-radius: 16px;
      padding: 22px; margin-bottom: 18px;
    }
    .hero h2 { font-size: 22px; margin-bottom: 6px; letter-spacing: -0.02em; }
    .hero p { color: var(--muted); font-size: 14px; line-height: 1.55; }
    .grid { display: grid; grid-template-columns: 1.25fr 1fr; gap: 16px; }
    @media (max-width: 800px) { .grid { grid-template-columns: 1fr; } }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 18px; }
    .card h3 { font-size: 14px; margin-bottom: 12px; color: #e2e8f0; }
    .input-row { display: flex; gap: 8px; margin-bottom: 14px; }
    input {
      flex: 1; padding: 9px 12px; border-radius: 8px; border: 1px solid var(--border);
      background: #090e1a; color: #fff; font-size: 13.5px;
    }
    button {
      padding: 9px 14px; border-radius: 8px; border: none; background: var(--accent);
      color: #04121d; font-weight: 700; font-size: 13px; cursor: pointer;
    }
    .item {
      display: flex; justify-content: space-between; align-items: center;
      padding: 10px 12px; border-radius: 9px; background: rgba(255,255,255,0.03);
      border: 1px solid var(--border); margin-bottom: 8px; font-size: 13px;
    }
    .kv { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 13px; }
    .foot { margin-top: 22px; font-size: 12px; color: var(--muted); display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="nav">
      <div class="title-row">
        <span class="pulse"></span>
        <h1 style="font-size:18px;font-weight:700;">${safeName}</h1>
        <span class="pill">${safeFramework} • ${safeVersion}</span>
      </div>
      <span class="pill">Shipped by ${safeAgent}</span>
    </div>

    <div class="hero">
      <h2>${safeName}</h2>
      <p>${safeSummary}</p>
    </div>

    ${customBlock}

    <div class="grid">
      <div class="card">
        <h3>Interactive Workspace Tasks &amp; Records</h3>
        <div class="input-row">
          <input id="task-in" type="text" placeholder="Add live workflow record or prompt..." onkeydown="if(event.key==='Enter')addItem()" />
          <button onclick="addItem()">Run Action</button>
        </div>
        <div id="items"></div>
      </div>

      <div class="card">
        <h3>Runtime Telemetry</h3>
        <div class="kv"><span style="color:var(--muted)">App Slug</span><code>/apps/${safeSlug}</code></div>
        <div class="kv"><span style="color:var(--muted)">Framework</span><span>${safeFramework}</span></div>
        <div class="kv"><span style="color:var(--muted)">Active Release</span><span>${safeVersion}</span></div>
        <div class="kv"><span style="color:var(--muted)">Edge Region</span><span>us-west-2 (SFO/PDX)</span></div>
        <div class="kv"><span style="color:var(--muted)">HITL Governance</span><span style="color:var(--green)">Verified ✓</span></div>
      </div>
    </div>

    <div class="foot">
      <span>Powered by <strong>AgenDetect MCP Cloud</strong> — Instant hosting for agentic-coded apps</span>
      <span>Endpoint: <code>${escapeHtml(PUBLIC_BASE_URL)}/apps/${safeSlug}</code></span>
    </div>
  </div>

  <script>
    const records = [
      { label: 'Edge container hydrated & healthcheck 200 OK', status: 'Ready' },
      { label: 'MCP runtime environment variables mounted', status: 'Active' },
      { label: 'TLS termination & instant route bound to /apps/${safeSlug}', status: 'Live' }
    ];
    function renderItems() {
      document.getElementById('items').innerHTML = records.map((r, i) =>
        '<div class="item"><span>' + r.label + '</span><span style="color:#6ee7b7;font-size:11.5px;font-weight:600;cursor:pointer" onclick="toggleItem(' + i + ')">' + r.status + '</span></div>'
      ).join('');
    }
    function addItem() {
      const input = document.getElementById('task-in');
      const val = input.value.trim();
      if (!val) return;
      records.unshift({ label: val.replace(/[<>]/g, ''), status: 'Executed ✓' });
      input.value = '';
      renderItems();
    }
    function toggleItem(idx) {
      records[idx].status = records[idx].status === 'Done ✓' ? 'Active' : 'Done ✓';
      renderItems();
    }
    renderItems();
  </script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Initial Seed State
// ---------------------------------------------------------------------------

function createSeedState(): InternalHostingState {
  const now = Date.now();
  const min = 60_000;
  const hour = 60 * min;

  const apps: HostedApp[] = [
    {
      slug: 'pulse-analytics',
      name: 'Pulse Analytics',
      framework: 'Next.js',
      status: 'live',
      live_url: `${PUBLIC_BASE_URL}/apps/pulse-analytics`,
      agent_name: 'Claude Code',
      owner_email: 'maya@pulsehq.io',
      region: 'us-west-2',
      active_version: 'v3',
      deploy_time_ms: 340,
      env_keys: ['CLICKHOUSE_URL', 'NEXT_PUBLIC_WORKSPACE', 'POSTHOG_KEY'],
      updated_at: now - 14 * min,
      created_at: now - 26 * hour,
      versions: [
        {
          version: 'v3',
          deployed_at: now - 14 * min,
          agent_name: 'Claude Code',
          summary: 'Added 24h/7d/30d cohort switcher and real-time conversion stream simulator',
          html: buildPulseAnalyticsHtml('v3'),
        },
        {
          version: 'v2',
          deployed_at: now - 5 * hour,
          agent_name: 'Claude Code',
          summary: 'Connected ClickHouse low-latency edge reader and KPI delta cards',
          html: buildPulseAnalyticsHtml('v2'),
        },
        {
          version: 'v1',
          deployed_at: now - 26 * hour,
          agent_name: 'Claude Code',
          summary: 'Initial Next.js revenue telemetry dashboard scaffold',
          html: buildPulseAnalyticsHtml('v1'),
        },
      ],
    },
    {
      slug: 'stripe-quote-agent',
      name: 'Stripe Quote Copilot',
      framework: 'React / Vite',
      status: 'live',
      live_url: `${PUBLIC_BASE_URL}/apps/stripe-quote-agent`,
      agent_name: 'Cursor Agent',
      owner_email: 'alex@revops.dev',
      region: 'us-west-2',
      active_version: 'v2',
      deploy_time_ms: 290,
      env_keys: ['STRIPE_SECRET_KEY', 'WEBHOOK_SIGNING_SECRET'],
      updated_at: now - 38 * min,
      created_at: now - 19 * hour,
      versions: [
        {
          version: 'v2',
          deployed_at: now - 38 * min,
          agent_name: 'Cursor Agent',
          summary: 'Added SOC2/SLA enterprise add-on toggles and annual prepay ACV calculator',
          html: buildStripeQuoteAgentHtml('v2'),
        },
        {
          version: 'v1',
          deployed_at: now - 19 * hour,
          agent_name: 'Cursor Agent',
          summary: 'Initial CPQ seat calculator and Stripe checkout link generator',
          html: buildStripeQuoteAgentHtml('v1'),
        },
      ],
    },
    {
      slug: 'support-triage-ui',
      name: 'Support Triage Console',
      framework: 'FastAPI',
      status: 'live',
      live_url: `${PUBLIC_BASE_URL}/apps/support-triage-ui`,
      agent_name: 'Antigravity',
      owner_email: 'ops@linearflow.ai',
      region: 'us-west-2',
      active_version: 'v2',
      deploy_time_ms: 410,
      env_keys: ['ANTHROPIC_API_KEY', 'SLACK_BOT_TOKEN', 'ZENDESK_SUBDOMAIN'],
      updated_at: now - 65 * min,
      created_at: now - 32 * hour,
      versions: [
        {
          version: 'v2',
          deployed_at: now - 65 * min,
          agent_name: 'Antigravity',
          summary: 'Added AI root-cause diagnosis banner and 1-click Slack escalation',
          html: buildSupportTriageHtml('v2'),
        },
        {
          version: 'v1',
          deployed_at: now - 32 * hour,
          agent_name: 'Antigravity',
          summary: 'Initial FastAPI + HTMX customer support triage queue',
          html: buildSupportTriageHtml('v1'),
        },
      ],
    },
    {
      slug: 'invoice-copilot',
      name: 'Invoice Copilot',
      framework: 'Next.js',
      status: 'awaiting_hitl',
      live_url: `${PUBLIC_BASE_URL}/apps/invoice-copilot`,
      agent_name: 'Claude Code',
      owner_email: 'founder@acme.dev',
      region: 'us-west-2',
      active_version: 'v1',
      deploy_time_ms: 365,
      env_keys: ['STRIPE_RESTRICTED_KEY', 'OPENAI_API_KEY'],
      updated_at: now - 4 * min,
      created_at: now - 4 * min,
      versions: [
        {
          version: 'v1',
          deployed_at: now - 4 * min,
          agent_name: 'Claude Code',
          summary: 'Autonomous vendor PDF invoice parser & NetSuite GL reconciliation table',
          html: buildInvoiceCopilotHtml('v1'),
        },
      ],
    },
  ];

  const approvals: HitlRequest[] = [
    {
      id: 'apr_9d4e2f1a',
      kind: 'deploy_app',
      status: 'pending',
      agent_name: 'Claude Code',
      agent_client: 'claude-code/1.0.28',
      owner_email: 'founder@acme.dev',
      workspace_name: 'acme-prod',
      project_slug: 'invoice-copilot',
      summary: 'Deploy Invoice Copilot v1 (Next.js AP extraction & GL sync) to us-west-2 production edge',
      details: {
        framework: 'Next.js',
        region: 'us-west-2',
        estimated_cost: '$0.00 / mo (Instant Edge Tier)',
        env_keys: ['STRIPE_RESTRICTED_KEY', 'OPENAI_API_KEY'],
        version: 'v1',
        files_count: 14,
      },
      session_token: 'ag_mcp_9d4e2f1a7c3b8012',
      created_at: now - 4 * min,
      approval_url: `${PUBLIC_BASE_URL}/approve/apr_9d4e2f1a`,
    },
    {
      id: 'apr_4c7b8e20',
      kind: 'agent_signup',
      status: 'pending',
      agent_name: 'Cursor Agent',
      agent_client: 'cursor-agent/0.49.2',
      owner_email: 'eng@northstar.io',
      workspace_name: 'northstar-staging',
      project_slug: 'growth-experiment-hub',
      summary: 'Cursor Agent requests workspace signup & MCP deploy token for "northstar-staging"',
      details: {
        framework: 'React / Vite',
        region: 'us-west-2',
        estimated_cost: '$0.00 / mo (Hobby Tier)',
      },
      session_token: 'ag_mcp_4c7b8e20e91a55d1',
      created_at: now - 9 * min,
      approval_url: `${PUBLIC_BASE_URL}/approve/apr_4c7b8e20`,
    },
    {
      id: 'apr_7a1f3c90',
      kind: 'deploy_app',
      status: 'approved',
      agent_name: 'Claude Code',
      agent_client: 'claude-code/1.0.28',
      owner_email: 'maya@pulsehq.io',
      workspace_name: 'pulsehq-prod',
      project_slug: 'pulse-analytics',
      summary: 'Promote Pulse Analytics v3 cohort telemetry UI to production',
      details: {
        framework: 'Next.js',
        region: 'us-west-2',
        estimated_cost: '$0.00 / mo (Instant Edge Tier)',
        env_keys: ['CLICKHOUSE_URL', 'NEXT_PUBLIC_WORKSPACE', 'POSTHOG_KEY'],
        version: 'v3',
        files_count: 19,
      },
      session_token: 'ag_mcp_pulse7a1f3c90aa11',
      created_at: now - 16 * min,
      resolved_at: now - 14 * min,
      resolved_by: 'maya@pulsehq.io',
      approval_url: `${PUBLIC_BASE_URL}/approve/apr_7a1f3c90`,
    },
    {
      id: 'apr_5e2b1d84',
      kind: 'deploy_app',
      status: 'approved',
      agent_name: 'Cursor Agent',
      agent_client: 'cursor-agent/0.49.2',
      owner_email: 'alex@revops.dev',
      workspace_name: 'revops-cloud',
      project_slug: 'stripe-quote-agent',
      summary: 'Deploy Stripe Quote Copilot v2 with SOC2 & annual prepay pricing controls',
      details: {
        framework: 'React / Vite',
        region: 'us-west-2',
        estimated_cost: '$0.00 / mo (Instant Edge Tier)',
        env_keys: ['STRIPE_SECRET_KEY', 'WEBHOOK_SIGNING_SECRET'],
        version: 'v2',
        files_count: 11,
      },
      session_token: 'ag_mcp_quote5e2b1d84bb22',
      created_at: now - 41 * min,
      resolved_at: now - 38 * min,
      resolved_by: 'alex@revops.dev',
      approval_url: `${PUBLIC_BASE_URL}/approve/apr_5e2b1d84`,
    },
    {
      id: 'apr_2f9a6c41',
      kind: 'deploy_app',
      status: 'approved',
      agent_name: 'Antigravity',
      agent_client: 'antigravity-mcp/2.1.0',
      owner_email: 'ops@linearflow.ai',
      workspace_name: 'linearflow-ops',
      project_slug: 'support-triage-ui',
      summary: 'Deploy Support Triage Console v2 with AI root-cause classification',
      details: {
        framework: 'FastAPI',
        region: 'us-west-2',
        estimated_cost: '$0.00 / mo (Instant Edge Tier)',
        env_keys: ['ANTHROPIC_API_KEY', 'SLACK_BOT_TOKEN', 'ZENDESK_SUBDOMAIN'],
        version: 'v2',
        files_count: 9,
      },
      session_token: 'ag_mcp_triage2f9a6c41cc33',
      created_at: now - 68 * min,
      resolved_at: now - 65 * min,
      resolved_by: 'ops@linearflow.ai',
      approval_url: `${PUBLIC_BASE_URL}/approve/apr_2f9a6c41`,
    },
  ];

  const audit_logs: McpAuditLog[] = [
    {
      id: 'aud_f19a20',
      ts: now - 4 * min,
      method: 'tools/call',
      tool: 'deploy_app',
      agent_name: 'Claude Code',
      project_slug: 'invoice-copilot',
      outcome: 'hitl_required',
      latency_ms: 42,
      summary: 'Staged invoice-copilot v1 — awaiting human approval (apr_9d4e2f1a)',
    },
    {
      id: 'aud_e08b14',
      ts: now - 9 * min,
      method: 'tools/call',
      tool: 'agent_signup',
      agent_name: 'Cursor Agent',
      project_slug: 'growth-experiment-hub',
      outcome: 'hitl_required',
      latency_ms: 28,
      summary: 'Created workspace signup HITL request apr_4c7b8e20 for eng@northstar.io',
    },
    {
      id: 'aud_d47c99',
      ts: now - 14 * min,
      method: 'tools/call',
      tool: 'deploy_app',
      agent_name: 'Claude Code',
      project_slug: 'pulse-analytics',
      outcome: 'ok',
      latency_ms: 340,
      summary: 'Deployed pulse-analytics v3 live to us-west-2 edge in 340ms',
    },
    {
      id: 'aud_c31d82',
      ts: now - 38 * min,
      method: 'tools/call',
      tool: 'deploy_app',
      agent_name: 'Cursor Agent',
      project_slug: 'stripe-quote-agent',
      outcome: 'ok',
      latency_ms: 290,
      summary: 'Deployed stripe-quote-agent v2 live to us-west-2 edge in 290ms',
    },
    {
      id: 'aud_b20e71',
      ts: now - 40 * min,
      method: 'tools/call',
      tool: 'set_environment',
      agent_name: 'Cursor Agent',
      project_slug: 'stripe-quote-agent',
      outcome: 'ok',
      latency_ms: 35,
      summary: 'Mounted 2 encrypted secrets (STRIPE_SECRET_KEY, WEBHOOK_SIGNING_SECRET)',
    },
    {
      id: 'aud_a12f60',
      ts: now - 65 * min,
      method: 'tools/call',
      tool: 'deploy_app',
      agent_name: 'Antigravity',
      project_slug: 'support-triage-ui',
      outcome: 'ok',
      latency_ms: 410,
      summary: 'Deployed support-triage-ui v2 live to us-west-2 edge in 410ms',
    },
  ];

  return {
    approvals,
    apps,
    audit_logs,
    approved_tokens: [
      'ag_mcp_pulse7a1f3c90aa11',
      'ag_mcp_quote5e2b1d84bb22',
      'ag_mcp_triage2f9a6c41cc33',
    ],
    pending_env_updates: {},
    app_env_values: {},
    total_mcp_deploys: 128,
  };
}

// ---------------------------------------------------------------------------
// Redis + In-Process Memory Persistence Layer
// ---------------------------------------------------------------------------

async function loadState(): Promise<InternalHostingState> {
  const redis = await getRedis();
  if (redis) {
    try {
      const raw = await redis.get(REDIS_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as InternalHostingState;
        if (parsed && Array.isArray(parsed.apps) && Array.isArray(parsed.approvals)) {
          parsed.audit_logs = Array.isArray(parsed.audit_logs) ? parsed.audit_logs : [];
          parsed.approved_tokens = Array.isArray(parsed.approved_tokens) ? parsed.approved_tokens : [];
          parsed.pending_env_updates = parsed.pending_env_updates || {};
          parsed.app_env_values = parsed.app_env_values || {};
          parsed.total_mcp_deploys = typeof parsed.total_mcp_deploys === 'number' ? parsed.total_mcp_deploys : 128;
          globalThis.__agHostingState = parsed;
          return parsed;
        }
      }
      const seeded = globalThis.__agHostingState || createSeedState();
      globalThis.__agHostingState = seeded;
      await redis.set(REDIS_STATE_KEY, JSON.stringify(seeded));
      return seeded;
    } catch {
      // Fallback cleanly to in-memory globalThis state
    }
  }

  if (!globalThis.__agHostingState) {
    globalThis.__agHostingState = createSeedState();
  }
  return globalThis.__agHostingState;
}

async function saveState(state: InternalHostingState): Promise<void> {
  if (state.audit_logs.length > 60) {
    state.audit_logs = state.audit_logs.slice(0, 60);
  }
  if (state.approvals.length > 50) {
    state.approvals = state.approvals.slice(0, 50);
  }
  globalThis.__agHostingState = state;

  const redis = await getRedis();
  if (redis) {
    try {
      await redis.set(REDIS_STATE_KEY, JSON.stringify(state));
    } catch {
      // Ignore transient Redis write failure; globalThis holds current state
    }
  }
}

// ---------------------------------------------------------------------------
// Exported Store Operations & MCP Tool Implementations
// ---------------------------------------------------------------------------

export async function getHostingOverview(): Promise<HostingOverview> {
  const state = await loadState();

  const liveApps = state.apps.filter((a) => a.status === 'live');
  const pendingApprovals = state.approvals.filter((r) => r.status === 'pending');

  const avgDeployMs =
    state.apps.length > 0
      ? Math.round(state.apps.reduce((sum, a) => sum + (a.deploy_time_ms || 350), 0) / state.apps.length)
      : 350;

  const sortedApprovals = [...state.approvals].sort((a, b) => {
    if (a.status === 'pending' && b.status !== 'pending') return -1;
    if (a.status !== 'pending' && b.status === 'pending') return 1;
    return b.created_at - a.created_at;
  });

  const sortedApps = [...state.apps].sort((a, b) => b.updated_at - a.updated_at);
  const sortedLogs = [...state.audit_logs].sort((a, b) => b.ts - a.ts);

  return {
    stats: {
      live_apps: liveApps.length,
      pending_approvals: pendingApprovals.length,
      total_mcp_deploys: state.total_mcp_deploys,
      avg_deploy_ms: avgDeployMs,
    },
    approvals: sortedApprovals,
    apps: sortedApps,
    audit_logs: sortedLogs,
  };
}

export async function getApprovalById(id: string): Promise<HitlRequest | null> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;
  const state = await loadState();
  return state.approvals.find((r) => r.id === cleanId) || null;
}

export async function getHostedApp(slug: string): Promise<HostedApp | null> {
  const clean = slugify(slug);
  const raw = String(slug || '').trim().toLowerCase();
  const state = await loadState();
  return state.apps.find((a) => a.slug === raw || a.slug === clean) || null;
}

export async function resolveApproval(
  id: string,
  decision: 'approved' | 'rejected',
  actor?: string
): Promise<{ request: HitlRequest | null; app?: HostedApp | null }> {
  const cleanId = String(id || '').trim();
  const state = await loadState();
  const req = state.approvals.find((r) => r.id === cleanId);
  if (!req) {
    return { request: null, app: null };
  }

  const now = Date.now();
  req.status = decision;
  req.resolved_at = now;
  req.resolved_by = actor?.trim() || req.owner_email || 'human-approver';

  let targetApp = state.apps.find((a) => a.slug === req.project_slug) || null;

  if (decision === 'approved') {
    if (!req.session_token) {
      req.session_token = `ag_mcp_${randomHex(8)}`;
    }
    if (!state.approved_tokens.includes(req.session_token)) {
      state.approved_tokens.push(req.session_token);
    }

    if (targetApp && (req.kind === 'deploy_app' || targetApp.status === 'awaiting_hitl')) {
      targetApp.status = 'live';
      targetApp.updated_at = now;
      if (req.details.version) {
        const verIdx = targetApp.versions.findIndex((v) => v.version === req.details.version);
        if (verIdx > 0) {
          const [ver] = targetApp.versions.splice(verIdx, 1);
          targetApp.versions.unshift(ver);
        }
        targetApp.active_version = targetApp.versions[0]?.version || req.details.version;
      }
    }

    // Also promote any apps staged with the same now-approved session_token
    for (const linkedReq of state.approvals) {
      if (
        linkedReq.id !== req.id &&
        linkedReq.session_token === req.session_token &&
        linkedReq.kind === 'deploy_app' &&
        linkedReq.status === 'pending'
      ) {
        linkedReq.status = 'approved';
        linkedReq.resolved_at = now;
        linkedReq.resolved_by = req.resolved_by;
        const linkedApp = state.apps.find((a) => a.slug === linkedReq.project_slug);
        if (linkedApp && linkedApp.status === 'awaiting_hitl') {
          linkedApp.status = 'live';
          linkedApp.updated_at = now;
          if (!targetApp) {
            targetApp = linkedApp;
          }
        }
      }
    }

    if (req.kind === 'env_update') {
      const pendingVars = state.pending_env_updates[req.id] || {};
      const keys = req.details.env_keys || Object.keys(pendingVars);
      state.app_env_values[req.project_slug] = {
        ...(state.app_env_values[req.project_slug] || {}),
        ...pendingVars,
      };
      if (targetApp) {
        const merged = new Set([...targetApp.env_keys, ...keys]);
        targetApp.env_keys = Array.from(merged);
        targetApp.updated_at = now;
      }
      delete state.pending_env_updates[req.id];
    }
  } else {
    if (req.kind === 'agent_signup' && req.session_token) {
      state.approved_tokens = state.approved_tokens.filter((t) => t !== req.session_token);
    }
    if (req.kind === 'deploy_app' && targetApp && targetApp.status === 'awaiting_hitl') {
      targetApp.status = 'rejected';
      targetApp.updated_at = now;
    }
    if (req.kind === 'env_update') {
      delete state.pending_env_updates[req.id];
    }
  }

  state.audit_logs.unshift({
    id: `aud_${randomHex(3)}`,
    ts: now,
    method: 'hitl/resolve',
    tool: req.kind,
    agent_name: req.agent_name,
    project_slug: req.project_slug,
    outcome: decision === 'approved' ? 'ok' : 'error',
    latency_ms: 19,
    summary: `Human ${decision} ${req.kind} (${req.id}) for ${req.project_slug} by ${req.resolved_by}`,
  });

  await saveState(state);
  return { request: req, app: targetApp };
}

export async function agentSignupTool(args: {
  agent_name: string;
  owner_email: string;
  workspace_name?: string;
  project_slug?: string;
}): Promise<{ request: HitlRequest; session_token: string }> {
  const state = await loadState();
  const now = Date.now();

  const agentName = String(args.agent_name || 'Autonomous Agent').trim() || 'Autonomous Agent';
  const ownerEmail = String(args.owner_email || 'founder@team.dev').trim() || 'founder@team.dev';
  const emailDomainPrefix = ownerEmail.split('@')[1]?.split('.')[0] || 'agent';
  const workspaceName =
    String(args.workspace_name || '').trim() || `${slugify(emailDomainPrefix)}-prod`;
  const projectSlug = slugify(args.project_slug || `${emailDomainPrefix}-app`);

  const id = `apr_${randomHex(4)}`;
  const sessionToken = `ag_mcp_${randomHex(8)}`;

  const request: HitlRequest = {
    id,
    kind: 'agent_signup',
    status: 'pending',
    agent_name: agentName,
    agent_client: inferAgentClient(agentName),
    owner_email: ownerEmail,
    workspace_name: workspaceName,
    project_slug: projectSlug,
    summary: `${agentName} requests account & MCP deploy permissions for workspace "${workspaceName}" (${ownerEmail})`,
    details: {
      region: 'us-west-2',
      estimated_cost: '$0.00 / mo (Instant Edge Tier)',
    },
    session_token: sessionToken,
    created_at: now,
    approval_url: `${PUBLIC_BASE_URL}/approve/${id}`,
  };

  state.approvals.unshift(request);
  await saveState(state);

  return { request, session_token: sessionToken };
}

export async function checkApprovalTool(args: {
  approval_id?: string;
  session_token?: string;
}): Promise<{ status: HitlStatus; request: HitlRequest | null; api_token?: string }> {
  const state = await loadState();
  const approvalId = args.approval_id?.trim();
  const sessionToken = args.session_token?.trim();

  let matched: HitlRequest | null = null;
  if (approvalId) {
    matched = state.approvals.find((r) => r.id === approvalId) || null;
  }
  if (!matched && sessionToken) {
    matched = state.approvals.find((r) => r.session_token === sessionToken) || null;
  }

  if (matched) {
    return {
      status: matched.status,
      request: matched,
      ...(matched.status === 'approved' && matched.session_token
        ? { api_token: matched.session_token }
        : {}),
    };
  }

  if (sessionToken && state.approved_tokens.includes(sessionToken)) {
    return {
      status: 'approved',
      request: null,
      api_token: sessionToken,
    };
  }

  return {
    status: 'pending',
    request: null,
  };
}

export async function deployAppTool(args: {
  project_slug: string;
  app_name?: string;
  framework?: string;
  summary?: string;
  html?: string;
  agent_name?: string;
  owner_email?: string;
  session_token?: string;
  require_hitl?: boolean;
}): Promise<{ status: 'live' | 'pending_hitl'; app: HostedApp; approval?: HitlRequest }> {
  const state = await loadState();
  const now = Date.now();

  const slug = slugify(args.project_slug || args.app_name || 'agent-app');
  const existing = state.apps.find((a) => a.slug === slug) || null;

  const appName = args.app_name?.trim() || existing?.name || titleFromSlug(slug);
  const framework = args.framework?.trim() || existing?.framework || 'Next.js';
  const agentName = args.agent_name?.trim() || existing?.agent_name || 'Claude Code';
  const ownerEmail = args.owner_email?.trim() || existing?.owner_email || 'founder@acme.dev';
  const nextVerNum = existing ? existing.versions.length + 1 : 1;
  const version = `v${nextVerNum}`;
  const summary =
    args.summary?.trim() ||
    `Autonomous ${framework} deployment (${version}) shipped by ${agentName}`;

  const rawHtml = typeof args.html === 'string' ? args.html.trim() : '';
  const hasFullHtmlDoc =
    /<(!doctype|html)\b/i.test(rawHtml) || (rawHtml.length >= 140 && /<[a-z][\s\S]*>/i.test(rawHtml));
  const hasHtmlFragment = !hasFullHtmlDoc && rawHtml.length > 0 && /<[a-z][\s\S]*>/i.test(rawHtml);

  const finalHtml = hasFullHtmlDoc
    ? rawHtml
    : buildGeneratedAppHtml({
        slug,
        name: appName,
        framework,
        agentName,
        version,
        summary,
        snippetHtml: hasHtmlFragment ? rawHtml : undefined,
      });

  const token = args.session_token?.trim();
  const tokenIsApproved = Boolean(token && state.approved_tokens.includes(token));

  // Default require_hitl is true for unapproved/missing tokens.
  // Once a session_token has been approved, fast deploys go straight to live unless require_hitl: true is explicitly requested.
  const needsHitl = tokenIsApproved ? args.require_hitl === true : true;

  const deployTimeMs = 240 + ((slug.length * 17 + nextVerNum * 29) % 210); // < 500ms instant edge deploy

  const newVersionEntry = {
    version,
    deployed_at: now,
    agent_name: agentName,
    summary,
    html: finalHtml,
  };

  let app: HostedApp;
  if (existing) {
    existing.name = appName;
    existing.framework = framework;
    existing.agent_name = agentName;
    existing.owner_email = ownerEmail;
    existing.deploy_time_ms = deployTimeMs;
    existing.updated_at = now;
    existing.versions.unshift(newVersionEntry);
    existing.active_version = version;
    existing.status = needsHitl ? 'awaiting_hitl' : 'live';
    existing.live_url = `${PUBLIC_BASE_URL}/apps/${slug}`;
    app = existing;
  } else {
    app = {
      slug,
      name: appName,
      framework,
      status: needsHitl ? 'awaiting_hitl' : 'live',
      live_url: `${PUBLIC_BASE_URL}/apps/${slug}`,
      agent_name: agentName,
      owner_email: ownerEmail,
      region: 'us-west-2',
      active_version: version,
      deploy_time_ms: deployTimeMs,
      env_keys: Object.keys(state.app_env_values[slug] || {}),
      updated_at: now,
      created_at: now,
      versions: [newVersionEntry],
    };
    state.apps.unshift(app);
  }

  state.total_mcp_deploys += 1;

  let approval: HitlRequest | undefined;
  if (needsHitl) {
    const approvalId = `apr_${randomHex(4)}`;
    const approvalSessionToken = token || `ag_mcp_${randomHex(8)}`;
    const emailDomain = ownerEmail.split('@')[1]?.split('.')[0] || 'cloud';
    approval = {
      id: approvalId,
      kind: 'deploy_app',
      status: 'pending',
      agent_name: agentName,
      agent_client: inferAgentClient(agentName),
      owner_email: ownerEmail,
      workspace_name: `${slugify(emailDomain)}-prod`,
      project_slug: slug,
      summary: `Deploy ${appName} (${version} • ${framework}) to ${PUBLIC_BASE_URL}/apps/${slug}`,
      details: {
        framework,
        region: 'us-west-2',
        estimated_cost: '$0.00 / mo (Instant Edge Tier)',
        env_keys: app.env_keys,
        version,
        files_count: hasFullHtmlDoc ? 1 : 8,
      },
      session_token: approvalSessionToken,
      created_at: now,
      approval_url: `${PUBLIC_BASE_URL}/approve/${approvalId}`,
    };
    state.approvals.unshift(approval);
  }

  await saveState(state);

  return {
    status: needsHitl ? 'pending_hitl' : 'live',
    app,
    ...(approval ? { approval } : {}),
  };
}

export async function setEnvironmentTool(args: {
  project_slug: string;
  env_vars: Record<string, string>;
  agent_name?: string;
  require_hitl?: boolean;
  session_token?: string;
}): Promise<{ status: 'applied' | 'pending_hitl'; env_keys: string[]; approval?: HitlRequest }> {
  const state = await loadState();
  const now = Date.now();
  const slug = slugify(args.project_slug);
  const agentName = args.agent_name?.trim() || 'Claude Code';
  const envVars = args.env_vars && typeof args.env_vars === 'object' ? args.env_vars : {};
  const envKeys = Object.keys(envVars)
    .map((k) => k.trim())
    .filter(Boolean);

  const app = state.apps.find((a) => a.slug === slug) || null;
  const token = args.session_token?.trim();
  const tokenIsApproved = Boolean(token && state.approved_tokens.includes(token));
  const needsHitl = args.require_hitl === false && tokenIsApproved ? false : args.require_hitl ?? true;

  if (!needsHitl) {
    state.app_env_values[slug] = {
      ...(state.app_env_values[slug] || {}),
      ...envVars,
    };
    if (app) {
      app.env_keys = Array.from(new Set([...app.env_keys, ...envKeys]));
      app.updated_at = now;
    }
    await saveState(state);
    return { status: 'applied', env_keys: envKeys };
  }

  const approvalId = `apr_${randomHex(4)}`;
  const ownerEmail = app?.owner_email || 'founder@acme.dev';
  const approval: HitlRequest = {
    id: approvalId,
    kind: 'env_update',
    status: 'pending',
    agent_name: agentName,
    agent_client: inferAgentClient(agentName),
    owner_email: ownerEmail,
    workspace_name: `${slug}-prod`,
    project_slug: slug,
    summary: `${agentName} wants to update ${envKeys.length} environment secret(s) on "${slug}": ${envKeys.join(', ') || '(none)'}`,
    details: {
      region: app?.region || 'us-west-2',
      env_keys: envKeys,
    },
    session_token: token || `ag_mcp_${randomHex(8)}`,
    created_at: now,
    approval_url: `${PUBLIC_BASE_URL}/approve/${approvalId}`,
  };

  state.pending_env_updates[approvalId] = envVars;
  state.approvals.unshift(approval);
  await saveState(state);

  return {
    status: 'pending_hitl',
    env_keys: envKeys,
    approval,
  };
}

export async function rollbackAppTool(args: {
  project_slug: string;
  target_version?: string;
  agent_name?: string;
}): Promise<{ ok: boolean; app: HostedApp | null; message: string }> {
  const state = await loadState();
  const slug = slugify(args.project_slug);
  const app = state.apps.find((a) => a.slug === slug) || null;

  if (!app) {
    return {
      ok: false,
      app: null,
      message: `Hosted app "${slug}" was not found.`,
    };
  }

  if (app.versions.length < 2 && (!args.target_version || args.target_version === app.active_version)) {
    return {
      ok: false,
      app,
      message: `App "${slug}" only has ${app.active_version}; no previous version available to roll back to.`,
    };
  }

  const requestedVersion = args.target_version?.trim();
  const targetIdx = requestedVersion
    ? app.versions.findIndex((v) => v.version === requestedVersion)
    : 1;

  if (targetIdx < 0 || targetIdx >= app.versions.length) {
    return {
      ok: false,
      app,
      message: `Target version "${requestedVersion || 'previous'}" was not found on "${slug}".`,
    };
  }

  const [targetEntry] = app.versions.splice(targetIdx, 1);
  app.versions.unshift(targetEntry);
  app.active_version = targetEntry.version;
  app.status = 'live';
  app.updated_at = Date.now();

  await saveState(state);

  return {
    ok: true,
    app,
    message: `Instant rollback complete: ${app.slug} is now serving ${targetEntry.version} at ${app.live_url}.`,
  };
}

export async function getAppLogsTool(args: {
  project_slug: string;
}): Promise<{ slug: string; logs: string[] }> {
  const state = await loadState();
  const slug = slugify(args.project_slug);
  const app = state.apps.find((a) => a.slug === slug) || null;

  if (!app) {
    return {
      slug,
      logs: [`[${new Date().toISOString()}] WARN edge-router: No deployment registered for /apps/${slug}`],
    };
  }

  const lines: string[] = [];
  for (const ver of [...app.versions].reverse()) {
    const iso = new Date(ver.deployed_at).toISOString();
    lines.push(`[${iso}] INFO mcp-builder: Received bundle ${ver.version} from ${ver.agent_name} (${app.framework})`);
    lines.push(`[${iso}] INFO edge-runtime(us-west-2): Cold-boot snapshot hydrated in ${app.deploy_time_ms}ms — "${ver.summary}"`);
  }

  if (app.env_keys.length > 0) {
    lines.push(
      `[${new Date(app.updated_at).toISOString()}] INFO vault-kms: Mounted ${app.env_keys.length} encrypted env key(s): ${app.env_keys.join(', ')}`
    );
  }

  const matchingAudits = state.audit_logs
    .filter((l) => l.project_slug === slug)
    .slice(0, 8)
    .reverse();

  for (const aud of matchingAudits) {
    lines.push(
      `[${new Date(aud.ts).toISOString()}] AUDIT ${aud.method}${aud.tool ? `(${aud.tool})` : ''} [${aud.outcome.toUpperCase()}] ${aud.summary} (${aud.latency_ms}ms)`
    );
  }

  lines.push(
    `[${new Date().toISOString()}] READY edge-ingress: Status=${app.status.toUpperCase()} ActiveVersion=${app.active_version} URL=${app.live_url}`
  );

  return { slug, logs: lines };
}

export async function recordMcpAudit(entry: Omit<McpAuditLog, 'id' | 'ts'>): Promise<void> {
  const state = await loadState();
  state.audit_logs.unshift({
    id: `aud_${randomHex(3)}`,
    ts: Date.now(),
    ...entry,
  });
  await saveState(state);
}
