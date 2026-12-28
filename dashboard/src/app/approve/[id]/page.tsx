'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { BrandMark } from '@/components/Navbar';
import {
  formatRelativeTime,
  getRequestActionLabel,
  getRequestId,
  getRequestSlug,
  getRequestToolBadge,
  type HitlRequest,
  type HostingOverviewResponse,
} from '@/components/LiveMcpDemo';

export default function MagicHitlApprovePage() {
  const params = useParams<{ id: string }>();
  const approvalId = decodeURIComponent(String(params?.id || ''));

  const [request, setRequest] = useState<HitlRequest | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadApproval = useCallback(async () => {
    if (!approvalId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/hosting/overview?approval_id=${encodeURIComponent(approvalId)}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const data = (await res.json()) as HostingOverviewResponse;
        const matched =
          data.approval ||
          data.approvals?.find((item) => getRequestId(item) === approvalId) ||
          null;
        setRequest(matched);
      }
    } catch {
      setErrorText('Unable to load approval request details.');
    } finally {
      setLoading(false);
    }
  }, [approvalId]);

  useEffect(() => {
    loadApproval();
  }, [loadApproval]);

  const handleDecision = async (decision: 'approved' | 'rejected') => {
    if (!approvalId) return;
    setSubmitting(true);
    setErrorText(null);

    try {
      const res = await fetch('/api/hosting/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approval_id: approvalId,
          decision,
          actor: 'magic-link-owner',
        }),
      });
      const data = await res.json();
      if (!res.ok || data?.error) {
        throw new Error(data?.error || 'Could not process approval decision.');
      }

      if (data?.request) {
        setRequest(data.request as HitlRequest);
      } else {
        await loadApproval();
      }
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : 'Network error submitting decision.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const slug = request ? getRequestSlug(request) : '';
  const status = request?.status || 'pending';

  return (
    <div className="bg-top-spotlight flex min-h-screen flex-col bg-[#09090B] text-zinc-100">
      {/* Minimal Header */}
      <header className="border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="focus:outline-none">
            <BrandMark showTag />
          </Link>

          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition-colors hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>HITL Console</span>
          </Link>
        </div>
      </header>

      {/* Centered Approval Card */}
      <main className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="surface-card w-full max-w-lg rounded-2xl p-6 sm:p-8">
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-zinc-400">
              <ShieldCheck className="h-4 w-4 text-zinc-300" />
              <span>Human-in-the-Loop Security Gate</span>
            </div>

            {!loading && request && (
              <>
                {status === 'pending' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-400/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-amber-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                    Pending Approval
                  </span>
                ) : status === 'approved' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-emerald-400">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    Approved
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900 px-2.5 py-0.5 font-mono text-[11px] text-zinc-400">
                    Denied
                  </span>
                )}
              </>
            )}
          </div>

          {loading ? (
            <div className="py-12 text-center text-xs text-zinc-400">
              Verifying approval request <code className="font-mono">{approvalId}</code>...
            </div>
          ) : !request ? (
            <div className="mt-6 space-y-4">
              <h1 className="text-lg font-semibold tracking-tight text-white">
                Approval request not found
              </h1>
              <p className="text-xs leading-relaxed text-zinc-400">
                The approval ID <code className="font-mono text-zinc-200">{approvalId}</code>{' '}
                may have expired or does not exist in this workspace.
              </p>
              <Link
                href="/dashboard"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-white px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
              >
                <span>Go to HITL Console</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          ) : (
            <div className="mt-5">
              <h1 className="text-xl font-semibold tracking-tight text-white">
                {getRequestActionLabel(request)}
              </h1>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                {request.summary ||
                  request.description ||
                  `${request.agent_name} requested authorization over MCP JSON-RPC.`}
              </p>

              {/* Spec Table */}
              <dl className="mt-5 divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#09090B] px-4 text-xs">
                <div className="flex items-center justify-between py-3">
                  <dt className="text-zinc-500">Request ID</dt>
                  <dd className="font-mono text-[11.5px] text-zinc-300">
                    {getRequestId(request)}
                  </dd>
                </div>

                <div className="flex items-center justify-between py-3">
                  <dt className="text-zinc-500">Coding Agent</dt>
                  <dd className="font-medium text-white">{request.agent_name}</dd>
                </div>

                <div className="flex items-center justify-between py-3">
                  <dt className="text-zinc-500">MCP Tool</dt>
                  <dd className="rounded border border-white/[0.08] bg-[#111113] px-2 py-0.5 font-mono text-[11px] text-zinc-200">
                    {getRequestToolBadge(request)}
                  </dd>
                </div>

                {slug && (
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500">Target Route</dt>
                    <dd className="font-mono text-[11.5px] text-white">
                      agendetect.com/apps/{slug}
                    </dd>
                  </div>
                )}

                {(request.details?.framework || request.framework) && (
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500">Framework</dt>
                    <dd className="text-zinc-300">
                      {request.details?.framework || request.framework}
                    </dd>
                  </div>
                )}

                {request.details?.estimated_cost && (
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500">Estimated Cost</dt>
                    <dd className="text-zinc-300">{request.details.estimated_cost}</dd>
                  </div>
                )}

                {request.owner_email && (
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500">Workspace Owner</dt>
                    <dd className="text-zinc-300">{request.owner_email}</dd>
                  </div>
                )}

                <div className="flex items-center justify-between py-3">
                  <dt className="text-zinc-500">Requested</dt>
                  <dd className="text-zinc-400">
                    {formatRelativeTime(request.created_at ?? request.ts_ms)}
                  </dd>
                </div>
              </dl>

              {errorText && (
                <div className="mt-4 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {errorText}
                </div>
              )}

              {/* DECISION ACTIONS OR RESOLVED STATE */}
              {status === 'pending' ? (
                <div className="mt-6 space-y-3">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => handleDecision('approved')}
                      disabled={submitting}
                      className="flex-1 rounded-lg bg-white px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-60"
                    >
                      {submitting ? 'Authorizing...' : 'Approve Request'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDecision('rejected')}
                      disabled={submitting}
                      className="rounded-lg border border-white/10 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800 disabled:opacity-60"
                    >
                      Deny Request
                    </button>
                  </div>
                  <div className="flex items-center justify-center gap-1.5 text-[11px] text-zinc-500">
                    <Clock className="h-3 w-3" />
                    <span>
                      Agent execution remains paused until you approve or deny.
                    </span>
                  </div>
                </div>
              ) : status === 'approved' ? (
                <div className="mt-6 space-y-3">
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.06] px-3.5 py-2.5 text-xs text-emerald-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>
                      Request approved. Agent session unlocked and production resources
                      provisioned.
                    </span>
                  </div>

                  {slug && (
                    <a
                      href={`/apps/${encodeURIComponent(slug)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex w-full items-center justify-center gap-2 rounded-lg bg-white px-4 py-2.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
                    >
                      <span>Open Live Deployed App</span>
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </a>
                  )}

                  <Link
                    href="/dashboard"
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
                  >
                    <span>View in HITL Console</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              ) : (
                <div className="mt-6 space-y-3">
                  <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-zinc-900/70 px-3.5 py-2.5 text-xs text-zinc-300">
                    <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                    <span>
                      Request denied. No infrastructure or secrets were modified.
                    </span>
                  </div>

                  <Link
                    href="/dashboard"
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/20 hover:bg-zinc-800"
                  >
                    <span>Return to HITL Console</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
