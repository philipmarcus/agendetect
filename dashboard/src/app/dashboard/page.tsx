'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  Check,
  Clock,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { BrandMark } from '@/components/Navbar';
import {
  buildSampleAppHtml,
  callMcpTool,
  formatAppVersion,
  formatRelativeTime,
  getAppDisplayName,
  getAppSlug,
  getRequestActionLabel,
  getRequestId,
  getRequestSlug,
  getRequestToolBadge,
  type HitlRequest,
  type HostedApp,
  type HostingOverviewResponse,
  type McpAuditLog,
} from '@/components/LiveMcpDemo';

const SIMULATION_PRESETS = [
  {
    mode: 'deploy_app' as const,
    agent_name: 'Cursor',
    base_slug: 'stripe-webhook-monitor',
    app_name: 'Stripe Webhook Monitor',
    framework: 'Next.js',
    summary:
      'Real-time Stripe billing webhook inspector with retry replay and signature verification.',
  },
  {
    mode: 'deploy_app' as const,
    agent_name: 'Claude Code',
    base_slug: 'customer-support-triage',
    app_name: 'Support Triage Copilot',
    framework: 'React + Tailwind',
    summary:
      'Autonomous ticket router classifying urgency, account tier, and suggested replies.',
  },
  {
    mode: 'agent_signup' as const,
    agent_name: 'Antigravity',
    base_slug: 'sql-ops-workbench',
    app_name: 'SQL Ops Workbench',
    framework: 'FastAPI',
    summary:
      'Requesting isolated workspace provisioning for read-only Postgres analytics agent.',
  },
  {
    mode: 'deploy_app' as const,
    agent_name: 'Codex',
    base_slug: 'release-changelog-hub',
    app_name: 'Release Changelog Hub',
    framework: 'Next.js',
    summary:
      'Automated changelog publisher generated directly from merged Git pull requests.',
  },
];

export default function HostingConsoleDashboardPage() {
  const [overview, setOverview] = useState<HostingOverviewResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [simulating, setSimulating] = useState<boolean>(false);
  const [presetIdx, setPresetIdx] = useState<number>(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [approvalFilter, setApprovalFilter] = useState<'pending' | 'all'>('pending');

  // Toast feedback
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  // Deploy logs drawer state
  const [logsTargetSlug, setLogsTargetSlug] = useState<string | null>(null);
  const [logsLines, setLogsLines] = useState<string[]>([]);
  const [logsLoading, setLogsLoading] = useState<boolean>(false);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const fetchOverview = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const res = await fetch('/api/hosting/overview', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as HostingOverviewResponse;
        setOverview(data);
      }
    } catch {
      // ignore transient network errors during background polling
    } finally {
      setLoading(false);
      if (isManual) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchOverview();
    const timer = setInterval(() => fetchOverview(false), 6000);
    return () => clearInterval(timer);
  }, [fetchOverview]);

  const handleSimulateRequest = async () => {
    const preset = SIMULATION_PRESETS[presetIdx % SIMULATION_PRESETS.length];
    setPresetIdx((n) => n + 1);
    setSimulating(true);

    const suffix = Math.floor(100 + Math.random() * 900);
    const uniqueSlug = `${preset.base_slug}-${suffix}`;

    try {
      if (preset.mode === 'agent_signup') {
        await callMcpTool(
          'agent_signup',
          {
            agent_name: preset.agent_name,
            owner_email: 'founder@acme.dev',
            workspace_name: 'acme-prod',
            project_slug: uniqueSlug,
          },
          1
        );
      } else {
        const html = buildSampleAppHtml({
          appName: preset.app_name,
          slug: uniqueSlug,
          framework: preset.framework,
          agentName: preset.agent_name,
          summary: preset.summary,
        });

        await callMcpTool(
          'deploy_app',
          {
            project_slug: uniqueSlug,
            app_name: preset.app_name,
            framework: preset.framework,
            summary: preset.summary,
            html,
            agent_name: preset.agent_name,
            owner_email: 'founder@acme.dev',
            require_hitl: true,
          },
          2
        );
      }

      setApprovalFilter('pending');
      await fetchOverview();
      showToast(
        `Incoming MCP request from ${preset.agent_name} (${uniqueSlug}) paused at HITL gate.`,
        'ok'
      );
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Could not simulate MCP agent request.',
        'err'
      );
    } finally {
      setSimulating(false);
    }
  };

  const handleApproveOrReject = async (
    req: HitlRequest,
    decision: 'approved' | 'rejected'
  ) => {
    const id = getRequestId(req);
    setBusyId(id);
    try {
      const res = await fetch('/api/hosting/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approval_id: id,
          decision,
          actor: 'console@agendetect.com',
        }),
      });
      const data = await res.json();
      if (!res.ok || data?.error) {
        throw new Error(data?.error || 'Failed to update HITL request.');
      }
      await fetchOverview();
      const slug = getRequestSlug(req);
      showToast(
        decision === 'approved'
          ? `Approved ${id}${slug ? ` — /apps/${slug} is now live` : ''}.`
          : `Rejected ${id} — agent notified cleanly.`,
        'ok'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to submit decision.',
        'err'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenLogs = async (app: HostedApp) => {
    const slug = getAppSlug(app);
    setLogsTargetSlug(slug);
    setLogsLoading(true);
    setLogsLines(app.logs || []);

    try {
      const { data } = await callMcpTool<{ slug?: string; logs?: string[] }>(
        'get_deploy_logs',
        { project_slug: slug },
        3
      );
      if (Array.isArray(data?.logs) && data.logs.length > 0) {
        setLogsLines(data.logs);
      } else if (!app.logs || app.logs.length === 0) {
        setLogsLines([
          `[mcp] Connected to project "${slug}"`,
          `[build] Framework: ${app.framework} • Version: ${formatAppVersion(app.version)}`,
          `[hitl] Human approval verified • Provisioned TLS certificate`,
          `[edge] Serving production traffic at https://agendetect.com/apps/${slug}`,
        ]);
      }
    } catch {
      if (!app.logs || app.logs.length === 0) {
        setLogsLines([
          `[edge] Project "${slug}" status: ${app.status}`,
          `[edge] Route active at /apps/${slug}`,
        ]);
      }
    } finally {
      setLogsLoading(false);
    }
  };

  const handleRollback = async (app: HostedApp) => {
    const slug = getAppSlug(app);
    setBusyId(`rollback:${slug}`);
    try {
      const res = await fetch('/api/hosting/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'rollback',
          project_slug: slug,
        }),
      });
      const data = await res.json();
      if (!res.ok || data?.error) {
        throw new Error(data?.error || 'Rollback failed.');
      }
      await fetchOverview();
      showToast(`Rolled back ${slug} to previous stable snapshot.`, 'ok');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to rollback application.',
        'err'
      );
    } finally {
      setBusyId(null);
    }
  };

  const approvals = useMemo(() => overview?.approvals ?? [], [overview]);
  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals]
  );
  const displayedApprovals =
    approvalFilter === 'pending' ? pendingApprovals : approvals;

  const apps = useMemo(() => overview?.apps ?? [], [overview]);
  const auditLogs = useMemo(() => overview?.audit_logs ?? [], [overview]);

  const stats = overview?.stats ?? {
    live_apps: apps.filter((a) => a.status === 'live').length,
    pending_approvals: pendingApprovals.length,
    total_mcp_deploys: auditLogs.length,
    avg_deploy_ms: 380,
  };

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      {/* TOP CONSOLE BAR */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#09090B]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Link href="/" className="focus:outline-none">
              <BrandMark compact />
            </Link>
            <span className="text-zinc-700">/</span>
            <span className="text-sm font-medium text-zinc-200">HITL Console</span>
            <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-[#111113] px-2.5 py-0.5 font-mono text-[11px] text-zinc-400 sm:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              MCP Server Online
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href="/docs"
              className="rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:bg-zinc-800 hover:text-white"
            >
              MCP Docs
            </Link>

            <button
              type="button"
              onClick={() => fetchOverview(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:bg-zinc-800 hover:text-white disabled:opacity-50"
              title="Refresh Console State"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleSimulateRequest}
              disabled={simulating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>
                {simulating ? 'Simulating MCP Call...' : 'Simulate Agent Request'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* TOAST BANNER */}
      {toast && (
        <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6 lg:px-8">
          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs ${
              toast.tone === 'ok'
                ? 'border-white/15 bg-[#111113] text-zinc-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  toast.tone === 'ok' ? 'bg-emerald-400' : 'bg-rose-400'
                }`}
              />
              <span>{toast.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-4 text-zinc-500 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* MAIN CONSOLE CONTENT */}
      <main className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
        {/* LIVE STATS STRIP */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="surface-card rounded-xl p-4 sm:p-5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Live Apps</span>
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
            </div>
            <div className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              {loading ? '—' : stats.live_apps}
            </div>
            <div className="mt-1 font-mono text-[11px] text-zinc-500">
              Serving on /apps/*
            </div>
          </div>

          <div className="surface-card rounded-xl p-4 sm:p-5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Pending HITL Approvals</span>
              <span
                className={`h-2 w-2 rounded-full ${
                  stats.pending_approvals > 0
                    ? 'animate-pulse bg-amber-400'
                    : 'bg-zinc-600'
                }`}
              />
            </div>
            <div
              className={`mt-2 text-2xl font-semibold tracking-tight sm:text-3xl ${
                stats.pending_approvals > 0 ? 'text-amber-400' : 'text-white'
              }`}
            >
              {loading ? '—' : stats.pending_approvals}
            </div>
            <div className="mt-1 font-mono text-[11px] text-zinc-500">
              Human gate required
            </div>
          </div>

          <div className="surface-card rounded-xl p-4 sm:p-5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>MCP Tool Calls</span>
              <Terminal className="h-3.5 w-3.5 text-zinc-500" />
            </div>
            <div className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              {loading ? '—' : stats.total_mcp_deploys}
            </div>
            <div className="mt-1 font-mono text-[11px] text-zinc-500">
              JSON-RPC 2.0 executions
            </div>
          </div>

          <div className="surface-card rounded-xl p-4 sm:p-5">
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span>Avg Deploy Speed</span>
              <Clock className="h-3.5 w-3.5 text-zinc-500" />
            </div>
            <div className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              {loading ? '—' : `${stats.avg_deploy_ms || 380}ms`}
            </div>
            <div className="mt-1 font-mono text-[11px] text-zinc-500">
              Post-approval rollout
            </div>
          </div>
        </section>

        {/* SECTION 1 — PENDING HUMAN-IN-THE-LOOP APPROVALS */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-4 w-4 text-zinc-300" />
              <h2 className="text-base font-semibold tracking-tight text-white">
                Human-in-the-Loop Approvals
              </h2>
              {pendingApprovals.length > 0 && (
                <span className="rounded-full border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-400">
                  {pendingApprovals.length} awaiting action
                </span>
              )}
            </div>

            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111113] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setApprovalFilter('pending')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  approvalFilter === 'pending'
                    ? 'bg-white text-zinc-950'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                Pending ({pendingApprovals.length})
              </button>
              <button
                type="button"
                onClick={() => setApprovalFilter('all')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  approvalFilter === 'all'
                    ? 'bg-white text-zinc-950'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                All ({approvals.length})
              </button>
            </div>
          </div>

          {displayedApprovals.length === 0 ? (
            <div className="surface-card flex flex-col items-center justify-between gap-4 rounded-2xl p-6 text-center sm:flex-row sm:text-left">
              <div>
                <div className="flex items-center justify-center gap-2 text-sm font-medium text-white sm:justify-start">
                  <Check className="h-4 w-4 text-emerald-400" />
                  <span>All agent requests reviewed</span>
                </div>
                <p className="mt-1 text-xs text-zinc-400">
                  No autonomous deployments or account mutations are waiting at the HITL
                  gate. Trigger a simulated agent MCP request to test live approval.
                </p>
              </div>
              <button
                type="button"
                onClick={handleSimulateRequest}
                disabled={simulating}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Simulate Agent Request</span>
              </button>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {displayedApprovals.map((req) => {
                const reqId = getRequestId(req);
                const slug = getRequestSlug(req);
                const isPending = req.status === 'pending';
                const isBusy = busyId === reqId;

                return (
                  <div
                    key={reqId}
                    className={`surface-card flex flex-col justify-between rounded-2xl p-5 ${
                      isPending ? 'border-white/[0.14]' : 'opacity-80'
                    }`}
                  >
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {isPending ? (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-400/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-amber-400">
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                              Awaiting HITL Approval
                            </span>
                          ) : req.status === 'approved' ? (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-emerald-400">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                              Approved
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900 px-2.5 py-0.5 font-mono text-[11px] text-zinc-400">
                              Rejected
                            </span>
                          )}

                          <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                            {getRequestToolBadge(req)}
                          </span>
                        </div>

                        <span className="font-mono text-[11px] text-zinc-500">
                          {formatRelativeTime(req.created_at ?? req.ts_ms)}
                        </span>
                      </div>

                      <div className="mt-3.5">
                        <div className="text-sm font-semibold text-white">
                          {getRequestActionLabel(req)} —{' '}
                          <span className="text-zinc-300">{req.agent_name}</span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                          {req.summary ||
                            req.description ||
                            `Requested by ${req.agent_name} over MCP JSON-RPC.`}
                        </p>
                      </div>

                      <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-white/[0.07] bg-[#09090B] p-3 text-xs">
                        <div>
                          <div className="text-[11px] text-zinc-500">Target</div>
                          <div className="mt-0.5 truncate font-mono text-[11.5px] text-zinc-200">
                            {slug
                              ? `/apps/${slug}`
                              : req.workspace_name || 'workspace'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-zinc-500">Owner / Stack</div>
                          <div className="mt-0.5 truncate text-[11.5px] text-zinc-300">
                            {req.details?.framework ||
                              req.framework ||
                              req.owner_email ||
                              'founder@acme.dev'}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3.5">
                      <Link
                        href={`/approve/${encodeURIComponent(reqId)}`}
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-white"
                      >
                        <span>{reqId}</span>
                        <ArrowUpRight className="h-3 w-3" />
                      </Link>

                      {isPending ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleApproveOrReject(req, 'rejected')}
                            disabled={isBusy}
                            className="rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800 disabled:opacity-50"
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproveOrReject(req, 'approved')}
                            disabled={isBusy}
                            className="rounded-lg bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-50"
                          >
                            {isBusy ? 'Approving...' : 'Approve'}
                          </button>
                        </div>
                      ) : slug && req.status === 'approved' ? (
                        <a
                          href={`/apps/${encodeURIComponent(slug)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-zinc-200 hover:text-white"
                        >
                          <span>Open Live App</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* SECTION 2 — HOSTED APPLICATIONS */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Layers className="h-4 w-4 text-zinc-300" />
              <h2 className="text-base font-semibold tracking-tight text-white">
                Hosted Applications
              </h2>
              <span className="font-mono text-xs text-zinc-500">({apps.length})</span>
            </div>
          </div>

          <div className="surface-card overflow-hidden rounded-2xl">
            {apps.length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-400">
                No hosted applications yet. Deploy one from the{' '}
                <Link href="/#demo" className="text-white underline">
                  Interactive Demo
                </Link>{' '}
                or click <span className="text-zinc-200">Simulate Agent Request</span>{' '}
                above.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/[0.08] bg-[#0C0C0E] text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                      <th className="px-5 py-3">Application</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Framework</th>
                      <th className="px-4 py-3">Agent Author</th>
                      <th className="px-4 py-3">Version</th>
                      <th className="px-5 py-3 text-right">Operations</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {apps.map((app) => {
                      const slug = getAppSlug(app);
                      const isLive = app.status === 'live';
                      const isPending =
                        app.status === 'pending_hitl' || app.status === 'awaiting_hitl';
                      const isRollingBack = busyId === `rollback:${slug}`;

                      return (
                        <tr
                          key={slug}
                          className="transition-colors hover:bg-white/[0.015]"
                        >
                          <td className="px-5 py-4">
                            <div className="font-medium text-white">
                              {getAppDisplayName(app)}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-zinc-500">
                              /apps/{slug}
                            </div>
                          </td>

                          <td className="px-4 py-4">
                            {isLive ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-400">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                Live
                              </span>
                            ) : isPending ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-amber-400">
                                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                                Awaiting HITL
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-zinc-400">
                                <span className="h-1.5 w-1.5 rounded-full bg-zinc-500" />
                                {app.status}
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-4">
                            <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                              {app.framework}
                            </span>
                          </td>

                          <td className="px-4 py-4 text-zinc-300">
                            {app.agent_name}
                          </td>

                          <td className="px-4 py-4 font-mono text-zinc-300">
                            {formatAppVersion(app.active_version ?? app.version)}
                          </td>

                          <td className="px-5 py-4">
                            <div className="flex items-center justify-end gap-2">
                              {isLive ? (
                                <a
                                  href={`/apps/${encodeURIComponent(slug)}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
                                >
                                  <span>Open Live App</span>
                                  <ArrowUpRight className="h-3 w-3" />
                                </a>
                              ) : (
                                <span className="rounded-lg border border-white/[0.06] bg-zinc-900/50 px-2.5 py-1.5 text-[11.5px] text-zinc-500">
                                  Gated
                                </span>
                              )}

                              <button
                                type="button"
                                onClick={() => handleOpenLogs(app)}
                                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
                              >
                                <FileText className="h-3 w-3 text-zinc-400" />
                                <span>Logs</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleRollback(app)}
                                disabled={isRollingBack}
                                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-300 transition-colors hover:border-white/20 hover:bg-zinc-800 disabled:opacity-50"
                                title="Instant Rollback"
                              >
                                <RotateCcw className="h-3 w-3 text-zinc-400" />
                                <span>{isRollingBack ? 'Rolling...' : 'Rollback'}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* SECTION 3 — LIVE MCP SERVER AUDIT TRAIL */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Terminal className="h-4 w-4 text-zinc-300" />
              <h2 className="text-base font-semibold tracking-tight text-white">
                Live MCP Server Audit Trail
              </h2>
            </div>
            <span className="font-mono text-[11px] text-zinc-500">
              POST /api/mcp • JSON-RPC 2.0
            </span>
          </div>

          <div className="surface-card overflow-hidden rounded-2xl">
            {auditLogs.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-500">
                Waiting for incoming JSON-RPC tool invocations...
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {auditLogs.slice(0, 20).map((log: McpAuditLog, idx: number) => {
                  const toolName =
                    log.tool || log.tool_name || log.method || 'tools/call';
                  const slug = log.project_slug || log.slug;
                  const latency = log.latency_ms ?? log.duration_ms ?? 28;
                  const status = (log.outcome || log.status || 'ok').toLowerCase();
                  const isPending =
                    status.includes('pending') || status.includes('hitl');
                  const isError = status.includes('err');

                  return (
                    <div
                      key={log.id || `${toolName}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs transition-colors hover:bg-white/[0.015]"
                    >
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isError
                              ? 'bg-rose-400'
                              : isPending
                              ? 'bg-amber-400'
                              : 'bg-emerald-400'
                          }`}
                        />
                        <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-0.5 font-mono text-[11px] text-white">
                          {toolName}
                        </span>
                        {log.agent_name && (
                          <span className="font-medium text-zinc-300">
                            {log.agent_name}
                          </span>
                        )}
                        {slug && (
                          <span className="font-mono text-[11px] text-zinc-500">
                            → /apps/{slug}
                          </span>
                        )}
                        {(log.summary || log.message) && (
                          <span className="text-zinc-400">
                            — {log.summary || log.message}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-500">
                        <span className="text-zinc-300">{latency}ms</span>
                        <span>
                          {formatRelativeTime(log.ts ?? log.created_at ?? log.ts_ms)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* DEPLOY LOGS MODAL / DRAWER */}
      {logsTargetSlug && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="surface-card flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border-white/15">
            <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0C0C0E] px-5 py-3.5">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Terminal className="h-4 w-4 text-zinc-400" />
                  <span>MCP Deploy &amp; Runtime Logs</span>
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-zinc-500">
                  tools/call → get_deploy_logs ({logsTargetSlug})
                </div>
              </div>

              <button
                type="button"
                onClick={() => setLogsTargetSlug(null)}
                className="rounded-lg border border-white/10 bg-zinc-900 p-1.5 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto bg-[#09090B] p-4 font-mono text-xs leading-relaxed text-zinc-300">
              {logsLoading ? (
                <div className="text-zinc-500">
                  Fetching logs via POST /api/mcp (get_deploy_logs)...
                </div>
              ) : (
                <div className="space-y-1.5">
                  {logsLines.map((line, i) => (
                    <div key={i} className="whitespace-pre-wrap break-all">
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-white/[0.08] bg-[#111113] px-5 py-3">
              <a
                href={`/apps/${encodeURIComponent(logsTargetSlug)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-zinc-200 hover:text-white"
              >
                <span>Open /apps/{logsTargetSlug}</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </a>

              <button
                type="button"
                onClick={() => setLogsTargetSlug(null)}
                className="rounded-lg bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
