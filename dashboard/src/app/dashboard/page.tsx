'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  Bot,
  BrainCircuit,
  CheckCircle2,
  Cpu,
  Crosshair,
  ExternalLink,
  Eye,
  Filter,
  Globe,
  KeyRound,
  Lock,
  LockOpen,
  Network,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import { BrandMark } from '@/components/Navbar';
import {
  SubgraphExplorer,
  type ExternalGraphFocus,
} from '@/components/SubgraphExplorer';
import { CodeBlock } from '@/components/CodeBlock';
import type {
  ActiveCluster,
  AgentKeyPublic,
  GovernanceAction,
  MinuteBucket,
  OverviewResponse,
  PolicyConfig,
  RecentEvent,
  RegisteredSite,
  TrafficClassification,
  VerdictRecord,
  WorkerStatusResponse,
} from '@/lib/types';

type DashboardTab = 'command' | 'policy' | 'registry';

const CLASS_META: Record<
  TrafficClassification,
  { label: string; short: string; color: string; badgeCls: string }
> = {
  human: {
    label: 'Human Browsers',
    short: 'human',
    color: '#38BDF8',
    badgeCls: 'text-[#38BDF8] border-[#38BDF8]/30 bg-[#38BDF8]/10',
  },
  verified_agent: {
    label: 'Verified Agents',
    short: 'verified_agent',
    color: '#10B981',
    badgeCls: 'text-[#10B981] border-[#10B981]/30 bg-[#10B981]/10',
  },
  unverified_agent: {
    label: 'Unverified Stealth',
    short: 'unverified_agent',
    color: '#F59E0B',
    badgeCls: 'text-[#F59E0B] border-[#F59E0B]/30 bg-[#F59E0B]/10',
  },
  scraper_swarm: {
    label: 'Scraper Swarms',
    short: 'scraper_swarm',
    color: '#F43F5E',
    badgeCls: 'text-[#F43F5E] border-[#F43F5E]/30 bg-[#F43F5E]/10',
  },
};

const ALL_ACTIONS: GovernanceAction[] = [
  'ALLOW',
  'SERVE_LITE',
  'THROTTLE',
  'CHALLENGE',
  'BLOCK',
];

function actionBadgeClass(action: string): string {
  switch (action) {
    case 'ALLOW':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    case 'SERVE_LITE':
      return 'border-sky-400/30 bg-sky-400/10 text-sky-300';
    case 'THROTTLE':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    case 'CHALLENGE':
      return 'border-violet-400/30 bg-violet-500/10 text-violet-300';
    case 'BLOCK':
      return 'border-rose-500/35 bg-rose-500/15 text-rose-300';
    default:
      return 'border-white/10 bg-white/5 text-slate-300';
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(2)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatTimeAgo(tsMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  return `${Math.floor(diffSec / 3600)}h ago`;
}

export default function ControlPlaneDashboardPage() {
  const [activeTab, setActiveTab] = useState<DashboardTab>('command');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [policyDraft, setPolicyDraft] = useState<PolicyConfig | null>(null);
  const [policySaving, setPolicySaving] = useState(false);

  // Live SSE state
  const [sseConnected, setSseConnected] = useState(false);
  const [streamPaused, setStreamPaused] = useState(false);
  const streamPausedRef = useRef(false);
  const [liveCount, setLiveCount] = useState(0);
  const [streamFilter, setStreamFilter] = useState<'ALL' | TrafficClassification>('ALL');

  // Interactive hover state for 30-min timeline chart
  const [hoveredBucket, setHoveredBucket] = useState<MinuteBucket | null>(null);

  // Graph focus bridge
  const [graphFocus, setGraphFocus] = useState<ExternalGraphFocus | null>(null);
  const graphSectionRef = useRef<HTMLDivElement | null>(null);

  // Admin Unlock modal/popover state
  const [adminToken, setAdminToken] = useState<string>('');
  const [adminPopoverOpen, setAdminPopoverOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  // Toast notification banner
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  // Registry & Minting tab state
  const [sites, setSites] = useState<RegisteredSite[]>([]);
  const [agents, setAgents] = useState<AgentKeyPublic[]>([]);
  const [siteDomain, setSiteDomain] = useState('');
  const [siteName, setSiteName] = useState('');
  const [siteUpstream, setSiteUpstream] = useState('');
  const [siteMode, setSiteMode] = useState<'shadow' | 'active'>('shadow');
  const [createdSiteSnippet, setCreatedSiteSnippet] = useState<{
    snippet: string;
    cname: string;
  } | null>(null);

  const [agentOperator, setAgentOperator] = useState('Acme Research Labs');
  const [agentName, setAgentName] = useState('AcmeRAG-Bot/1.0');
  const [agentPurpose, setAgentPurpose] = useState('rag_grounding');
  const [agentMaxRps, setAgentMaxRps] = useState(12);
  const [mintingBusy, setMintingBusy] = useState(false);
  const [mintedOutput, setMintedOutput] = useState<{
    agent_id: string;
    public_key_b64url: string;
    private_seed_hex: string;
    curl_command: string;
    python_snippet: string;
  } | null>(null);

  const [enforcingVerdictId, setEnforcingVerdictId] = useState<string | null>(null);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatusResponse | null>(null);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  useEffect(() => {
    streamPausedRef.current = streamPaused;
  }, [streamPaused]);

  // Read URL tab query param & persisted sessionStorage admin token
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      if (tab === 'policy' || tab === 'registry' || tab === 'command') {
        setActiveTab(tab);
      }
      const savedToken = sessionStorage.getItem('ag_admin_token');
      if (savedToken) {
        setAdminToken(savedToken);
        setTokenInput(savedToken);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchOverview = useCallback(async () => {
    try {
      const res = await fetch('/api/overview', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as OverviewResponse;
      setOverview(data);
      setPolicyDraft((prev) => prev || structuredClone(data.policy));
    } catch {
      // ignore
    }
  }, []);

  const fetchRegistry = useCallback(async () => {
    try {
      const res = await fetch('/api/registry', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.sites)) setSites(data.sites);
      if (Array.isArray(data.agents)) setAgents(data.agents);
    } catch {
      // ignore
    }
  }, []);

  const fetchWorkerStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/worker/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as WorkerStatusResponse;
      setWorkerStatus(data);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchOverview();
    fetchRegistry();
    fetchWorkerStatus();
    const pollTimer = setInterval(fetchOverview, 10_000);
    const workerTimer = setInterval(fetchWorkerStatus, 6_000);
    return () => {
      clearInterval(pollTimer);
      clearInterval(workerTimer);
    };
  }, [fetchOverview, fetchRegistry, fetchWorkerStatus]);

  // Connect to /api/stream Server-Sent Events
  useEffect(() => {
    const es = new EventSource('/api/stream');

    es.onopen = () => {
      setSseConnected(true);
    };

    es.onmessage = (evt) => {
      setSseConnected(true);
      if (streamPausedRef.current) return;

      try {
        const msg = JSON.parse(evt.data) as {
          type: 'status' | 'request' | 'cluster' | 'verdict' | 'policy';
          payload: unknown;
        };

        if (msg.type === 'request' && msg.payload) {
          const reqEvt = msg.payload as RecentEvent;
          setLiveCount((c) => c + 1);
          setOverview((prev) => {
            if (!prev) return prev;
            const cls = reqEvt.classification || 'human';
            const act = reqEvt.action || 'ALLOW';
            const nextEvents = [reqEvt, ...prev.recent_events.filter((e) => e.event_id !== reqEvt.event_id)].slice(
              0,
              40
            );
            const nextTimeline = [...prev.timeline];
            if (nextTimeline.length > 0) {
              const last = { ...nextTimeline[nextTimeline.length - 1] };
              if (cls in last) {
                last[cls] = (last[cls] || 0) + 1;
              }
              if (act === 'THROTTLE' || act === 'BLOCK' || act === 'CHALLENGE') {
                last.throttled_or_blocked += 1;
              }
              nextTimeline[nextTimeline.length - 1] = last;
            }
            return {
              ...prev,
              totals: {
                ...prev.totals,
                total_requests: prev.totals.total_requests + 1,
                [cls]: (prev.totals[cls] || 0) + 1,
                actions: {
                  ...prev.totals.actions,
                  [act]: (prev.totals.actions[act] || 0) + 1,
                },
              },
              timeline: nextTimeline,
              recent_events: nextEvents,
            };
          });
        } else if (msg.type === 'verdict' && msg.payload) {
          const v = msg.payload as VerdictRecord;
          setLiveCount((c) => c + 1);
          setOverview((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              totals: {
                ...prev.totals,
                tier3_adjudications: prev.totals.tier3_adjudications + 1,
              },
              recent_verdicts: [v, ...prev.recent_verdicts].slice(0, 25),
            };
          });
        } else if (msg.type === 'cluster' && msg.payload) {
          const c = msg.payload as ActiveCluster;
          setOverview((prev) => {
            if (!prev) return prev;
            const others = prev.clusters.filter((x) => x.cluster_id !== c.cluster_id);
            return {
              ...prev,
              clusters: [c, ...others].sort((a, b) => b.risk_score - a.risk_score),
            };
          });
        } else if (msg.type === 'policy' && msg.payload) {
          const p = msg.payload as PolicyConfig;
          setOverview((prev) => (prev ? { ...prev, policy: p } : prev));
          setPolicyDraft(structuredClone(p));
        }
      } catch {
        // ignore malformed SSE frame
      }
    };

    es.onerror = () => {
      setSseConnected(false);
    };

    return () => {
      es.close();
    };
  }, []);

  const focusEntityInGraph = (id: string, type: string) => {
    setActiveTab('command');
    setGraphFocus({ id, type, nonce: Date.now() });
    setTimeout(() => {
      graphSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  };

  const handleSaveAdminToken = (tokenToSave: string) => {
    const clean = tokenToSave.trim();
    setAdminToken(clean);
    setTokenInput(clean);
    try {
      if (clean) sessionStorage.setItem('ag_admin_token', clean);
      else sessionStorage.removeItem('ag_admin_token');
    } catch {
      // ignore
    }
    setAdminPopoverOpen(false);
    if (clean) {
      showToast('Admin Mode unlocked. Policy & Shadow-Mode controls are active.', 'ok');
    } else {
      showToast('Admin Mode locked.', 'ok');
    }
  };

  const savePolicy = async (nextPolicy: PolicyConfig) => {
    if (!adminToken) {
      setAdminPopoverOpen(true);
      showToast('Unlock Admin Mode first (1-click demo token available in top bar).', 'err');
      return;
    }

    setPolicySaving(true);
    try {
      const res = await fetch('/api/policy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Token': adminToken,
        },
        body: JSON.stringify(nextPolicy),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (res.status === 401) {
          setAdminPopoverOpen(true);
        }
        showToast(data.error || 'Policy update rejected.', 'err');
        return;
      }
      setOverview((prev) => (prev ? { ...prev, policy: data.policy } : prev));
      setPolicyDraft(structuredClone(data.policy));
      showToast(
        `Live policy broadcast to ag:config:policy (Shadow Mode: ${data.policy.shadow_mode ? 'ON' : 'OFF'})`,
        'ok'
      );
    } catch {
      showToast('Network error updating policy.', 'err');
    } finally {
      setPolicySaving(false);
    }
  };

  const handleQuickShadowToggle = () => {
    const base = policyDraft || overview?.policy;
    if (!base) return;
    savePolicy({
      ...base,
      shadow_mode: !base.shadow_mode,
    });
  };

  const handleEnforceVerdict = async (v: VerdictRecord) => {
    const key = `${v.session_id}_${v.ts_ms}`;
    setEnforcingVerdictId(key);
    try {
      const actionOverride = ALL_ACTIONS.includes(v.rule_hint as GovernanceAction)
        ? (v.rule_hint as GovernanceAction)
        : undefined;

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (adminToken) headers['X-Admin-Token'] = adminToken;

      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session_id: v.session_id,
          ja4: v.ja4 || undefined,
          ip: v.ip || undefined,
          verdict_label: v.classification,
          action_override: actionOverride,
          notes: `Enforced Tier-3 ${v.model} recommendation (${v.rule_hint}): ${v.reasoning.slice(0, 140)}`,
        }),
      });
      if (res.ok) {
        showToast(
          `Enforced ${v.rule_hint || v.classification} rule in Redis Hot Cache & Memgraph for ${v.session_id}`,
          'ok'
        );
      }
    } catch {
      showToast('Failed to enforce verdict rule.', 'err');
    } finally {
      setEnforcingVerdictId(null);
    }
  };

  const handleRegisterSite = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/registry/sites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: siteDomain,
          name: siteName,
          upstream_url: siteUpstream,
          mode: siteMode,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showToast(data.error || 'Unable to register website.', 'err');
        return;
      }
      setCreatedSiteSnippet({
        snippet: data.snippet,
        cname: data.cname_record,
      });
      setSiteDomain('');
      setSiteName('');
      setSiteUpstream('');
      fetchRegistry();
      showToast(`Registered ${data.site.domain} in ag:registry:sites`, 'ok');
    } catch {
      showToast('Network error registering site.', 'err');
    }
  };

  const handleMintAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setMintingBusy(true);
    try {
      const res = await fetch('/api/registry/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: agentOperator,
          agent_name: agentName,
          purpose: agentPurpose,
          max_rps: agentMaxRps,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showToast(data.error || 'Failed to mint agent keypair.', 'err');
        return;
      }
      setMintedOutput({
        agent_id: data.credentials.agent_id,
        public_key_b64url: data.credentials.public_key_b64url,
        private_seed_hex: data.credentials.private_seed_hex,
        curl_command: data.curl_command,
        python_snippet: data.python_snippet,
      });
      fetchRegistry();
      showToast(
        `Minted Ed25519 identity ${data.credentials.agent_id} — live trusted by /edge!`,
        'ok'
      );
    } catch {
      showToast('Network error minting Ed25519 keypair.', 'err');
    } finally {
      setMintingBusy(false);
    }
  };

  const totals = overview?.totals;
  const classSum =
    (totals?.human || 0) +
      (totals?.verified_agent || 0) +
      (totals?.unverified_agent || 0) +
      (totals?.scraper_swarm || 0) || 1;

  const filteredEvents = useMemo(() => {
    const list = overview?.recent_events || [];
    if (streamFilter === 'ALL') return list;
    return list.filter((e) => e.classification === streamFilter);
  }, [overview?.recent_events, streamFilter]);

  const maxTimelineTotal = useMemo(() => {
    const tl = overview?.timeline || [];
    let max = 10;
    for (const b of tl) {
      const sum = b.human + b.verified_agent + b.unverified_agent + b.scraper_swarm;
      if (sum > max) max = sum;
    }
    return max;
  }, [overview?.timeline]);

  const demoUrl = process.env.NEXT_PUBLIC_DEMO_URL || '/demo-store';
  const currentShadow = policyDraft?.shadow_mode ?? overview?.policy.shadow_mode ?? false;

  return (
    <div className="min-h-screen bg-[#070A10] text-slate-100">
      {/* TOP CONTROL PLANE BAR */}
      <header className="sticky top-0 z-50 border-b border-white/[0.08] bg-[#070A10]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-5">
            <Link href="/" className="focus:outline-none">
              <BrandMark compact />
            </Link>

            <div className="hidden h-5 w-px bg-white/10 sm:block" />

            <nav className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0D121C] p-1">
              <button
                type="button"
                onClick={() => setActiveTab('command')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === 'command'
                    ? 'bg-white/10 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Command Center
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('policy')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === 'policy'
                    ? 'bg-white/10 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Governance Policy
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('registry')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === 'registry'
                    ? 'bg-white/10 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Site &amp; Ed25519 Minting
              </button>
            </nav>
          </div>

          {/* Right Operational Status & Controls */}
          <div className="relative flex flex-wrap items-center gap-2.5">
            {/* RTX 3080 GPU Worker Live Heartbeat Badge */}
            {workerStatus?.online ? (
              <div
                className="inline-flex items-center gap-2 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 font-mono text-[11px] font-semibold text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.18)]"
                title={`${workerStatus.gpu_name} (${workerStatus.worker_id}) • ${workerStatus.pending_jobs_count} queued`}
              >
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                <span>
                  RTX 3080 Worker: ONLINE ({workerStatus.ollama_model || 'gemma4:12b'})
                </span>
              </div>
            ) : (
              <div
                className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#0D121C] px-3 py-1.5 font-mono text-[11px] text-slate-400"
                title="Outbound HTTPS RTX 3080 Ollama worker polling /api/worker/jobs"
              >
                <Cpu className="h-3.5 w-3.5 text-slate-500" />
                <span>RTX Worker: Standby</span>
              </div>
            )}

            {/* Live SSE Connection Pulse */}
            <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#0D121C] px-3 py-1.5 font-mono text-[11px]">
              <span
                className={`h-2 w-2 rounded-full ${
                  sseConnected ? 'animate-pulse bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span className={sseConnected ? 'text-emerald-300' : 'text-amber-300'}>
                {sseConnected ? 'SSE Connected' : 'Reconnecting'}
              </span>
              {overview?.demo_fallback && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                  Fallback
                </span>
              )}
              {liveCount > 0 && (
                <span className="text-slate-400">+{liveCount}</span>
              )}
            </div>

            {/* Shadow-Mode Toggle Pill */}
            <button
              type="button"
              onClick={handleQuickShadowToggle}
              disabled={policySaving}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 font-mono text-[11px] font-semibold transition-all ${
                currentShadow
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
              }`}
              title="Toggle between passive Shadow Mode and inline Edge Enforcement"
            >
              <Eye className="h-3.5 w-3.5" />
              <span>{currentShadow ? 'Shadow Mode: ON' : 'Enforcement: ACTIVE'}</span>
            </button>

            {/* Protected Demo Target Link */}
            <a
              href={demoUrl}
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1.5 rounded-lg border border-sky-400/25 bg-sky-400/10 px-2.5 py-1.5 font-mono text-[11px] text-sky-300 transition-colors hover:bg-sky-400/20 md:inline-flex"
            >
              <span>Protected Demo Store</span>
              <ExternalLink className="h-3 w-3" />
            </a>

            {/* Admin Mode Unlock Button */}
            <button
              type="button"
              onClick={() => setAdminPopoverOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-semibold transition-colors ${
                adminToken
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/15 bg-[#0D121C] text-slate-300 hover:border-white/25'
              }`}
            >
              {adminToken ? (
                <>
                  <LockOpen className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Admin Unlocked</span>
                </>
              ) : (
                <>
                  <Lock className="h-3.5 w-3.5 text-amber-400" />
                  <span>Admin Unlock</span>
                </>
              )}
            </button>

            <Link
              href="/docs"
              className="hidden rounded-lg border border-white/10 bg-[#0D121C] px-2.5 py-1.5 text-xs text-slate-300 hover:text-white xl:inline-block"
            >
              Docs
            </Link>

            {/* Admin Unlock Popover */}
            {adminPopoverOpen && (
              <div className="absolute right-0 top-12 z-50 w-80 rounded-2xl border border-white/15 bg-[#0D121C] p-4 shadow-2xl">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">
                    Operator Policy Lock (X-Admin-Token)
                  </span>
                  <button
                    type="button"
                    onClick={() => setAdminPopoverOpen(false)}
                    className="text-xs text-slate-400 hover:text-white"
                  >
                    ✕
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Required to mutate live <code className="font-mono text-slate-200">ag:config:policy</code>{' '}
                  thresholds &amp; Shadow Mode.
                </p>

                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Enter ADMIN_TOKEN..."
                  className="mt-3 w-full rounded-xl border border-white/10 bg-[#070A10] px-3 py-2 font-mono text-xs text-white focus:border-emerald-400 focus:outline-none"
                />

                <button
                  type="button"
                  onClick={() => handleSaveAdminToken('agendetect-admin-2026')}
                  className="mt-2 w-full rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-left font-mono text-[11px] text-amber-300 transition-colors hover:bg-amber-500/20"
                >
                  ⚡ 1-Click Demo Unlock: <span className="underline">agendetect-admin-2026</span>
                </button>

                <div className="mt-3 flex items-center justify-between gap-2">
                  {adminToken && (
                    <button
                      type="button"
                      onClick={() => handleSaveAdminToken('')}
                      className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-400 hover:text-white"
                    >
                      Lock
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSaveAdminToken(tokenInput)}
                    className="ml-auto rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500/30"
                  >
                    Unlock Controls
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* TOAST BANNER */}
      {toast && (
        <div className="mx-auto max-w-[1440px] px-4 pt-3 sm:px-6">
          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-2.5 font-mono text-xs ${
              toast.tone === 'ok'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-4 text-slate-400 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* MAIN WORKSPACE */}
      <main className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 sm:px-6">
        {/* TRAFFIC POSTURE BAR & 30-MINUTE REAL-TIME STACKED TIMELINE */}
        <section className="grid gap-5 lg:grid-cols-12">
          {/* Left 7 Cols: 4-Class Posture Cards & Proportional Bar */}
          <div className="panel-card flex flex-col justify-between rounded-2xl p-5 lg:col-span-7">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h1 className="text-sm font-semibold text-white">
                    Global Traffic Posture &amp; Classification Mix
                  </h1>
                  <p className="text-xs text-slate-400">
                    Real-time 4-class telemetry across Tier 1 Go Edge, Tier 2 Memgraph, and Tier 3 GPU Adjudicator
                  </p>
                </div>
                <div className="flex items-center gap-3 font-mono text-xs">
                  <span className="text-slate-400">
                    Total:{' '}
                    <strong className="text-white">
                      {(totals?.total_requests || 0).toLocaleString()}
                    </strong>
                  </span>
                  <span className="text-emerald-400">
                    Avg Edge: <strong>{totals?.avg_latency_us || 485} µs</strong>
                  </span>
                </div>
              </div>

              {/* Proportional 4-Class Bar */}
              <div className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-white/[0.05]">
                {(
                  [
                    'human',
                    'verified_agent',
                    'unverified_agent',
                    'scraper_swarm',
                  ] as TrafficClassification[]
                ).map((cls) => {
                  const val = totals?.[cls] || 0;
                  const widthPct = Math.max(2, (val / classSum) * 100);
                  return (
                    <div
                      key={cls}
                      style={{
                        width: `${widthPct}%`,
                        backgroundColor: CLASS_META[cls].color,
                      }}
                      className="transition-all duration-500"
                      title={`${CLASS_META[cls].label}: ${val.toLocaleString()}`}
                    />
                  );
                })}
              </div>

              {/* 4 Classification Metric Cards */}
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {(
                  [
                    'human',
                    'verified_agent',
                    'unverified_agent',
                    'scraper_swarm',
                  ] as TrafficClassification[]
                ).map((cls) => {
                  const val = totals?.[cls] || 0;
                  const share = ((val / classSum) * 100).toFixed(1);
                  const enforced =
                    overview?.policy.action_matrix[cls] || 'ALLOW';
                  return (
                    <div
                      key={cls}
                      className="rounded-xl border border-white/[0.07] bg-[#070A10] p-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: CLASS_META[cls].color }}
                          />
                          {CLASS_META[cls].label}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-baseline justify-between font-mono">
                        <span
                          className="text-lg font-bold"
                          style={{ color: CLASS_META[cls].color }}
                        >
                          {val.toLocaleString()}
                        </span>
                        <span className="text-[11px] text-slate-400">{share}%</span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-slate-500">
                        <span>Policy</span>
                        <span className="text-slate-300">{enforced}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Secondary Operational Counters */}
            <div className="mt-4 grid grid-cols-3 gap-3 border-t border-white/[0.08] pt-3.5 font-mono text-xs">
              <div>
                <span className="text-[11px] text-slate-400">Tier 3 LLM Verdicts</span>
                <div className="mt-0.5 font-semibold text-violet-400">
                  {(totals?.tier3_adjudications || 0).toLocaleString()} adjudicated
                </div>
              </div>
              <div>
                <span className="text-[11px] text-slate-400">Active Swarm Clusters</span>
                <div className="mt-0.5 font-semibold text-rose-400">
                  {overview?.clusters.length || 0} fingerprint hubs
                </div>
              </div>
              <div>
                <span className="text-[11px] text-slate-400">Origin Egress Saved</span>
                <div className="mt-0.5 font-semibold text-sky-400">
                  {formatBytes(totals?.bandwidth_saved_bytes || 0)}
                </div>
              </div>
            </div>
          </div>

          {/* Right 5 Cols: Real-Time 30-Minute Stacked Timeline Chart */}
          <div className="panel-card flex flex-col justify-between rounded-2xl p-5 lg:col-span-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  30-Minute Traffic Timeline
                </h2>
                <p className="font-mono text-[11px] text-slate-400">
                  ag:stats:minute:* • Stacked req/min by class
                </p>
              </div>
              {hoveredBucket ? (
                <div className="rounded-lg border border-white/10 bg-[#070A10] px-2.5 py-1 font-mono text-[10px] text-slate-200">
                  <span className="text-slate-400">{hoveredBucket.label} UTC:</span>{' '}
                  <span className="text-[#38BDF8]">H:{hoveredBucket.human}</span>{' '}
                  <span className="text-[#10B981]">V:{hoveredBucket.verified_agent}</span>{' '}
                  <span className="text-[#F59E0B]">U:{hoveredBucket.unverified_agent}</span>{' '}
                  <span className="text-[#F43F5E]">S:{hoveredBucket.scraper_swarm}</span>
                </div>
              ) : (
                <span className="font-mono text-[11px] text-slate-500">Hover bars to inspect</span>
              )}
            </div>

            {/* SVG Stacked Bar Chart */}
            <div className="mt-4 h-40 w-full rounded-xl border border-white/[0.06] bg-[#070A10] p-3">
              <svg viewBox="0 0 300 100" preserveAspectRatio="none" className="h-full w-full">
                {(overview?.timeline || []).map((b, idx) => {
                  const x = idx * 10 + 1.5;
                  const w = 7;
                  const hHuman = (b.human / maxTimelineTotal) * 94;
                  const hVer = (b.verified_agent / maxTimelineTotal) * 94;
                  const hUnver = (b.unverified_agent / maxTimelineTotal) * 94;
                  const hSwarm = (b.scraper_swarm / maxTimelineTotal) * 94;

                  const yHuman = 98 - hHuman;
                  const yVer = yHuman - hVer;
                  const yUnver = yVer - hUnver;
                  const ySwarm = yUnver - hSwarm;

                  return (
                    <g
                      key={b.minute}
                      onMouseEnter={() => setHoveredBucket(b)}
                      onMouseLeave={() => setHoveredBucket(null)}
                      className="cursor-crosshair"
                    >
                      <rect x={x - 1} y={0} width={w + 2} height={100} fill="transparent" />
                      {hHuman > 0 && (
                        <rect
                          x={x}
                          y={yHuman}
                          width={w}
                          height={Math.max(1, hHuman)}
                          fill="#38BDF8"
                          rx="0.8"
                        />
                      )}
                      {hVer > 0 && (
                        <rect
                          x={x}
                          y={yVer}
                          width={w}
                          height={Math.max(1, hVer)}
                          fill="#10B981"
                        />
                      )}
                      {hUnver > 0 && (
                        <rect
                          x={x}
                          y={yUnver}
                          width={w}
                          height={Math.max(1, hUnver)}
                          fill="#F59E0B"
                        />
                      )}
                      {hSwarm > 0 && (
                        <rect
                          x={x}
                          y={ySwarm}
                          width={w}
                          height={Math.max(1, hSwarm)}
                          fill="#F43F5E"
                          rx="0.8"
                        />
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="mt-2.5 flex items-center justify-between font-mono text-[10px] text-slate-500">
              <span>{overview?.timeline[0]?.label || '-30m'} UTC</span>
              <span>Enforced: ALLOW {(totals?.actions.ALLOW || 0).toLocaleString()} • BLOCK {(totals?.actions.BLOCK || 0).toLocaleString()}</span>
              <span>{overview?.timeline[overview.timeline.length - 1]?.label || 'Now'} UTC</span>
            </div>
          </div>
        </section>

        {/* ========================================================= */}
        {/* TAB 1: LIVE COMMAND CENTER                                */}
        {/* ========================================================= */}
        {activeTab === 'command' && (
          <div className="space-y-6">
            {/* INTERACTIVE KNOWLEDGE GRAPH SUBGRAPH EXPLORER */}
            <div ref={graphSectionRef}>
              <SubgraphExplorer
                externalFocus={graphFocus}
                adminToken={adminToken}
                onFeedbackSuccess={(msg) => {
                  showToast(msg, 'ok');
                  fetchOverview();
                }}
              />
            </div>

            {/* MIDDLE SPLIT: ACTIVE SWARM CLUSTERS + TIER 3 ASYNC LLM ADJUDICATOR FEED */}
            <div className="grid gap-6 lg:grid-cols-12">
              {/* Left 5 Cols: Active Fingerprint Fan-Out Clusters (Tier 2 Memgraph) */}
              <div className="panel-card flex flex-col rounded-2xl p-5 lg:col-span-5">
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10">
                      <Network className="h-4 w-4 text-rose-400" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        Active Fingerprint Fan-Out Clusters
                      </h2>
                      <p className="text-xs text-slate-400">
                        Tier 2 Memgraph • Click any cluster to focus Subgraph Explorer
                      </p>
                    </div>
                  </div>
                  <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-rose-300">
                    {overview?.clusters.length || 0} active
                  </span>
                </div>

                <div className="mt-4 max-h-[470px] space-y-3 overflow-y-auto pr-1">
                  {(overview?.clusters || []).length === 0 ? (
                    <div className="rounded-xl border border-dashed border-white/10 p-6 text-center font-mono text-xs text-slate-500">
                      No active multi-IP fan-out clusters detected in current window.
                    </div>
                  ) : (
                    (overview?.clusters || []).map((clu) => (
                      <button
                        key={clu.cluster_id}
                        type="button"
                        onClick={() =>
                          focusEntityInGraph(
                            clu.fingerprint_hash,
                            clu.fingerprint_type === 'device' ? 'device' : 'ja4'
                          )
                        }
                        className="group w-full rounded-xl border border-white/[0.08] bg-[#070A10] p-4 text-left transition-all hover:border-rose-500/45 hover:bg-[#0B101B]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-rose-300">
                            {clu.fingerprint_type.toUpperCase()} FAN-OUT
                          </span>
                          <div className="flex items-center gap-2 font-mono text-xs">
                            <span className="font-bold text-rose-400">
                              Risk {clu.risk_score.toFixed(2)}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[11px] text-sky-400 opacity-80 group-hover:opacity-100">
                              <Crosshair className="h-3 w-3" /> Graph
                            </span>
                          </div>
                        </div>

                        <div className="mt-2 truncate font-mono text-xs font-semibold text-white">
                          {clu.fingerprint_hash}
                        </div>

                        <p className="mt-1 text-xs leading-relaxed text-slate-400">
                          {clu.reason}
                        </p>

                        <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-white/[0.06] bg-[#0D121C] px-3 py-2 font-mono text-[11px]">
                          <div>
                            <span className="text-slate-500">Rotating IPs:</span>{' '}
                            <strong className="text-rose-300">{clu.distinct_ips}</strong>
                          </div>
                          <div>
                            <span className="text-slate-500">Sessions:</span>{' '}
                            <strong className="text-slate-200">{clu.distinct_sessions}</strong>
                          </div>
                        </div>

                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {(clu.sample_ips || []).slice(0, 3).map((ip) => (
                            <span
                              key={ip}
                              className="rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                            >
                              {ip}
                            </span>
                          ))}
                          {(clu.top_endpoints || []).slice(0, 2).map((ep) => (
                            <span
                              key={ep}
                              className="rounded border border-sky-400/20 bg-sky-400/5 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
                            >
                              {ep}
                            </span>
                          ))}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* Right 7 Cols: Tier 3 Async LLM Adjudicator Feed */}
              <div className="panel-card flex flex-col rounded-2xl p-5 lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3.5">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-violet-400/35 bg-violet-500/15">
                      <BrainCircuit className="h-4 w-4 text-violet-300" />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        Tier 3 Async GPU LLM Adjudicator Feed
                      </h2>
                      <p className="text-xs text-slate-400">
                        Ambiguous band ({overview?.policy.ambiguous_low.toFixed(2) || '0.40'}–
                        {overview?.policy.ambiguous_high.toFixed(2) || '0.75'}) • Structured JSON
                        reasoning + 1-click Hot Cache enforcement
                      </p>
                    </div>
                  </div>
                  <span className="rounded-full border border-violet-400/30 bg-violet-500/10 px-2.5 py-0.5 font-mono text-[11px] text-violet-300">
                    RTX Ollama Live
                  </span>
                </div>

                <div className="mt-4 max-h-[470px] space-y-3 overflow-y-auto pr-1">
                  {(overview?.recent_verdicts || []).map((v, idx) => {
                    const key = `${v.session_id}_${v.ts_ms}_${idx}`;
                    const meta = CLASS_META[v.classification] || CLASS_META.unverified_agent;
                    const busy = enforcingVerdictId === `${v.session_id}_${v.ts_ms}`;
                    return (
                      <div
                        key={key}
                        className="rounded-xl border border-white/[0.08] bg-[#070A10] p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => focusEntityInGraph(v.session_id, 'session')}
                              className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-white underline decoration-white/30 hover:text-sky-300"
                              title="Inspect session in Knowledge Graph"
                            >
                              <Crosshair className="h-3 w-3 text-sky-400" />
                              {v.session_id}
                            </button>

                            <span
                              className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${meta.badgeCls}`}
                            >
                              {v.classification}
                            </span>

                            <span className="font-mono text-[11px] text-slate-400">
                              conf{' '}
                              <strong className="text-slate-200">
                                {Math.round(v.confidence * 100)}%
                              </strong>
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            {v.gpu_name && (
                              <span className="hidden rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300 sm:inline-block">
                                {v.gpu_name.replace('NVIDIA GeForce ', '')}
                              </span>
                            )}
                            <span className="rounded border border-violet-400/30 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] text-violet-300">
                              {v.model || 'gemma4:12b'} • {v.latency_ms}ms
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">
                              {formatTimeAgo(v.ts_ms)}
                            </span>
                          </div>
                        </div>

                        <p className="mt-2.5 text-xs leading-relaxed text-slate-300">
                          {v.reasoning}
                        </p>

                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] text-slate-500">
                              Rule Hint:
                            </span>
                            <span
                              className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${actionBadgeClass(
                                v.rule_hint
                              )}`}
                            >
                              {v.rule_hint}
                            </span>
                            {(v.sample_paths || []).slice(0, 3).map((p) => (
                              <span
                                key={p}
                                className="rounded border border-white/[0.06] bg-white/[0.02] px-1.5 py-0.5 font-mono text-[10px] text-slate-400"
                              >
                                {p}
                              </span>
                            ))}
                          </div>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleEnforceVerdict(v)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/40 bg-violet-500/15 px-3 py-1 font-mono text-[11px] font-semibold text-violet-200 transition-colors hover:bg-violet-500/25 disabled:opacity-50"
                          >
                            <Zap className="h-3 w-3 text-violet-300" />
                            <span>{busy ? 'Enforcing...' : 'Enforce Rule'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* LIVE TIER 1 EDGE REQUEST STREAM */}
            <div className="panel-card rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10">
                    <Radio className="h-4 w-4 text-emerald-400" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Live Tier 1 Fast Edge Decision Stream
                    </h2>
                    <p className="text-xs text-slate-400">
                      Real-time SSE feed from <code className="font-mono text-slate-300">ag:live</code> •
                      Click any session row to inspect its 2-hop Memgraph neighborhood
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Class Filter Pills */}
                  <div className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#070A10] p-1 font-mono text-[11px]">
                    {(
                      [
                        ['ALL', 'All'],
                        ['human', 'Human'],
                        ['verified_agent', 'Verified'],
                        ['unverified_agent', 'Stealth'],
                        ['scraper_swarm', 'Swarm'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setStreamFilter(key)}
                        className={`rounded-lg px-2.5 py-1 transition-colors ${
                          streamFilter === key
                            ? 'bg-white/10 text-white font-semibold'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => setStreamPaused((p) => !p)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-mono text-xs transition-colors ${
                      streamPaused
                        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                        : 'border-white/10 bg-[#070A10] text-slate-300 hover:border-white/20'
                    }`}
                  >
                    {streamPaused ? (
                      <>
                        <Play className="h-3.5 w-3.5" /> Resume
                      </>
                    ) : (
                      <>
                        <Pause className="h-3.5 w-3.5" /> Pause
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="mt-3 max-h-80 overflow-x-auto overflow-y-auto">
                <table className="w-full text-left font-mono text-xs">
                  <thead className="sticky top-0 bg-[#0D121C] text-[10px] uppercase tracking-wider text-slate-400">
                    <tr className="border-b border-white/[0.08]">
                      <th className="py-2.5 pr-3">Time</th>
                      <th className="py-2.5 pr-3">Session</th>
                      <th className="py-2.5 pr-3">Class</th>
                      <th className="py-2.5 pr-3">Risk</th>
                      <th className="py-2.5 pr-3">Action</th>
                      <th className="py-2.5 pr-3">Request</th>
                      <th className="py-2.5 pr-3">Identity / JA4 / IP</th>
                      <th className="py-2.5 text-right">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {filteredEvents.map((evt) => {
                      const meta = CLASS_META[evt.classification] || CLASS_META.human;
                      return (
                        <tr
                          key={evt.event_id}
                          onClick={() =>
                            evt.session_id && focusEntityInGraph(evt.session_id, 'session')
                          }
                          className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                        >
                          <td className="whitespace-nowrap py-2 pr-3 text-[11px] text-slate-400">
                            {new Date(evt.ts_ms).toISOString().slice(11, 19)}
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3 text-[11px] text-slate-200 underline decoration-white/20">
                            {evt.session_id.slice(0, 14)}
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${meta.badgeCls}`}
                            >
                              {evt.classification}
                            </span>
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3 font-semibold text-white">
                            {evt.risk_score.toFixed(2)}
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${actionBadgeClass(
                                evt.action
                              )}`}
                            >
                              {evt.action}
                            </span>
                          </td>
                          <td className="max-w-[240px] truncate py-2 pr-3 text-[11px] text-slate-200">
                            <span className="text-slate-400">{evt.method}</span> {evt.path}
                          </td>
                          <td className="max-w-[230px] truncate py-2 pr-3 text-[11px] text-slate-400">
                            {evt.agent_id ? (
                              <span className="text-emerald-300">{evt.agent_id}</span>
                            ) : (
                              <span>
                                {evt.ip} • {evt.ja4.slice(0, 16)}
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap py-2 text-right text-[11px] text-emerald-400">
                            {evt.edge_latency_us} µs
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 2: GOVERNANCE POLICY & THRESHOLD SLIDERS              */}
        {/* ========================================================= */}
        {activeTab === 'policy' && policyDraft && (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Left 7 Cols: Risk Threshold Sliders & Ambiguous Window */}
            <div className="panel-card rounded-2xl p-6 lg:col-span-7">
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
                <div className="flex items-center gap-2.5">
                  <Sliders className="h-5 w-5 text-emerald-400" />
                  <div>
                    <h2 className="text-base font-semibold text-white">
                      Tier 1–3 Risk Score Thresholds &amp; Tarpit Tuning
                    </h2>
                    <p className="text-xs text-slate-400">
                      Stored in Redis <code className="font-mono text-slate-200">ag:config:policy</code>{' '}
                      and hot-reloaded by Go Edge &amp; Adjudicator via <code className="font-mono">ag:live</code>
                    </p>
                  </div>
                </div>
              </div>

              {/* Dynamic Visual Risk Spectrum */}
              <div className="mt-5 rounded-xl border border-white/[0.08] bg-[#070A10] p-4">
                <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
                  <span>0.00 (Clean Human / Verified)</span>
                  <span className="text-violet-300">
                    Tier 3 LLM Band: {policyDraft.ambiguous_low.toFixed(2)} –{' '}
                    {policyDraft.ambiguous_high.toFixed(2)}
                  </span>
                  <span>1.00 (Swarm Block)</span>
                </div>
                <div className="relative mt-3 h-4 w-full overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className="absolute inset-y-0 left-0 bg-sky-400/35"
                    style={{ width: `${policyDraft.ambiguous_low * 100}%` }}
                  />
                  <div
                    className="absolute inset-y-0 border-x border-violet-400 bg-violet-500/40"
                    style={{
                      left: `${policyDraft.ambiguous_low * 100}%`,
                      width: `${Math.max(2, (policyDraft.ambiguous_high - policyDraft.ambiguous_low) * 100)}%`,
                    }}
                  />
                  <div
                    className="absolute inset-y-0 bg-amber-500/40"
                    style={{
                      left: `${policyDraft.ambiguous_high * 100}%`,
                      width: `${Math.max(0, (policyDraft.block_threshold - policyDraft.ambiguous_high) * 100)}%`,
                    }}
                  />
                  <div
                    className="absolute inset-y-0 right-0 bg-rose-500/55"
                    style={{
                      left: `${policyDraft.block_threshold * 100}%`,
                    }}
                  />
                </div>
              </div>

              {/* Sliders */}
              <div className="mt-6 space-y-5">
                <div>
                  <div className="flex justify-between font-mono text-xs">
                    <span className="text-slate-300">
                      Tier 3 LLM Ambiguous Band Lower Bound (<code className="text-violet-300">ambiguous_low</code>)
                    </span>
                    <span className="font-bold text-violet-300">
                      {policyDraft.ambiguous_low.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={0.8}
                    step={0.01}
                    value={policyDraft.ambiguous_low}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setPolicyDraft({
                        ...policyDraft,
                        ambiguous_low: val,
                        ambiguous_high: Math.max(policyDraft.ambiguous_high, val + 0.05),
                      });
                    }}
                    className="mt-2 w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between font-mono text-xs">
                    <span className="text-slate-300">
                      Tier 3 LLM Ambiguous Band Upper Bound (<code className="text-violet-300">ambiguous_high</code>)
                    </span>
                    <span className="font-bold text-violet-300">
                      {policyDraft.ambiguous_high.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={0.95}
                    step={0.01}
                    value={policyDraft.ambiguous_high}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setPolicyDraft({
                        ...policyDraft,
                        ambiguous_high: Math.max(val, policyDraft.ambiguous_low + 0.05),
                      });
                    }}
                    className="mt-2 w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between font-mono text-xs">
                    <span className="text-slate-300">
                      Edge Throttle / Tarpit Threshold (<code className="text-amber-300">throttle_threshold</code>)
                    </span>
                    <span className="font-bold text-amber-300">
                      {policyDraft.throttle_threshold.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={0.95}
                    step={0.01}
                    value={policyDraft.throttle_threshold}
                    onChange={(e) =>
                      setPolicyDraft({
                        ...policyDraft,
                        throttle_threshold: Number(e.target.value),
                      })
                    }
                    className="mt-2 w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between font-mono text-xs">
                    <span className="text-slate-300">
                      Edge Hard Block Threshold (<code className="text-rose-300">block_threshold</code>)
                    </span>
                    <span className="font-bold text-rose-400">
                      {policyDraft.block_threshold.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={0.99}
                    step={0.01}
                    value={policyDraft.block_threshold}
                    onChange={(e) =>
                      setPolicyDraft({
                        ...policyDraft,
                        block_threshold: Number(e.target.value),
                      })
                    }
                    className="mt-2 w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between font-mono text-xs">
                    <span className="text-slate-300">
                      Stealth Crawler Tarpit Delay (<code className="text-sky-300">tarpit_ms</code>)
                    </span>
                    <span className="font-bold text-sky-300">{policyDraft.tarpit_ms} ms</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1500}
                    step={25}
                    value={policyDraft.tarpit_ms}
                    onChange={(e) =>
                      setPolicyDraft({
                        ...policyDraft,
                        tarpit_ms: Number(e.target.value),
                      })
                    }
                    className="mt-2 w-full"
                  />
                </div>
              </div>
            </div>

            {/* Right 5 Cols: 4-Class Governance Action Matrix & Broadcast Save */}
            <div className="panel-card flex flex-col justify-between rounded-2xl p-6 lg:col-span-5">
              <div>
                <div className="border-b border-white/[0.08] pb-4">
                  <h2 className="text-base font-semibold text-white">
                    4-Class Governance Action Matrix
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Configure default inline Tier-1 action per classification
                  </p>
                </div>

                <div className="mt-5 space-y-4">
                  {(
                    [
                      'human',
                      'verified_agent',
                      'unverified_agent',
                      'scraper_swarm',
                    ] as TrafficClassification[]
                  ).map((cls) => (
                    <div
                      key={cls}
                      className="rounded-xl border border-white/[0.08] bg-[#070A10] p-3.5"
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className="font-mono text-xs font-semibold"
                          style={{ color: CLASS_META[cls].color }}
                        >
                          {CLASS_META[cls].label} ({cls})
                        </span>
                        <span
                          className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${actionBadgeClass(
                            policyDraft.action_matrix[cls]
                          )}`}
                        >
                          {policyDraft.action_matrix[cls]}
                        </span>
                      </div>

                      <div className="mt-2.5 grid grid-cols-5 gap-1.5">
                        {ALL_ACTIONS.map((act) => {
                          const selected = policyDraft.action_matrix[cls] === act;
                          return (
                            <button
                              key={act}
                              type="button"
                              onClick={() =>
                                setPolicyDraft({
                                  ...policyDraft,
                                  action_matrix: {
                                    ...policyDraft.action_matrix,
                                    [cls]: act,
                                  },
                                })
                              }
                              className={`rounded-lg border py-1.5 font-mono text-[10px] font-semibold transition-all ${
                                selected
                                  ? actionBadgeClass(act)
                                  : 'border-white/[0.06] bg-[#0D121C] text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {act === 'SERVE_LITE' ? 'LITE' : act}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Shadow Mode Switch */}
                <div className="mt-5 flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#070A10] p-4">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Global Shadow Mode (Observe Only)
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Computes full risk &amp; headers while forwarding 100% of traffic as ALLOW
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPolicyDraft({
                        ...policyDraft,
                        shadow_mode: !policyDraft.shadow_mode,
                      })
                    }
                    className={`rounded-full border px-3.5 py-1.5 font-mono text-xs font-semibold ${
                      policyDraft.shadow_mode
                        ? 'border-amber-500/40 bg-amber-500/20 text-amber-300'
                        : 'border-white/10 bg-[#0D121C] text-slate-400'
                    }`}
                  >
                    {policyDraft.shadow_mode ? 'ENABLED' : 'DISABLED'}
                  </button>
                </div>
              </div>

              <div className="mt-6 border-t border-white/[0.08] pt-4">
                {!adminToken && (
                  <div className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 font-mono text-[11px] text-amber-300">
                    Admin lock active. Click &quot;Admin Unlock&quot; in top bar to broadcast live changes.
                  </div>
                )}
                <button
                  type="button"
                  disabled={policySaving}
                  onClick={() => savePolicy(policyDraft)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/20 py-3 text-sm font-semibold text-white transition-all hover:bg-emerald-500/30 disabled:opacity-50"
                >
                  <Save className="h-4 w-4 text-emerald-300" />
                  <span>
                    {policySaving
                      ? 'Broadcasting Policy...'
                      : 'Save & Broadcast Live Policy to Edge'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* TAB 3: SITE ONBOARDING & LIVE ED25519 AGENT MINTING       */}
        {/* ========================================================= */}
        {activeTab === 'registry' && (
          <div className="space-y-6">
            <div className="grid gap-6 lg:grid-cols-12">
              {/* Left 5 Cols: Register Website & Get Telemetry Snippet */}
              <div className="panel-card rounded-2xl p-6 lg:col-span-5">
                <div className="flex items-center gap-2.5 border-b border-white/[0.08] pb-4">
                  <Globe className="h-5 w-5 text-sky-400" />
                  <div>
                    <h2 className="text-base font-semibold text-white">
                      Protect a Website Domain
                    </h2>
                    <p className="text-xs text-slate-400">
                      Registers site in <code className="font-mono text-slate-300">ag:registry:sites</code>{' '}
                      and generates your <code className="font-mono">agent-guard.js</code> tag
                    </p>
                  </div>
                </div>

                <form onSubmit={handleRegisterSite} className="mt-4 space-y-3.5">
                  <div>
                    <label className="block font-mono text-[11px] text-slate-400">
                      Domain Hostname *
                    </label>
                    <input
                      type="text"
                      required
                      value={siteDomain}
                      onChange={(e) => setSiteDomain(e.target.value)}
                      placeholder="docs.acme.ai"
                      className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2 text-xs text-white focus:border-sky-400 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-mono text-[11px] text-slate-400">
                        Project Name
                      </label>
                      <input
                        type="text"
                        value={siteName}
                        onChange={(e) => setSiteName(e.target.value)}
                        placeholder="Acme Docs"
                        className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-3 py-2 text-xs text-white focus:border-sky-400 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block font-mono text-[11px] text-slate-400">
                        Initial Mode
                      </label>
                      <select
                        value={siteMode}
                        onChange={(e) => setSiteMode(e.target.value as 'shadow' | 'active')}
                        className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-3 py-2 text-xs text-white focus:border-sky-400 focus:outline-none"
                      >
                        <option value="shadow">Shadow Mode (Observe)</option>
                        <option value="active">Active Enforcement</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-mono text-[11px] text-slate-400">
                      Origin Upstream URL
                    </label>
                    <input
                      type="text"
                      value={siteUpstream}
                      onChange={(e) => setSiteUpstream(e.target.value)}
                      placeholder="https://origin.acme.ai"
                      className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-3.5 py-2 text-xs text-white focus:border-sky-400 focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-sky-400/40 bg-sky-400/15 py-2.5 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-400/25"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Register Website &amp; Generate Snippet</span>
                  </button>
                </form>

                {createdSiteSnippet && (
                  <div className="mt-4 space-y-3">
                    <CodeBlock
                      compact
                      title="1-Line Beacon Tag"
                      language="html"
                      code={createdSiteSnippet.snippet}
                    />
                    <CodeBlock
                      compact
                      title="DNS CNAME Record"
                      language="dns"
                      code={createdSiteSnippet.cname}
                    />
                  </div>
                )}

                <div className="mt-5 border-t border-white/[0.08] pt-4">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
                    Registered Properties ({sites.length})
                  </div>
                  <div className="mt-2 space-y-2">
                    {sites.map((s) => (
                      <div
                        key={s.site_id}
                        className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#070A10] px-3 py-2 font-mono text-xs"
                      >
                        <div>
                          <div className="font-semibold text-white">{s.domain}</div>
                          <div className="text-[10px] text-slate-400">{s.upstream_url}</div>
                        </div>
                        <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] uppercase text-emerald-300">
                          {s.mode}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Right 7 Cols: Live Ed25519 Agent Identity Minting Playground */}
              <div className="panel-card rounded-2xl p-6 lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-4">
                  <div className="flex items-center gap-2.5">
                    <KeyRound className="h-5 w-5 text-emerald-400" />
                    <div>
                      <h2 className="text-base font-semibold text-white">
                        Live Ed25519 RFC-9421 Agent Identity Minting Playground
                      </h2>
                      <p className="text-xs text-slate-400">
                        Generates a real Ed25519 keypair via <code className="font-mono text-slate-300">node:crypto</code>{' '}
                        and writes public key to <code className="font-mono text-emerald-300">ag:registry:agents</code>{' '}
                        so <code className="font-mono">/edge</code> immediately trusts it!
                      </p>
                    </div>
                  </div>
                </div>

                <form onSubmit={handleMintAgent} className="mt-4 grid gap-3.5 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <label className="block font-mono text-[11px] text-slate-400">
                      Operator Organization *
                    </label>
                    <input
                      type="text"
                      required
                      value={agentOperator}
                      onChange={(e) => setAgentOperator(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-3 py-2 text-xs text-white focus:border-emerald-400 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label className="block font-mono text-[11px] text-slate-400">
                      Agent User-Agent Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={agentName}
                      onChange={(e) => setAgentName(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-3 py-2 text-xs text-white focus:border-emerald-400 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-mono text-[11px] text-slate-400">Purpose</label>
                    <select
                      value={agentPurpose}
                      onChange={(e) => setAgentPurpose(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-2.5 py-2 text-xs text-white focus:border-emerald-400 focus:outline-none"
                    >
                      <option value="rag_grounding">rag_grounding</option>
                      <option value="user_delegated_browsing">user_delegated</option>
                      <option value="commerce_comparison">commerce</option>
                      <option value="search_indexing">search_index</option>
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-mono text-[11px] text-slate-400">Max RPS</label>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={agentMaxRps}
                      onChange={(e) => setAgentMaxRps(Number(e.target.value))}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-[#070A10] px-3 py-2 font-mono text-xs text-white focus:border-emerald-400 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-12">
                    <button
                      type="submit"
                      disabled={mintingBusy}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/20 py-2.5 text-xs font-semibold text-white shadow-[0_0_20px_rgba(16,185,129,0.15)] transition-all hover:bg-emerald-500/30 disabled:opacity-50"
                    >
                      <Sparkles className="h-4 w-4 text-emerald-300" />
                      <span>
                        {mintingBusy
                          ? 'Generating Ed25519 Keypair...'
                          : 'Mint Ed25519 Agent Identity & Generate Signed curl'}
                      </span>
                    </button>
                  </div>
                </form>

                {mintedOutput && (
                  <div className="mt-5 space-y-3 rounded-2xl border border-emerald-500/30 bg-[#070A10] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-emerald-300">
                        ✓ Minted &amp; Registered: {mintedOutput.agent_id}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        Public Key (b64url): {mintedOutput.public_key_b64url}
                      </span>
                    </div>

                    <CodeBlock
                      compact
                      title="Ready-to-Run Signed curl Command (Valid 300s)"
                      language="bash"
                      code={mintedOutput.curl_command}
                    />

                    <CodeBlock
                      compact
                      title="Python Ed25519 Agent SDK Snippet (Pre-filled with your Private Seed)"
                      language="python"
                      code={mintedOutput.python_snippet}
                    />
                  </div>
                )}

                {/* Verified Agent Public Key Directory */}
                <div className="mt-6 border-t border-white/[0.08] pt-4">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
                    Trusted RFC-9421 Agent Directory ({agents.length})
                  </div>
                  <div className="mt-2.5 max-h-60 space-y-2 overflow-y-auto pr-1">
                    {agents.map((ag) => (
                      <div
                        key={ag.agent_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#070A10] px-3.5 py-2.5 font-mono text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-emerald-300">{ag.agent_id}</span>
                            <span className="text-slate-400">•</span>
                            <span className="text-white">{ag.operator}</span>
                            {ag.built_in && (
                              <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-slate-400">
                                built-in
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            {ag.agent_name} • purpose: {ag.purpose} • pubkey:{' '}
                            {ag.public_key_b64url.slice(0, 18)}…
                          </div>
                        </div>
                        <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300">
                          ≤ {ag.max_rps} RPS
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
