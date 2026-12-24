import crypto from 'node:crypto';
import { loadStaticPublicKeys } from './ed25519';
import { DEFAULT_POLICY, getLastMinuteKeys } from './fallback-data';
import { isS3Configured, s3GetJson, s3PutJson } from './s3-client';
import type {
  ActiveCluster,
  AgentKeyPublic,
  GovernanceAction,
  GraphEdge,
  GraphNode,
  InspectResponse,
  MinuteBucket,
  OverviewResponse,
  PendingGpuJob,
  PolicyConfig,
  RecentEvent,
  RegisteredSite,
  SubgraphResponse,
  TrafficClassification,
  TrafficTotals,
  VerdictRecord,
  WorkerHeartbeat,
  WorkerStatusResponse,
} from './types';

export interface RiskCacheEntry {
  score: number;
  classification: TrafficClassification;
  action?: GovernanceAction;
  source: string;
  reason: string;
  updated_at: number;
}

export interface SessionTelemetryEntry {
  device_fp: string;
  pointer_entropy: number;
  scroll_entropy: number;
  pointer_events: number;
  scroll_events: number;
  webdriver: boolean;
  cdp_artifacts: boolean;
  headless_ua: boolean;
  software_gl: boolean;
  webgl_renderer: string;
  updated_at: number;
}

export interface CloudState {
  version: number;
  updated_at: number;
  policy: PolicyConfig;
  totals: TrafficTotals & {
    latency_us_sum: number;
    latency_count: number;
  };
  minute_buckets: Record<string, Omit<MinuteBucket, 'minute' | 'label'>>;
  clusters: ActiveCluster[];
  recent_events: RecentEvent[];
  recent_verdicts: VerdictRecord[];
  registry: {
    sites: RegisteredSite[];
    agents: AgentKeyPublic[];
  };
  graph: {
    nodes: GraphNode[];
    edges: GraphEdge[];
  };
  risk_cache: Record<string, RiskCacheEntry>;
  session_telemetry: Record<string, SessionTelemetryEntry>;
  pending_gpu_jobs: PendingGpuJob[];
  last_auto_sim_ms: number;
  auto_sim_seq: number;
  waitlist_count: number;
}

export interface CloudEvalInput {
  method: string;
  pathWithQuery: string;
  originalPath?: string;
  site_id?: string;
  ip?: string;
  headers: Record<string, string>;
  persist?: boolean;
  isTrap?: boolean;
}

const READ_CACHE_TTL_MS = 1500;
const HEARTBEAT_CACHE_TTL_MS = 2000;
const MAX_RECENT_EVENTS = 100;
const MAX_RECENT_VERDICTS = 50;
const MAX_PENDING_JOBS = 25;
const MAX_GRAPH_NODES = 120;
const MAX_GRAPH_EDGES = 180;

const PROTECTED_GRAPH_NODE_IDS = new Set<string>([
  'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771',
  'JA4Fingerprint:ja4_t13d1312h2_3c91f0a4e812',
  'JA4Fingerprint:ja4_t13d1516h2_chr_headless',
  'DeviceFingerprint:dev_swiftshader_99b1e4c2',
  'DeviceFingerprint:dev_apple_m3_7712ca',
  'AgentIdentity:ag_perplexity_verified',
  'AgentIdentity:ag_anthropic_research',
  'AgentIdentity:ag_shopcopilot',
  'ASN:14061',
  'ASN:20473',
  'ASN:16509',
  'Endpoint:/catalog/gpu-clusters',
  'Endpoint:/pricing-feed',
  'Endpoint:/articles/agentic-web',
  'Endpoint:/_ag/trap',
  'Verdict:scraper_swarm',
  'Verdict:unverified_agent',
  'Verdict:human',
  'Verdict:verified_agent',
]);

declare global {
  // eslint-disable-next-line no-var
  var __agCloudStateCache:
    | {
        state: CloudState | null;
        fetchedAt: number;
        writeChain: Promise<unknown>;
        heartbeat: WorkerHeartbeat | null;
        heartbeatFetchedAt: number;
        rpsBuckets: Map<string, number[]>;
      }
    | undefined;
}

function getCacheContainer() {
  if (!global.__agCloudStateCache) {
    global.__agCloudStateCache = {
      state: null,
      fetchedAt: 0,
      writeChain: Promise.resolve(),
      heartbeat: null,
      heartbeatFetchedAt: 0,
      rpsBuckets: new Map(),
    };
  }
  return global.__agCloudStateCache;
}

export function isCloudEngineEnabled(): boolean {
  return Boolean(process.env.AG_S3_BUCKET?.trim());
}

function recordAndMeasureRps10s(key: string): number {
  const container = getCacheContainer();
  const now = Date.now();
  const cutoff = now - 10_000;
  const prev = container.rpsBuckets.get(key) || [];
  const next = prev.filter((t) => t >= cutoff);
  next.push(now);
  container.rpsBuckets.set(key, next);
  if (container.rpsBuckets.size > 500) {
    const firstKey = container.rpsBuckets.keys().next().value;
    if (firstKey) container.rpsBuckets.delete(firstKey);
  }
  return Number((next.length / 10).toFixed(2));
}

function syntheticMinuteBaseline(idx: number) {
  const wave = Math.sin(idx * 0.35);
  const burst = idx >= 20 && idx <= 26 ? 1.85 : 1.0;
  const human = Math.round(52 + wave * 11 + (idx % 3) * 4);
  const verified_agent = Math.round(24 + Math.cos(idx * 0.28) * 6);
  const unverified_agent = Math.round(19 + Math.sin(idx * 0.5) * 5);
  const scraper_swarm = Math.round((28 + (idx % 5) * 3) * burst);
  return {
    human,
    verified_agent,
    unverified_agent,
    scraper_swarm,
    throttled_or_blocked: unverified_agent + scraper_swarm,
  };
}

function createInitialKnowledgeGraph(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  // Exact 35-node initial property graph across all 8 labels:
  // 9 Sessions + 7 IPs + 3 ASNs + 3 JA4Fingerprints + 2 DeviceFingerprints + 3 AgentIdentities + 4 Endpoints + 4 Verdicts = 35 nodes
  const nodes: GraphNode[] = [
    // 3 JA4Fingerprints
    {
      id: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771',
      raw_id: 'ja4_t13d1516h2_8daaf6152771',
      label: 'ja4_t13d15…2771',
      type: 'JA4Fingerprint',
      risk: 0.94,
      properties: {
        hash: 'ja4_t13d1516h2_8daaf6152771',
        ip_count: 18,
        session_count: 31,
        risk_score: 0.94,
        tls_stack: 'Python/aiohttp custom cipher order',
      },
    },
    {
      id: 'JA4Fingerprint:ja4_t13d1312h2_3c91f0a4e812',
      raw_id: 'ja4_t13d1312h2_3c91f0a4e812',
      label: 'ja4_t13d13…e812',
      type: 'JA4Fingerprint',
      risk: 0.78,
      properties: {
        hash: 'ja4_t13d1312h2_3c91f0a4e812',
        ip_count: 6,
        session_count: 9,
        risk_score: 0.78,
        tls_stack: 'curl-impersonate Chrome 126',
      },
    },
    {
      id: 'JA4Fingerprint:ja4_t13d1516h2_chr_headless',
      raw_id: 'ja4_t13d1516h2_chr_headless',
      label: 'ja4_t13d15…dless',
      type: 'JA4Fingerprint',
      risk: 0.84,
      properties: {
        hash: 'ja4_t13d1516h2_chr_headless',
        ip_count: 4,
        session_count: 7,
        risk_score: 0.84,
        tls_stack: 'Headless Chromium 126',
      },
    },

    // 2 DeviceFingerprints
    {
      id: 'DeviceFingerprint:dev_swiftshader_99b1e4c2',
      raw_id: 'dev_swiftshader_99b1e4c2',
      label: 'dev_swifts…e4c2',
      type: 'DeviceFingerprint',
      risk: 0.91,
      properties: {
        hash: 'dev_swiftshader_99b1e4c2',
        webgl_renderer: 'Google SwiftShader (Software)',
        software_gl: true,
        ip_count: 9,
        risk_score: 0.91,
      },
    },
    {
      id: 'DeviceFingerprint:dev_apple_m3_7712ca',
      raw_id: 'dev_apple_m3_7712ca',
      label: 'dev_apple_m3',
      type: 'DeviceFingerprint',
      risk: 0.08,
      properties: {
        hash: 'dev_apple_m3_7712ca',
        webgl_renderer: 'ANGLE (Apple, Apple M3, OpenGL 4.1)',
        software_gl: false,
        ip_count: 1,
        risk_score: 0.08,
      },
    },

    // 9 Sessions
    {
      id: 'Session:ses_9b02e81c44d3',
      raw_id: 'ses_9b02e81c44d3',
      label: 'ses_9b02e8',
      type: 'Session',
      risk: 0.94,
      properties: {
        id: 'ses_9b02e81c44d3',
        site_id: 'demo.agendetect.com',
        classification: 'scraper_swarm',
        risk_score: 0.94,
        request_count: 47,
        pointer_entropy: 0,
        webdriver: true,
        ua: 'Mozilla/5.0 Chrome/126.0.0.0 (Spoofed)',
      },
    },
    {
      id: 'Session:ses_swarm_22d19b',
      raw_id: 'ses_swarm_22d19b',
      label: 'ses_swarm_22',
      type: 'Session',
      risk: 0.98,
      properties: {
        id: 'ses_swarm_22d19b',
        site_id: 'demo.agendetect.com',
        classification: 'scraper_swarm',
        risk_score: 0.98,
        request_count: 63,
        pointer_entropy: 0,
        webdriver: true,
        ua: 'Mozilla/5.0 Chrome/126.0.0.0 (Spoofed)',
      },
    },
    {
      id: 'Session:ses_swarm_44a81f',
      raw_id: 'ses_swarm_44a81f',
      label: 'ses_swarm_44',
      type: 'Session',
      risk: 0.93,
      properties: {
        id: 'ses_swarm_44a81f',
        site_id: 'demo.agendetect.com',
        classification: 'scraper_swarm',
        risk_score: 0.93,
        request_count: 39,
        pointer_entropy: 0,
        webdriver: true,
      },
    },
    {
      id: 'Session:ses_7c41d9a20f1e',
      raw_id: 'ses_7c41d9a20f1e',
      label: 'ses_7c41d9',
      type: 'Session',
      risk: 0.68,
      properties: {
        id: 'ses_7c41d9a20f1e',
        site_id: 'demo.agendetect.com',
        classification: 'unverified_agent',
        risk_score: 0.68,
        request_count: 14,
        pointer_entropy: 0,
        webdriver: false,
        ua: 'Mozilla/5.0 Chrome/126.0.0.0',
      },
    },
    {
      id: 'Session:ses_51fd83a09e22',
      raw_id: 'ses_51fd83a09e22',
      label: 'ses_51fd83',
      type: 'Session',
      risk: 0.71,
      properties: {
        id: 'ses_51fd83a09e22',
        site_id: 'demo.agendetect.com',
        classification: 'unverified_agent',
        risk_score: 0.71,
        request_count: 19,
        pointer_entropy: 0.14,
        webdriver: true,
        ua: 'Mozilla/5.0 HeadlessChrome/126.0.0.0',
      },
    },
    {
      id: 'Session:ses_3e90a2b71c08',
      raw_id: 'ses_3e90a2b71c08',
      label: 'ses_3e90a2',
      type: 'Session',
      risk: 0.18,
      properties: {
        id: 'ses_3e90a2b71c08',
        site_id: 'demo.agendetect.com',
        classification: 'human',
        risk_score: 0.18,
        request_count: 6,
        pointer_entropy: 3.64,
        webdriver: false,
      },
    },
    {
      id: 'Session:ses_perp_881a2c',
      raw_id: 'ses_perp_881a2c',
      label: 'ses_perp_88',
      type: 'Session',
      risk: 0.08,
      properties: {
        id: 'ses_perp_881a2c',
        site_id: 'demo.agendetect.com',
        classification: 'verified_agent',
        risk_score: 0.08,
        request_count: 9,
      },
    },
    {
      id: 'Session:ses_claude_419f0e',
      raw_id: 'ses_claude_419f0e',
      label: 'ses_claude_41',
      type: 'Session',
      risk: 0.06,
      properties: {
        id: 'ses_claude_419f0e',
        site_id: 'demo.agendetect.com',
        classification: 'verified_agent',
        risk_score: 0.06,
        request_count: 5,
      },
    },
    {
      id: 'Session:ses_shop_662e1a',
      raw_id: 'ses_shop_662e1a',
      label: 'ses_shop_66',
      type: 'Session',
      risk: 0.09,
      properties: {
        id: 'ses_shop_662e1a',
        site_id: 'demo.agendetect.com',
        classification: 'verified_agent',
        risk_score: 0.09,
        request_count: 7,
      },
    },

    // 7 IPs
    {
      id: 'IP:159.89.214.41',
      raw_id: '159.89.214.41',
      label: '159.89.214.41',
      type: 'IP',
      risk: 0.93,
      properties: { addr: '159.89.214.41', risk_score: 0.93 },
    },
    {
      id: 'IP:167.99.118.92',
      raw_id: '167.99.118.92',
      label: '167.99.118.92',
      type: 'IP',
      risk: 0.96,
      properties: { addr: '167.99.118.92', risk_score: 0.96 },
    },
    {
      id: 'IP:45.76.192.14',
      raw_id: '45.76.192.14',
      label: '45.76.192.14',
      type: 'IP',
      risk: 0.91,
      properties: { addr: '45.76.192.14', risk_score: 0.91 },
    },
    {
      id: 'IP:198.199.74.12',
      raw_id: '198.199.74.12',
      label: '198.199.74.12',
      type: 'IP',
      risk: 0.78,
      properties: { addr: '198.199.74.12', risk_score: 0.78 },
    },
    {
      id: 'IP:143.198.52.109',
      raw_id: '143.198.52.109',
      label: '143.198.52.109',
      type: 'IP',
      risk: 0.68,
      properties: { addr: '143.198.52.109', risk_score: 0.68 },
    },
    {
      id: 'IP:185.213.154.68',
      raw_id: '185.213.154.68',
      label: '185.213.154.68',
      type: 'IP',
      risk: 0.35,
      properties: { addr: '185.213.154.68', risk_score: 0.35 },
    },
    {
      id: 'IP:34.198.71.14',
      raw_id: '34.198.71.14',
      label: '34.198.71.14',
      type: 'IP',
      risk: 0.12,
      properties: { addr: '34.198.71.14', risk_score: 0.12 },
    },

    // 3 ASNs
    {
      id: 'ASN:14061',
      raw_id: '14061',
      label: 'AS14061 DigitalOcean',
      type: 'ASN',
      risk: 0.72,
      properties: { number: 14061, org: 'DigitalOcean, LLC', is_hosting: true },
    },
    {
      id: 'ASN:20473',
      raw_id: '20473',
      label: 'AS20473 Vultr',
      type: 'ASN',
      risk: 0.74,
      properties: { number: 20473, org: 'The Constant Company (Vultr)', is_hosting: true },
    },
    {
      id: 'ASN:16509',
      raw_id: '16509',
      label: 'AS16509 AWS',
      type: 'ASN',
      risk: 0.25,
      properties: { number: 16509, org: 'Amazon.com, Inc.', is_hosting: true },
    },

    // 3 AgentIdentities
    {
      id: 'AgentIdentity:ag_perplexity_verified',
      raw_id: 'ag_perplexity_verified',
      label: 'PerplexityBot/2.0',
      type: 'AgentIdentity',
      risk: 0.05,
      properties: {
        id: 'ag_perplexity_verified',
        operator: 'Perplexity AI',
        agent_name: 'PerplexityBot-Verified/2.0',
        purpose: 'rag_grounding',
        max_rps: 15,
        verified: true,
      },
    },
    {
      id: 'AgentIdentity:ag_anthropic_research',
      raw_id: 'ag_anthropic_research',
      label: 'Claude-Research/1.4',
      type: 'AgentIdentity',
      risk: 0.05,
      properties: {
        id: 'ag_anthropic_research',
        operator: 'Anthropic',
        agent_name: 'Claude-Research-Agent/1.4',
        purpose: 'user_delegated_browsing',
        max_rps: 10,
        verified: true,
      },
    },
    {
      id: 'AgentIdentity:ag_shopcopilot',
      raw_id: 'ag_shopcopilot',
      label: 'ShopCopilot/3.1',
      type: 'AgentIdentity',
      risk: 0.06,
      properties: {
        id: 'ag_shopcopilot',
        operator: 'ShopCopilot Labs',
        agent_name: 'ShopCopilot-PriceCheck/3.1',
        purpose: 'commerce_comparison',
        max_rps: 8,
        verified: true,
      },
    },

    // 4 Endpoints
    {
      id: 'Endpoint:/catalog/gpu-clusters',
      raw_id: '/catalog/gpu-clusters',
      label: '/catalog/gpu-clusters',
      type: 'Endpoint',
      risk: 0.3,
      properties: { path: '/catalog/gpu-clusters', site_id: 'demo.agendetect.com', is_trap: false },
    },
    {
      id: 'Endpoint:/pricing-feed',
      raw_id: '/pricing-feed',
      label: '/pricing-feed',
      type: 'Endpoint',
      risk: 0.42,
      properties: { path: '/pricing-feed', site_id: 'demo.agendetect.com', is_trap: false },
    },
    {
      id: 'Endpoint:/articles/agentic-web',
      raw_id: '/articles/agentic-web',
      label: '/articles/agentic-web',
      type: 'Endpoint',
      risk: 0.12,
      properties: {
        path: '/articles/agentic-web',
        site_id: 'demo.agendetect.com',
        is_trap: false,
      },
    },
    {
      id: 'Endpoint:/_ag/trap',
      raw_id: '/_ag/trap',
      label: '/_ag/trap (Honeypot)',
      type: 'Endpoint',
      risk: 0.99,
      properties: { path: '/_ag/trap', site_id: 'demo.agendetect.com', is_trap: true },
    },

    // 4 Verdicts
    {
      id: 'Verdict:scraper_swarm',
      raw_id: 'scraper_swarm',
      label: 'Verdict: scraper_swarm',
      type: 'Verdict',
      risk: 0.95,
      properties: { label: 'scraper_swarm' },
    },
    {
      id: 'Verdict:unverified_agent',
      raw_id: 'unverified_agent',
      label: 'Verdict: unverified_agent',
      type: 'Verdict',
      risk: 0.72,
      properties: { label: 'unverified_agent' },
    },
    {
      id: 'Verdict:human',
      raw_id: 'human',
      label: 'Verdict: human',
      type: 'Verdict',
      risk: 0.08,
      properties: { label: 'human' },
    },
    {
      id: 'Verdict:verified_agent',
      raw_id: 'verified_agent',
      label: 'Verdict: verified_agent',
      type: 'Verdict',
      risk: 0.05,
      properties: { label: 'verified_agent' },
    },
  ];

  const edges: GraphEdge[] = [
    { id: 'e1', source: 'Session:ses_9b02e81c44d3', target: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771', type: 'USED_TLS', properties: {} },
    { id: 'e2', source: 'Session:ses_swarm_22d19b', target: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771', type: 'USED_TLS', properties: {} },
    { id: 'e3', source: 'Session:ses_swarm_44a81f', target: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771', type: 'USED_TLS', properties: {} },
    { id: 'e4', source: 'Session:ses_9b02e81c44d3', target: 'DeviceFingerprint:dev_swiftshader_99b1e4c2', type: 'USED_DEVICE', properties: {} },
    { id: 'e5', source: 'Session:ses_swarm_22d19b', target: 'DeviceFingerprint:dev_swiftshader_99b1e4c2', type: 'USED_DEVICE', properties: {} },
    { id: 'e6', source: 'Session:ses_51fd83a09e22', target: 'DeviceFingerprint:dev_swiftshader_99b1e4c2', type: 'USED_DEVICE', properties: {} },
    { id: 'e7', source: 'Session:ses_51fd83a09e22', target: 'JA4Fingerprint:ja4_t13d1516h2_chr_headless', type: 'USED_TLS', properties: {} },
    { id: 'e8', source: 'Session:ses_9b02e81c44d3', target: 'IP:159.89.214.41', type: 'FROM_IP', properties: {} },
    { id: 'e9', source: 'Session:ses_swarm_22d19b', target: 'IP:167.99.118.92', type: 'FROM_IP', properties: {} },
    { id: 'e10', source: 'Session:ses_swarm_44a81f', target: 'IP:45.76.192.14', type: 'FROM_IP', properties: {} },
    { id: 'e11', source: 'Session:ses_51fd83a09e22', target: 'IP:198.199.74.12', type: 'FROM_IP', properties: {} },
    { id: 'e12', source: 'IP:159.89.214.41', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    { id: 'e13', source: 'IP:167.99.118.92', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    { id: 'e14', source: 'IP:198.199.74.12', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    { id: 'e15', source: 'IP:45.76.192.14', target: 'ASN:20473', type: 'IN_ASN', properties: {} },
    { id: 'e16', source: 'Session:ses_9b02e81c44d3', target: 'Endpoint:/catalog/gpu-clusters', type: 'HIT', properties: { status: 403, method: 'GET' } },
    { id: 'e17', source: 'Session:ses_9b02e81c44d3', target: 'Endpoint:/pricing-feed', type: 'HIT', properties: { status: 403, method: 'GET' } },
    { id: 'e18', source: 'Session:ses_swarm_22d19b', target: 'Endpoint:/_ag/trap', type: 'HIT', properties: { status: 403, method: 'GET' } },
    { id: 'e19', source: 'Session:ses_9b02e81c44d3', target: 'Verdict:scraper_swarm', type: 'ADJUDICATED_AS', properties: { confidence: 0.96, source: 'llm', model: 'gemma4:12b' } },
    { id: 'e20', source: 'Session:ses_51fd83a09e22', target: 'Verdict:unverified_agent', type: 'ADJUDICATED_AS', properties: { confidence: 0.86, source: 'llm', rule_hint: 'THROTTLE' } },
    { id: 'e21', source: 'Session:ses_7c41d9a20f1e', target: 'JA4Fingerprint:ja4_t13d1312h2_3c91f0a4e812', type: 'USED_TLS', properties: {} },
    { id: 'e22', source: 'Session:ses_7c41d9a20f1e', target: 'IP:143.198.52.109', type: 'FROM_IP', properties: {} },
    { id: 'e23', source: 'IP:143.198.52.109', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    { id: 'e24', source: 'Session:ses_7c41d9a20f1e', target: 'Endpoint:/pricing-feed', type: 'HIT', properties: { status: 200, method: 'GET' } },
    { id: 'e25', source: 'Session:ses_7c41d9a20f1e', target: 'Endpoint:/catalog/gpu-clusters', type: 'HIT', properties: { status: 200, method: 'GET' } },
    { id: 'e26', source: 'Session:ses_7c41d9a20f1e', target: 'Verdict:unverified_agent', type: 'ADJUDICATED_AS', properties: { confidence: 0.92, source: 'llm', rule_hint: 'SERVE_LITE' } },
    { id: 'e27', source: 'Session:ses_3e90a2b71c08', target: 'IP:185.213.154.68', type: 'FROM_IP', properties: {} },
    { id: 'e28', source: 'Session:ses_3e90a2b71c08', target: 'DeviceFingerprint:dev_apple_m3_7712ca', type: 'USED_DEVICE', properties: {} },
    { id: 'e29', source: 'Session:ses_3e90a2b71c08', target: 'Endpoint:/articles/agentic-web', type: 'HIT', properties: { status: 200, method: 'GET' } },
    { id: 'e30', source: 'Session:ses_3e90a2b71c08', target: 'Verdict:human', type: 'ADJUDICATED_AS', properties: { confidence: 0.88, source: 'llm' } },
    { id: 'e31', source: 'Session:ses_perp_881a2c', target: 'AgentIdentity:ag_perplexity_verified', type: 'CLAIMED_ID', properties: {} },
    { id: 'e32', source: 'Session:ses_perp_881a2c', target: 'IP:34.198.71.14', type: 'FROM_IP', properties: {} },
    { id: 'e33', source: 'IP:34.198.71.14', target: 'ASN:16509', type: 'IN_ASN', properties: {} },
    { id: 'e34', source: 'Session:ses_perp_881a2c', target: 'Endpoint:/articles/agentic-web', type: 'HIT', properties: { status: 200, method: 'GET' } },
    { id: 'e35', source: 'Session:ses_perp_881a2c', target: 'Verdict:verified_agent', type: 'ADJUDICATED_AS', properties: { confidence: 0.99, source: 'edge' } },
    { id: 'e36', source: 'Session:ses_claude_419f0e', target: 'AgentIdentity:ag_anthropic_research', type: 'CLAIMED_ID', properties: {} },
    { id: 'e37', source: 'Session:ses_claude_419f0e', target: 'Endpoint:/articles/agentic-web', type: 'HIT', properties: { status: 200, method: 'GET' } },
    { id: 'e38', source: 'Session:ses_shop_662e1a', target: 'AgentIdentity:ag_shopcopilot', type: 'CLAIMED_ID', properties: {} },
    { id: 'e39', source: 'Session:ses_shop_662e1a', target: 'Endpoint:/pricing-feed', type: 'HIT', properties: { status: 200, method: 'GET' } },
  ];

  return { nodes, edges };
}

export function createInitialCloudState(): CloudState {
  const now = Date.now();
  const minuteKeys = getLastMinuteKeys(30);
  const minute_buckets: Record<string, Omit<MinuteBucket, 'minute' | 'label'>> = {};
  minuteKeys.forEach((m, idx) => {
    minute_buckets[m.minute] = syntheticMinuteBaseline(idx);
  });

  const staticAgents = loadStaticPublicKeys().map((k) => ({ ...k, built_in: true }));

  const clusters: ActiveCluster[] = [
    {
      cluster_id: 'clu_ja4_8daaf615',
      fingerprint_type: 'ja4',
      fingerprint_hash: 'ja4_t13d1516h2_8daaf6152771',
      distinct_ips: 18,
      distinct_sessions: 31,
      sample_ips: ['159.89.214.41', '167.99.118.92', '45.76.192.14', '138.197.88.203'],
      top_endpoints: ['/catalog/gpu-clusters', '/pricing-feed', '/api/inventory/h200'],
      risk_score: 0.94,
      classification: 'scraper_swarm',
      reason: '18 rotating hosting-ASN IPs sharing identical Python TLS JA4 & zero pointer entropy',
      updated_at: now - 4200,
    },
    {
      cluster_id: 'clu_dev_99b1e4c2',
      fingerprint_type: 'device',
      fingerprint_hash: 'dev_swiftshader_99b1e4c2',
      distinct_ips: 9,
      distinct_sessions: 14,
      sample_ips: ['198.199.74.12', '104.238.141.55', '64.227.19.87'],
      top_endpoints: ['/articles/agentic-web', '/catalog/inference-nodes', '/_ag/trap'],
      risk_score: 0.91,
      classification: 'scraper_swarm',
      reason: 'Headless Chromium SwiftShader WebGL fingerprint fanned out across 9 datacenter IPs',
      updated_at: now - 11_000,
    },
    {
      cluster_id: 'clu_ja4_curl_imp',
      fingerprint_type: 'ja4',
      fingerprint_hash: 'ja4_t13d1312h2_3c91f0a4e812',
      distinct_ips: 6,
      distinct_sessions: 9,
      sample_ips: ['143.198.52.109', '165.227.201.34', '147.182.190.77'],
      top_endpoints: ['/pricing-feed', '/catalog/gpu-clusters?page=2'],
      risk_score: 0.78,
      classification: 'unverified_agent',
      reason: 'curl-impersonate TLS signature spoofing Chrome 126 UA without Sec-Fetch coherence',
      updated_at: now - 23_000,
    },
  ];

  const recent_verdicts: VerdictRecord[] = [
    {
      session_id: 'ses_7c41d9a20f1e',
      classification: 'unverified_agent',
      confidence: 0.92,
      reasoning:
        'Session traversed 11 paginated /catalog/gpu-clusters?page=* routes at fixed 410ms cadence with Chrome/126 UA, zero DOM pointer telemetry beacon, and missing Sec-Fetch-User headers. Behavioral signature matches autonomous RAG price-harvesting agent omitting RFC 9421 Agent-Identity.',
      rule_hint: 'SERVE_LITE',
      source: 'llm',
      model: 'gemma4:12b',
      gpu_name: 'NVIDIA GeForce RTX 3080',
      worker_id: 'rtx3080-home-01',
      latency_ms: 384,
      ts_ms: now - 9_500,
      ip: '143.198.52.109',
      ja4: 'ja4_t13d1312h2_3c91f0a4e812',
      sample_paths: [
        '/catalog/gpu-clusters?page=1',
        '/catalog/gpu-clusters?page=2',
        '/pricing-feed',
      ],
    },
    {
      session_id: 'ses_9b02e81c44d3',
      classification: 'scraper_swarm',
      confidence: 0.96,
      reasoning:
        '2-hop Knowledge Graph neighborhood reveals JA4 ja4_t13d1516h2_8daaf6152771 shared across 18 distinct AS14061/AS20473 hosting IPs within 90 seconds, coupled with a honeypot /_ag/trap traversal.',
      rule_hint: 'BLOCK',
      source: 'llm',
      model: 'gemma4:12b',
      gpu_name: 'NVIDIA GeForce RTX 3080',
      worker_id: 'rtx3080-home-01',
      latency_ms: 312,
      ts_ms: now - 28_000,
      ip: '159.89.214.41',
      ja4: 'ja4_t13d1516h2_8daaf6152771',
      sample_paths: ['/catalog/gpu-clusters', '/_ag/trap', '/pricing-feed'],
    },
    {
      session_id: 'ses_3e90a2b71c08',
      classification: 'human',
      confidence: 0.88,
      reasoning:
        'Initial risk 0.46 triggered by privacy VPN exit IP (Mullvad AS39351), but delayed beacon delivered organic pointer Shannon entropy (3.64 bits), Apple M3 ANGLE WebGL renderer, and natural dwell time (14.2s) on /articles/agentic-web.',
      rule_hint: 'ALLOW',
      source: 'llm',
      model: 'gemma4:12b',
      gpu_name: 'NVIDIA GeForce RTX 3080',
      worker_id: 'rtx3080-home-01',
      latency_ms: 429,
      ts_ms: now - 54_000,
      ip: '185.213.154.68',
      ja4: 'ja4_t13d1516h2_safari17_9f1a',
      sample_paths: ['/', '/articles/agentic-web', '/docs'],
    },
    {
      session_id: 'ses_51fd83a09e22',
      classification: 'unverified_agent',
      confidence: 0.86,
      reasoning:
        'Headless Playwright browser detected via SwiftShader software GL and linear synthetic scroll cadence across product detail URLs. Candidate for THROTTLE + RFC 9421 self-identification Link header.',
      rule_hint: 'THROTTLE',
      source: 'llm',
      model: 'gemma4:12b',
      gpu_name: 'NVIDIA GeForce RTX 3080',
      worker_id: 'rtx3080-home-01',
      latency_ms: 356,
      ts_ms: now - 92_000,
      ip: '198.199.74.12',
      ja4: 'ja4_t13d1516h2_chr_headless',
      sample_paths: ['/catalog/inference-nodes', '/pricing-feed'],
    },
  ];

  const recent_events: RecentEvent[] = [
    {
      event_id: 'evt_seed_901a',
      ts_ms: now - 1200,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_perp_881a2c',
      ip: '34.198.71.14',
      asn: 'AS16509',
      asn_org: 'Amazon.com, Inc.',
      ja4: 'ja4_t13d1516h2_perp_sdk20',
      agent_id: 'ag_perplexity_verified',
      agent_operator: 'Perplexity AI',
      agent_purpose: 'rag_grounding',
      agent_verified: true,
      method: 'GET',
      path: '/articles/agentic-web',
      status: 200,
      edge_latency_us: 482,
      risk_score: 0.08,
      classification: 'verified_agent',
      action: 'ALLOW',
      intended_action: 'ALLOW',
      shadow_mode: false,
      reasons: ['rfc9421_ed25519_verified', 'within_declared_rps_15'],
    },
    {
      event_id: 'evt_seed_901b',
      ts_ms: now - 2400,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_9b02e81c44d3',
      ip: '159.89.214.41',
      asn: 'AS14061',
      asn_org: 'DigitalOcean, LLC',
      ja4: 'ja4_t13d1516h2_8daaf6152771',
      device_fp: 'dev_swiftshader_99b1e4c2',
      method: 'GET',
      path: '/catalog/gpu-clusters',
      status: 403,
      edge_latency_us: 390,
      risk_score: 0.94,
      classification: 'scraper_swarm',
      action: 'BLOCK',
      intended_action: 'BLOCK',
      shadow_mode: false,
      reasons: ['hot_cache_ja4_swarm_fanout_18_ips', 'datacenter_asn'],
    },
    {
      event_id: 'evt_seed_901c',
      ts_ms: now - 3700,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_hum_91f4a0',
      ip: '73.162.41.198',
      asn: 'AS7922',
      asn_org: 'Comcast Cable Communications',
      ja4: 'ja4_t13d1516h2_chr126_mac',
      device_fp: 'dev_83ab901c22f1',
      method: 'GET',
      path: '/demo-store',
      status: 200,
      edge_latency_us: 518,
      risk_score: 0.09,
      classification: 'human',
      action: 'ALLOW',
      intended_action: 'ALLOW',
      shadow_mode: false,
      pointer_entropy: 3.72,
      webdriver: false,
      reasons: ['coherent_browser_sec_headers', 'high_pointer_entropy_beacon'],
    },
    {
      event_id: 'evt_seed_901d',
      ts_ms: now - 5100,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_7c41d9a20f1e',
      ip: '143.198.52.109',
      asn: 'AS14061',
      asn_org: 'DigitalOcean, LLC',
      ja4: 'ja4_t13d1312h2_3c91f0a4e812',
      method: 'GET',
      path: '/pricing-feed',
      status: 200,
      edge_latency_us: 615,
      risk_score: 0.68,
      classification: 'unverified_agent',
      action: 'THROTTLE',
      intended_action: 'THROTTLE',
      shadow_mode: false,
      reasons: ['spoofed_chrome_ua_missing_sec_fetch', 'no_telemetry_beacon'],
    },
    {
      event_id: 'evt_seed_901e',
      ts_ms: now - 6900,
      site_id: 'agendetect.com',
      session_id: 'ses_claude_419f0e',
      ip: '52.41.189.22',
      asn: 'AS16509',
      asn_org: 'Amazon.com, Inc.',
      ja4: 'ja4_t13d1516h2_anth_res14',
      agent_id: 'ag_anthropic_research',
      agent_operator: 'Anthropic',
      agent_purpose: 'user_delegated_browsing',
      agent_verified: true,
      method: 'GET',
      path: '/.well-known/agent-policy.json',
      status: 200,
      edge_latency_us: 461,
      risk_score: 0.06,
      classification: 'verified_agent',
      action: 'ALLOW',
      intended_action: 'ALLOW',
      shadow_mode: false,
      reasons: ['rfc9421_ed25519_verified', 'within_declared_rps_10'],
    },
    {
      event_id: 'evt_seed_901f',
      ts_ms: now - 8300,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_swarm_22d19b',
      ip: '167.99.118.92',
      asn: 'AS14061',
      asn_org: 'DigitalOcean, LLC',
      ja4: 'ja4_t13d1516h2_8daaf6152771',
      device_fp: 'dev_swiftshader_99b1e4c2',
      method: 'GET',
      path: '/_ag/trap',
      status: 403,
      edge_latency_us: 344,
      risk_score: 0.98,
      classification: 'scraper_swarm',
      action: 'BLOCK',
      intended_action: 'BLOCK',
      shadow_mode: false,
      reasons: ['honeypot_trap_triggered', 'ja4_swarm_cluster'],
    },
    {
      event_id: 'evt_seed_901g',
      ts_ms: now - 10400,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_shop_662e1a',
      ip: '35.232.91.105',
      asn: 'AS15169',
      asn_org: 'Google Cloud',
      ja4: 'ja4_t13d1516h2_shopcop31',
      agent_id: 'ag_shopcopilot',
      agent_operator: 'ShopCopilot Labs',
      agent_purpose: 'commerce_comparison',
      agent_verified: true,
      method: 'GET',
      path: '/demo-store?format=lite',
      status: 200,
      edge_latency_us: 509,
      risk_score: 0.09,
      classification: 'verified_agent',
      action: 'SERVE_LITE',
      intended_action: 'SERVE_LITE',
      shadow_mode: false,
      reasons: ['rfc9421_ed25519_verified', 'markdown_lite_negotiated'],
    },
    {
      event_id: 'evt_seed_901h',
      ts_ms: now - 12900,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_3e90a2b71c08',
      ip: '185.213.154.68',
      asn: 'AS39351',
      asn_org: '31173 Services AB',
      ja4: 'ja4_t13d1516h2_safari17_9f1a',
      device_fp: 'dev_apple_m3_7712ca',
      method: 'GET',
      path: '/articles/agentic-web',
      status: 200,
      edge_latency_us: 542,
      risk_score: 0.18,
      classification: 'human',
      action: 'ALLOW',
      intended_action: 'ALLOW',
      shadow_mode: false,
      pointer_entropy: 3.64,
      webdriver: false,
      reasons: ['llm_tier3_cleared_human', 'high_pointer_entropy_beacon'],
    },
  ];

  const sites: RegisteredSite[] = [
    {
      site_id: 'agendetect.com',
      domain: 'agendetect.com',
      name: 'AgenDetect Control Plane & Protocol Portal',
      upstream_url: 'https://agendetect.com',
      mode: 'active',
      created_at: now - 86400_000 * 21,
      built_in: true,
    },
    {
      site_id: 'demo.agendetect.com',
      domain: 'demo.agendetect.com',
      name: 'Meridian Compute & Research (Protected Storefront)',
      upstream_url: 'https://agendetect.com/demo-store',
      mode: 'active',
      created_at: now - 86400_000 * 14,
      built_in: true,
    },
  ];

  const risk_cache: Record<string, RiskCacheEntry> = {
    'ja4:ja4_t13d1516h2_8daaf6152771': {
      score: 0.94,
      classification: 'scraper_swarm',
      action: 'BLOCK',
      source: 'graph',
      reason: 'ja4_swarm_fanout_18_ips',
      updated_at: now,
    },
    'device:dev_swiftshader_99b1e4c2': {
      score: 0.91,
      classification: 'scraper_swarm',
      action: 'BLOCK',
      source: 'graph',
      reason: 'swiftshader_device_fanout_9_ips',
      updated_at: now,
    },
  };

  return {
    version: 1,
    updated_at: now,
    policy: structuredClone(DEFAULT_POLICY),
    totals: {
      total_requests: 148_920,
      human: 64_310,
      verified_agent: 29_480,
      unverified_agent: 21_740,
      scraper_swarm: 33_390,
      actions: {
        ALLOW: 88_120,
        SERVE_LITE: 11_490,
        THROTTLE: 15_830,
        CHALLENGE: 4_190,
        BLOCK: 29_290,
      },
      tier3_adjudications: 1_842,
      bandwidth_saved_bytes: 942_518_400,
      avg_latency_us: 468,
      latency_us_sum: 468 * 1000,
      latency_count: 1000,
    },
    minute_buckets,
    clusters,
    recent_events,
    recent_verdicts,
    registry: {
      sites,
      agents: staticAgents,
    },
    graph: createInitialKnowledgeGraph(),
    risk_cache,
    session_telemetry: {},
    pending_gpu_jobs: [],
    last_auto_sim_ms: 0,
    auto_sim_seq: 0,
    waitlist_count: 142,
  };
}

function normalizeLoadedState(raw: CloudState): CloudState {
  const staticAgents = loadStaticPublicKeys().map((k) => ({ ...k, built_in: true }));
  const agentMap = new Map<string, AgentKeyPublic>();
  for (const a of staticAgents) agentMap.set(a.agent_id, a);
  for (const a of raw.registry?.agents || []) {
    agentMap.set(a.agent_id, {
      ...a,
      built_in: agentMap.get(a.agent_id)?.built_in || Boolean(a.built_in),
    });
  }

  const sites = Array.isArray(raw.registry?.sites) && raw.registry.sites.length > 0
    ? raw.registry.sites
    : createInitialCloudState().registry.sites;

  return {
    ...raw,
    policy: raw.policy || structuredClone(DEFAULT_POLICY),
    minute_buckets: raw.minute_buckets || {},
    clusters: Array.isArray(raw.clusters) ? raw.clusters : [],
    recent_events: Array.isArray(raw.recent_events) ? raw.recent_events : [],
    recent_verdicts: Array.isArray(raw.recent_verdicts) ? raw.recent_verdicts : [],
    registry: {
      sites,
      agents: Array.from(agentMap.values()),
    },
    graph:
      raw.graph && Array.isArray(raw.graph.nodes) && Array.isArray(raw.graph.edges)
        ? raw.graph
        : createInitialKnowledgeGraph(),
    risk_cache: raw.risk_cache || {},
    session_telemetry: raw.session_telemetry || {},
    pending_gpu_jobs: Array.isArray(raw.pending_gpu_jobs) ? raw.pending_gpu_jobs : [],
    last_auto_sim_ms: Number(raw.last_auto_sim_ms || 0),
    auto_sim_seq: Number(raw.auto_sim_seq || 0),
    waitlist_count: Number(raw.waitlist_count || 142),
  };
}

function pruneStateCaps(state: CloudState): void {
  const now = Date.now();

  if (state.recent_events.length > MAX_RECENT_EVENTS) {
    state.recent_events.length = MAX_RECENT_EVENTS;
  }
  if (state.recent_verdicts.length > MAX_RECENT_VERDICTS) {
    state.recent_verdicts.length = MAX_RECENT_VERDICTS;
  }
  if (state.pending_gpu_jobs.length > MAX_PENDING_JOBS) {
    // Keep leased jobs first, trim oldest pending jobs
    const leased = state.pending_gpu_jobs.filter((j) => j.status === 'leased');
    const pending = state.pending_gpu_jobs.filter((j) => j.status === 'pending');
    state.pending_gpu_jobs = [...leased, ...pending.slice(-(MAX_PENDING_JOBS - leased.length))].slice(
      0,
      MAX_PENDING_JOBS
    );
  }

  // Keep only last 45 minute buckets
  const keepMinutes = new Set(getLastMinuteKeys(45).map((m) => m.minute));
  for (const k of Object.keys(state.minute_buckets)) {
    if (!keepMinutes.has(k)) {
      delete state.minute_buckets[k];
    }
  }

  // Expire risk_cache older than 30 min (except permanent swarm hubs) and cap at 250
  const riskKeys = Object.keys(state.risk_cache);
  if (riskKeys.length > 250) {
    const sorted = riskKeys.sort(
      (a, b) => (state.risk_cache[b]?.updated_at || 0) - (state.risk_cache[a]?.updated_at || 0)
    );
    for (const k of sorted.slice(220)) {
      delete state.risk_cache[k];
    }
  } else {
    for (const k of riskKeys) {
      const entry = state.risk_cache[k];
      if (entry && entry.source !== 'graph' && now - entry.updated_at > 1800_000) {
        delete state.risk_cache[k];
      }
    }
  }

  // Cap session_telemetry at 200
  const telKeys = Object.keys(state.session_telemetry);
  if (telKeys.length > 200) {
    const sorted = telKeys.sort(
      (a, b) =>
        (state.session_telemetry[b]?.updated_at || 0) -
        (state.session_telemetry[a]?.updated_at || 0)
    );
    for (const k of sorted.slice(160)) {
      delete state.session_telemetry[k];
    }
  }

  // Cap Knowledge Graph nodes at ~120 and edges at ~180 while protecting core hubs
  if (state.graph.nodes.length > MAX_GRAPH_NODES) {
    const protectedNodes = state.graph.nodes.filter((n) => PROTECTED_GRAPH_NODE_IDS.has(n.id));
    const dynamicNodes = state.graph.nodes.filter((n) => !PROTECTED_GRAPH_NODE_IDS.has(n.id));
    const keptDynamic = dynamicNodes.slice(-(MAX_GRAPH_NODES - protectedNodes.length));
    state.graph.nodes = [...protectedNodes, ...keptDynamic];
  }

  const validNodeIds = new Set(state.graph.nodes.map((n) => n.id));
  state.graph.edges = state.graph.edges.filter(
    (e) => validNodeIds.has(e.source) && validNodeIds.has(e.target)
  );
  if (state.graph.edges.length > MAX_GRAPH_EDGES) {
    const coreEdges = state.graph.edges.slice(0, 39);
    const liveEdges = state.graph.edges.slice(-(MAX_GRAPH_EDGES - coreEdges.length));
    const dedup = new Map<string, GraphEdge>();
    for (const e of [...coreEdges, ...liveEdges]) {
      dedup.set(`${e.source}->${e.type}->${e.target}`, e);
    }
    state.graph.edges = Array.from(dedup.values()).slice(0, MAX_GRAPH_EDGES);
  }
}

export async function getCloudState(forceFresh = false): Promise<CloudState> {
  const container = getCacheContainer();
  const now = Date.now();

  if (!forceFresh && container.state && now - container.fetchedAt < READ_CACHE_TTL_MS) {
    return container.state;
  }

  if (!isS3Configured()) {
    if (!container.state) {
      container.state = createInitialCloudState();
      container.fetchedAt = now;
    }
    return container.state;
  }

  try {
    const remote = await s3GetJson<CloudState>('state.json');
    if (remote && typeof remote === 'object' && remote.totals) {
      const normalized = normalizeLoadedState(remote);
      container.state = normalized;
      container.fetchedAt = Date.now();
      return normalized;
    }

    const seeded = createInitialCloudState();
    await s3PutJson('state.json', seeded);
    container.state = seeded;
    container.fetchedAt = Date.now();
    return seeded;
  } catch {
    if (container.state) return container.state;
    const fallback = createInitialCloudState();
    container.state = fallback;
    container.fetchedAt = Date.now();
    return fallback;
  }
}

export async function mutateCloudState<R>(
  mutator: (state: CloudState) => R | Promise<R>,
  options?: { forceFreshRead?: boolean; skipWriteIfFalse?: (res: R) => boolean }
): Promise<{ state: CloudState; result: R }> {
  const container = getCacheContainer();

  const run = async (): Promise<{ state: CloudState; result: R }> => {
    const state = await getCloudState(Boolean(options?.forceFreshRead));
    const result = await mutator(state);

    if (options?.skipWriteIfFalse && options.skipWriteIfFalse(result)) {
      return { state, result };
    }

    state.updated_at = Date.now();
    pruneStateCaps(state);
    container.state = state;
    container.fetchedAt = state.updated_at;

    if (isS3Configured()) {
      try {
        await s3PutJson('state.json', state);
      } catch {
        // Keep mutated state in memory if S3 has a transient hiccup
      }
    }

    return { state, result };
  };

  const chained = container.writeChain.then(run, run);
  container.writeChain = chained.then(
    () => undefined,
    () => undefined
  );
  return chained;
}

export function buildTimelineFromState(state: CloudState): MinuteBucket[] {
  const minuteKeys = getLastMinuteKeys(30);
  return minuteKeys.map((m, idx) => {
    const bucket = state.minute_buckets[m.minute] || syntheticMinuteBaseline(idx);
    return {
      minute: m.minute,
      label: m.label,
      human: bucket.human,
      verified_agent: bucket.verified_agent,
      unverified_agent: bucket.unverified_agent,
      scraper_swarm: bucket.scraper_swarm,
      throttled_or_blocked: bucket.throttled_or_blocked,
    };
  });
}

export async function getCloudOverview(): Promise<OverviewResponse> {
  const state = await getCloudState(false);
  const timeline = buildTimelineFromState(state);
  const avg_latency_us =
    state.totals.latency_count > 0
      ? Math.round(state.totals.latency_us_sum / state.totals.latency_count)
      : state.totals.avg_latency_us || 468;

  return {
    totals: {
      total_requests: state.totals.total_requests,
      human: state.totals.human,
      verified_agent: state.totals.verified_agent,
      unverified_agent: state.totals.unverified_agent,
      scraper_swarm: state.totals.scraper_swarm,
      actions: { ...state.totals.actions },
      tier3_adjudications: state.totals.tier3_adjudications,
      bandwidth_saved_bytes: state.totals.bandwidth_saved_bytes,
      avg_latency_us,
    },
    timeline,
    policy: structuredClone(state.policy),
    clusters: [...state.clusters].sort((a, b) => b.risk_score - a.risk_score),
    recent_events: state.recent_events.slice(0, 40),
    recent_verdicts: state.recent_verdicts.slice(0, 25),
    demo_fallback: false,
    generated_at: Date.now(),
  };
}

export async function getCloudSubgraph(
  focus: string | null,
  focusType = 'overview'
): Promise<SubgraphResponse> {
  const state = await getCloudState(false);
  const nodes = state.graph.nodes;
  const edges = state.graph.edges;

  if (!focus || focusType === 'overview') {
    return {
      nodes: nodes.slice(0, 68),
      edges: edges.slice(0, 110),
      focus: null,
      focus_type: 'overview',
      demo_fallback: false,
    };
  }

  const rawFocus = focus.includes(':') && !focus.startsWith('/')
    ? focus.split(':').slice(1).join(':')
    : focus;
  const anchor = nodes.find((n) => n.id === focus || n.raw_id === rawFocus);
  if (!anchor) {
    return {
      nodes: nodes.slice(0, 68),
      edges: edges.slice(0, 110),
      focus: rawFocus,
      focus_type: focusType,
      demo_fallback: false,
    };
  }

  const hop1 = new Set<string>([anchor.id]);
  for (const e of edges) {
    if (e.source === anchor.id) hop1.add(e.target);
    if (e.target === anchor.id) hop1.add(e.source);
  }
  const hop2 = new Set<string>(hop1);
  for (const e of edges) {
    if (hop1.has(e.source)) hop2.add(e.target);
    if (hop1.has(e.target)) hop2.add(e.source);
  }

  return {
    nodes: nodes.filter((n) => hop2.has(n.id)),
    edges: edges.filter((e) => hop2.has(e.source) && hop2.has(e.target)),
    focus: anchor.raw_id,
    focus_type: focusType,
    demo_fallback: false,
  };
}

function upsertGraphNode(state: CloudState, node: GraphNode): void {
  const idx = state.graph.nodes.findIndex((n) => n.id === node.id);
  if (idx >= 0) {
    state.graph.nodes[idx] = {
      ...state.graph.nodes[idx],
      label: node.label || state.graph.nodes[idx].label,
      risk: node.risk,
      properties: {
        ...state.graph.nodes[idx].properties,
        ...node.properties,
      },
    };
  } else {
    state.graph.nodes.push(node);
  }
}

function upsertGraphEdge(
  state: CloudState,
  source: string,
  target: string,
  type: GraphEdge['type'],
  properties: Record<string, unknown> = {}
): void {
  const existing = state.graph.edges.find(
    (e) => e.source === source && e.target === target && e.type === type
  );
  if (existing) {
    existing.properties = { ...existing.properties, ...properties };
  } else {
    state.graph.edges.push({
      id: `e_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      source,
      target,
      type,
      properties,
    });
  }
}

function parseCookies(cookieHeader: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function inferAsnFromIp(
  ip: string,
  headers: Record<string, string>
): { asn: string; asn_org: string; is_hosting: boolean } {
  if (headers['cloudfront-viewer-asn']) {
    const num = headers['cloudfront-viewer-asn'].replace(/^AS/i, '').trim();
    const org = headers['cloudfront-viewer-asn-org'] || `AS${num} Network`;
    const hostingRe = /amazon|aws|google|digitalocean|vultr|constant|hetzner|linode|akamai|ovh|choopa|azure|microsoft|cloudflare/i;
    return {
      asn: `AS${num}`,
      asn_org: org,
      is_hosting: hostingRe.test(org) || ['16509', '14618', '15169', '14061', '20473', '24940'].includes(num),
    };
  }
  if (/^(159\.89\.|167\.99\.|143\.198\.|138\.197\.|198\.199\.|64\.227\.|165\.227\.|147\.182\.)/.test(ip)) {
    return { asn: 'AS14061', asn_org: 'DigitalOcean, LLC', is_hosting: true };
  }
  if (/^(45\.76\.|104\.238\.)/.test(ip)) {
    return { asn: 'AS20473', asn_org: 'The Constant Company (Vultr)', is_hosting: true };
  }
  if (/^(34\.|52\.|54\.|3\.|18\.)/.test(ip)) {
    return { asn: 'AS16509', asn_org: 'Amazon.com, Inc.', is_hosting: true };
  }
  if (/^(35\.)/.test(ip)) {
    return { asn: 'AS15169', asn_org: 'Google Cloud', is_hosting: true };
  }
  if (/^(198\.51\.100\.)/.test(ip)) {
    return { asn: 'AS20473', asn_org: 'Hosting Compute Transit', is_hosting: true };
  }
  return { asn: 'AS7922', asn_org: 'Residential Broadband ISP', is_hosting: false };
}

export function computeDeterministicJa4(headers: Record<string, string>): string {
  const explicit =
    headers['cloudfront-viewer-ja4-fingerprint'] ||
    headers['x-ja4-fingerprint'] ||
    headers['cf-ja4'];
  if (explicit) {
    return explicit.startsWith('ja4_') ? explicit : `ja4_${explicit}`;
  }

  const keys = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .filter((k) => !k.startsWith('x-amzn-') && !k.startsWith('cloudfront-') && k !== 'x-forwarded-for');

  const hasH2 =
    headers['cloudfront-viewer-http-version'] === '2.0' ||
    headers['cloudfront-viewer-http-version'] === '3.0' ||
    Boolean(headers['sec-fetch-mode']) ||
    Boolean(headers['sec-ch-ua']);
  const alpn = hasH2 ? 'h2' : 'h1';
  const hdrCount = String(Math.min(99, Math.max(1, keys.length))).padStart(2, '0');
  const langCount = headers['accept-language'] ? '12' : '00';
  const ua = headers['user-agent'] || '';
  const uaClass = /Edg\//i.test(ua)
    ? 'edge'
    : /Chrome\//i.test(ua)
      ? 'chr'
      : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
        ? 'saf'
        : /Firefox\//i.test(ua)
          ? 'ffx'
          : /curl/i.test(ua)
            ? 'curl'
            : /python|httpx|aiohttp/i.test(ua)
              ? 'py'
              : 'raw';

  const sig = crypto
    .createHash('sha256')
    .update(`${alpn}|${uaClass}|${keys.join(',')}|${Boolean(headers['sec-ch-ua'])}|${Boolean(headers['sec-fetch-mode'])}`)
    .digest('hex')
    .slice(0, 12);

  return `ja4_t13d${hdrCount}${langCount}${alpn}_${sig}`;
}

function verifyEd25519AgentHeaders(params: {
  method: string;
  pathWithQuery: string;
  originalPath?: string;
  rawIdentity: string;
  rawSignature: string;
  agents: AgentKeyPublic[];
}): {
  ok: boolean;
  reason: string;
  agent?: AgentKeyPublic;
  decoded?: Record<string, unknown>;
} {
  try {
    const jsonText = Buffer.from(params.rawIdentity.trim(), 'base64url').toString('utf8');
    const decoded = JSON.parse(jsonText) as {
      agent_id?: string;
      operator?: string;
      agent_name?: string;
      purpose?: string;
      max_rps?: number;
      ts?: number;
      nonce?: string;
    };

    if (!decoded.agent_id) {
      return { ok: false, reason: 'agent_identity_missing_agent_id' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const ts = Number(decoded.ts || 0);
    if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) {
      return { ok: false, reason: 'agent_signature_replay_window_expired' };
    }

    const agent = params.agents.find((a) => a.agent_id === decoded.agent_id);
    if (!agent) {
      return { ok: false, reason: `unknown_agent_id_${decoded.agent_id}` };
    }

    const pubB64 =
      agent.public_key_b64url ||
      Buffer.from(agent.public_key_hex, 'hex').toString('base64url');

    const pubKey = crypto.createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: pubB64,
      },
      format: 'jwk',
    });

    const sigBuf = Buffer.from(params.rawSignature.trim(), 'base64url');
    if (sigBuf.length !== 64) {
      return { ok: false, reason: 'invalid_ed25519_signature_length' };
    }

    const upperMethod = params.method.toUpperCase();
    const candidatePaths = [params.pathWithQuery];
    if (params.originalPath && params.originalPath !== params.pathWithQuery) {
      candidatePaths.push(params.originalPath);
    }

    for (const candidatePath of candidatePaths) {
      const signingInput = Buffer.from(
        `${upperMethod}\n${candidatePath}\n${params.rawIdentity.trim()}`,
        'utf8'
      );
      if (crypto.verify(null, signingInput, pubKey, sigBuf)) {
        return { ok: true, reason: 'rfc9421_ed25519_signature_valid', agent, decoded };
      }
    }

    return { ok: false, reason: 'rfc9421_ed25519_signature_mismatch' };
  } catch {
    return { ok: false, reason: 'malformed_agent_identity_envelope' };
  }
}

export function extractNormalizedHeaders(headersInit: Headers | Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (headersInit instanceof Headers) {
    headersInit.forEach((v, k) => {
      out[k.toLowerCase()] = v;
    });
  } else {
    for (const [k, v] of Object.entries(headersInit)) {
      if (typeof v === 'string') out[k.toLowerCase()] = v;
    }
  }
  return out;
}

export function buildEdgeDecisionHeaders(decision: InspectResponse): Record<string, string> {
  const hdrs: Record<string, string> = {
    'X-AgenDetect-Session': decision.session_id,
    'X-AgenDetect-Class': decision.classification,
    'X-AgenDetect-Score': decision.risk_score.toFixed(2),
    'X-AgenDetect-Action': decision.action,
    'X-AgenDetect-Shadow': decision.shadow_mode ? 'true' : 'false',
    'X-AgenDetect-Latency-Us': String(decision.latency_us),
  };
  if (decision.action === 'SERVE_LITE') {
    hdrs['X-AgenDetect-Mode'] = 'lite';
  }
  if (
    decision.intended_action === 'THROTTLE' ||
    decision.intended_action === 'BLOCK' ||
    decision.intended_action === 'CHALLENGE'
  ) {
    hdrs.Link = '<https://agendetect.com/docs#self-id>; rel="agent-policy"';
  }
  return hdrs;
}

export async function evaluateCloudRequest(input: CloudEvalInput): Promise<InspectResponse> {
  const preState = await getCloudState(false);
  const startNs = process.hrtime.bigint();

  const h = extractNormalizedHeaders(input.headers);
  const simSecret = process.env.SIMULATOR_SECRET || 'agendetect-sim-2026';
  const isSim = Boolean(h['x-simulator-secret'] && h['x-simulator-secret'] === simSecret);

  let ip = input.ip || '';
  if (isSim && h['x-simulated-ip']) {
    ip = h['x-simulated-ip'].trim();
  }
  if (!ip) {
    const xff = h['x-forwarded-for']?.split(',')[0]?.trim();
    const cfViewer = h['cloudfront-viewer-address']?.replace(/:\d+$/, '');
    ip = h['x-real-ip']?.trim() || xff || cfViewer || '127.0.0.1';
  }

  const asnInfo =
    isSim && h['x-simulated-asn']
      ? {
          asn: h['x-simulated-asn'],
          asn_org: h['x-simulated-asn-org'] || 'Simulated Network',
          is_hosting: /digitalocean|vultr|amazon|aws|hetzner|google|linode|ovh|hosting/i.test(
            h['x-simulated-asn-org'] || ''
          ),
        }
      : inferAsnFromIp(ip, h);

  const ja4 = isSim && h['x-simulated-ja4'] ? h['x-simulated-ja4'] : computeDeterministicJa4(h);
  const cookies = parseCookies(h.cookie || '');
  const ua = h['user-agent'] || '';

  const sessionId =
    cookies._ag_sid && /^ses_[a-zA-Z0-9_-]{6,32}$/.test(cookies._ag_sid)
      ? cookies._ag_sid
      : h['x-agendetect-session'] ||
        `ses_${crypto
          .createHash('sha256')
          .update(`${ip}|${ua}|${h['accept-language'] || ''}`)
          .digest('hex')
          .slice(0, 12)}`;

  const clearanceParts = (cookies._ag_clearance || '').split('.');
  const telemetry = preState.session_telemetry[sessionId];
  const deviceFp =
    (isSim && h['x-simulated-device']) ||
    telemetry?.device_fp ||
    (clearanceParts[1]?.startsWith('dev_') ? clearanceParts[1] : undefined);

  const siteId =
    input.site_id ||
    (h.host ? h.host.split(':')[0] : '') ||
    'demo.agendetect.com';

  const rps10s = recordAndMeasureRps10s(`${ip}:${sessionId}`);
  const reasons: string[] = [];
  let classification: TrafficClassification = 'human';
  let riskScore = 0.12;
  let confidence = 0.92;
  let verifiedAgentInfo: InspectResponse['verified_agent'] = null;
  let hotCacheSource = 'tier1_inline';
  let headerConsistency = 0.92;

  const isTrapHit =
    Boolean(input.isTrap) ||
    input.pathWithQuery.startsWith('/_ag/trap') ||
    input.pathWithQuery.startsWith('/api/trap');

  // 1. Check RFC 9421 Ed25519 Self-Identification first
  if (h['agent-identity'] && h['agent-signature']) {
    const verifyRes = verifyEd25519AgentHeaders({
      method: input.method,
      pathWithQuery: input.pathWithQuery,
      originalPath: input.originalPath,
      rawIdentity: h['agent-identity'],
      rawSignature: h['agent-signature'],
      agents: preState.registry.agents,
    });

    if (verifyRes.ok && verifyRes.agent) {
      const declaredMax = Number(verifyRes.decoded?.max_rps || verifyRes.agent.max_rps || 15);
      const effectiveMax = Math.min(declaredMax, verifyRes.agent.max_rps || 50);
      if (rps10s <= effectiveMax * 1.5) {
        classification = 'verified_agent';
        riskScore = 0.06;
        confidence = 0.99;
        hotCacheSource = 'agent_registry_ed25519';
        headerConsistency = 1.0;
        verifiedAgentInfo = {
          agent_id: verifyRes.agent.agent_id,
          operator: verifyRes.agent.operator,
          agent_name: verifyRes.agent.agent_name,
          purpose: String(verifyRes.decoded?.purpose || verifyRes.agent.purpose),
          max_rps: effectiveMax,
        };
        reasons.push(
          'rfc9421_ed25519_signature_valid',
          'replay_window_fresh_300s',
          `within_declared_max_rps_${effectiveMax}`
        );
        if (
          (h.accept || '').toLowerCase().includes('text/markdown') ||
          input.pathWithQuery.includes('format=lite')
        ) {
          reasons.push('markdown_lite_negotiated');
        }
      } else {
        classification = 'unverified_agent';
        riskScore = 0.69;
        confidence = 0.94;
        reasons.push('verified_agent_exceeded_declared_max_rps');
      }
    } else {
      classification = 'unverified_agent';
      riskScore = 0.78;
      confidence = 0.95;
      headerConsistency = 0.18;
      reasons.push(verifyRes.reason);
    }
  }

  // 2. Honeypot trap hit
  if (!verifiedAgentInfo && isTrapHit) {
    classification = 'scraper_swarm';
    riskScore = 0.96;
    confidence = 0.99;
    hotCacheSource = 'honeypot_trap';
    headerConsistency = 0.15;
    reasons.push('honeypot_trap_triggered', 'disallowed_robots_link_traversal');
  }

  // 3. Hot Cache, Swarm Fan-Out, Telemetry Beacon & Browser Header Coherence
  if (!verifiedAgentInfo && !isTrapHit && reasons.length === 0) {
    const cachedSession = preState.risk_cache[`session:${sessionId}`];
    const cachedJa4 = preState.risk_cache[`ja4:${ja4}`];
    const cachedDevice = deviceFp ? preState.risk_cache[`device:${deviceFp}`] : undefined;
    const cachedIp = preState.risk_cache[`ip:${ip}`];

    const activeCluster = preState.clusters.find(
      (c) =>
        c.fingerprint_hash === ja4 ||
        (deviceFp && c.fingerprint_hash === deviceFp)
    );

    if (activeCluster && activeCluster.classification === 'scraper_swarm') {
      classification = 'scraper_swarm';
      riskScore = Math.max(0.91, activeCluster.risk_score);
      confidence = 0.96;
      hotCacheSource = 'graph_cluster';
      reasons.push(`swarm_cluster_${activeCluster.cluster_id}`, 'multi_ip_fingerprint_fanout');
    } else if (cachedSession && cachedSession.source === 'human_feedback') {
      classification = cachedSession.classification;
      riskScore = cachedSession.score;
      confidence = 0.99;
      hotCacheSource = 'human_feedback';
      reasons.push('operator_ground_truth_override');
    } else if (cachedJa4 && cachedJa4.score >= 0.85) {
      classification = cachedJa4.classification;
      riskScore = cachedJa4.score;
      confidence = 0.95;
      hotCacheSource = cachedJa4.source;
      reasons.push(cachedJa4.reason || 'hot_cache_ja4_match');
    } else if (cachedDevice && cachedDevice.score >= 0.85) {
      classification = cachedDevice.classification;
      riskScore = cachedDevice.score;
      confidence = 0.95;
      hotCacheSource = cachedDevice.source;
      reasons.push(cachedDevice.reason || 'hot_cache_device_match');
    } else if (cachedIp && cachedIp.score >= 0.9) {
      classification = cachedIp.classification;
      riskScore = cachedIp.score;
      confidence = 0.94;
      hotCacheSource = cachedIp.source;
      reasons.push(cachedIp.reason || 'hot_cache_ip_trap');
    } else {
      // Heuristic + header coherence + telemetry beacon evaluation
      let score = 0.14;
      const isAutomationUa =
        /curl|python|httpx|aiohttp|urllib|scrapy|go-http-client|wget|postman|insomnia|axios|node-fetch|undici|headlesschrome|phantomjs|playwright|puppeteer/i.test(
          ua
        ) || !ua;
      const claimsBrowserUa = /Mozilla\/5\.0/i.test(ua) && !isAutomationUa;
      const claimsChromium = /Chrome\/\d+/i.test(ua) && !/HeadlessChrome/i.test(ua);

      const hasSecFetch = Boolean(h['sec-fetch-mode'] || h['sec-fetch-site']);
      const hasSecChUa = Boolean(h['sec-ch-ua']);
      const hasAcceptLang = Boolean(h['accept-language']);
      const hasClearance = Boolean(cookies._ag_clearance);
      const hasReferer = Boolean(h.referer);

      if (isAutomationUa) {
        score = 0.66;
        headerConsistency = 0.28;
        reasons.push('automation_http_client_ua', 'missing_rfc9421_agent_signature');
      } else if (claimsBrowserUa) {
        if (hasSecFetch && hasAcceptLang) {
          score = 0.09;
          headerConsistency = 0.97;
          reasons.push('coherent_browser_sec_headers');
        } else if (claimsChromium && !hasSecFetch && !hasSecChUa && !hasAcceptLang && !hasClearance) {
          // Classic spoofed Chrome UA scraper (e.g. stealth_bot in playground duel or curl -A Chrome)
          score = 0.71;
          headerConsistency = 0.21;
          reasons.push(
            'spoofed_chrome_ua_missing_sec_fetch_headers',
            'missing_accept_language',
            'zero_telemetry_beacon_entropy'
          );
        } else if (hasAcceptLang || hasClearance || hasReferer) {
          score = 0.13;
          headerConsistency = 0.91;
          reasons.push('interactive_browser_context');
        } else {
          score = 0.58;
          headerConsistency = 0.42;
          reasons.push('incomplete_browser_navigation_headers');
        }
      } else {
        score = 0.62;
        headerConsistency = 0.35;
        reasons.push('unrecognized_non_browser_client');
      }

      if (asnInfo.is_hosting && !hasClearance && (!telemetry || telemetry.pointer_entropy < 1.2)) {
        // Note: if already high score, nudge slightly; if browser without beacon on hosting ASN, move toward ambiguous band
        if (score >= 0.55) {
          score = Math.min(0.84, score + 0.04);
          reasons.push('datacenter_hosting_asn');
        }
      }

      if (rps10s > 6) {
        score = Math.min(0.92, score + 0.18);
        reasons.push('elevated_request_burst_rps');
      }

      if (telemetry) {
        hotCacheSource = 'telemetry_beacon';
        if (telemetry.webdriver || telemetry.cdp_artifacts || telemetry.headless_ua) {
          score = Math.max(score, 0.82);
          reasons.push('webdriver_or_cdp_automation_detected');
        }
        if (telemetry.software_gl) {
          score = Math.max(score, 0.76);
          reasons.push('software_webgl_swiftshader');
        }
        if (
          telemetry.pointer_entropy >= 1.8 &&
          !telemetry.webdriver &&
          !telemetry.cdp_artifacts
        ) {
          score = Math.max(0.06, score - 0.18);
          reasons.push('high_pointer_entropy_beacon');
        }
      } else if (hasClearance) {
        score = Math.max(0.07, score - 0.04);
        reasons.push('verified_js_handshake_cookie');
      }

      if (cachedSession && cachedSession.source === 'llm') {
        hotCacheSource = 'tier3_llm_cache';
        classification = cachedSession.classification;
        score = cachedSession.score;
        reasons.push('tier3_gpu_llm_adjudicated');
      } else {
        riskScore = Number(Math.max(0.04, Math.min(0.99, score)).toFixed(2));
        if (riskScore >= 0.86) {
          classification = 'scraper_swarm';
        } else if (riskScore >= 0.44) {
          classification = 'unverified_agent';
        } else {
          classification = 'human';
        }
      }
      if (cachedSession && cachedSession.source === 'llm') {
        riskScore = Number(cachedSession.score.toFixed(2));
      }
    }
  }

  // 4. Governance Policy Matrix & Shadow Mode Application
  const policy = preState.policy;
  let intendedAction: GovernanceAction = policy.action_matrix[classification] || 'ALLOW';

  if (classification === 'verified_agent') {
    const wantsLite =
      (h.accept || '').toLowerCase().includes('text/markdown') ||
      input.pathWithQuery.includes('format=lite');
    if (wantsLite && intendedAction === 'ALLOW') {
      // Still ALLOW or SERVE_LITE if requested explicitly on content endpoints
      if (input.pathWithQuery.startsWith('/demo-store') || input.pathWithQuery.startsWith('/api/demo-lite')) {
        intendedAction = 'SERVE_LITE';
      }
    }
  } else if (classification === 'unverified_agent' || classification === 'scraper_swarm') {
    if (riskScore >= policy.block_threshold) {
      intendedAction = 'BLOCK';
    } else if (riskScore >= policy.throttle_threshold && intendedAction === 'ALLOW') {
      intendedAction = 'THROTTLE';
    }
  }

  const enforcedAction: GovernanceAction = policy.shadow_mode ? 'ALLOW' : intendedAction;
  const elapsedUs = Math.max(
    115,
    Number((process.hrtime.bigint() - startNs) / BigInt(1000))
  );

  const decision: InspectResponse = {
    request_id: `req_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    session_id: sessionId,
    ip,
    ja4,
    device_fp: deviceFp,
    classification,
    risk_score: Number(riskScore.toFixed(2)),
    confidence: Number(confidence.toFixed(2)),
    action: enforcedAction,
    intended_action: intendedAction,
    shadow_mode: policy.shadow_mode,
    latency_us: elapsedUs,
    verified_agent: verifiedAgentInfo,
    reasons,
    signals: {
      rps_10s: rps10s,
      header_consistency: headerConsistency,
      pointer_entropy: telemetry?.pointer_entropy ?? (classification === 'human' ? 3.18 : 0),
      webdriver: telemetry?.webdriver ?? false,
      hot_cache_source: hotCacheSource,
      asn: asnInfo.asn,
      asn_org: asnInfo.asn_org,
    },
    demo_fallback: false,
  };

  if (input.persist !== false) {
    const cleanPath = input.pathWithQuery.split('?')[0] || '/';
    const statusForEvent =
      enforcedAction === 'BLOCK' ? 403 : enforcedAction === 'THROTTLE' ? 429 : 200;

    await mutateCloudState((state) => {
      const now = Date.now();

      // Totals
      state.totals.total_requests += 1;
      state.totals[classification] = (state.totals[classification] || 0) + 1;
      state.totals.actions[enforcedAction] = (state.totals.actions[enforcedAction] || 0) + 1;
      state.totals.latency_us_sum = (state.totals.latency_us_sum || 0) + elapsedUs;
      state.totals.latency_count = (state.totals.latency_count || 0) + 1;
      state.totals.avg_latency_us = Math.round(
        state.totals.latency_us_sum / Math.max(1, state.totals.latency_count)
      );
      if (
        enforcedAction === 'BLOCK' ||
        enforcedAction === 'SERVE_LITE' ||
        enforcedAction === 'THROTTLE'
      ) {
        state.totals.bandwidth_saved_bytes += 24_800;
      }

      // Minute bucket
      const currentMinute = getLastMinuteKeys(1)[0];
      if (currentMinute) {
        const existing = state.minute_buckets[currentMinute.minute] || syntheticMinuteBaseline(29);
        existing[classification] = (existing[classification] || 0) + 1;
        if (
          enforcedAction === 'THROTTLE' ||
          enforcedAction === 'BLOCK' ||
          enforcedAction === 'CHALLENGE'
        ) {
          existing.throttled_or_blocked += 1;
        }
        state.minute_buckets[currentMinute.minute] = existing;
      }

      // Trap risk cache update
      if (isTrapHit) {
        state.risk_cache[`ip:${ip}`] = {
          score: 0.96,
          classification: 'scraper_swarm',
          action: 'BLOCK',
          source: 'edge',
          reason: 'honeypot_trap_triggered',
          updated_at: now,
        };
        state.risk_cache[`session:${sessionId}`] = {
          score: 0.96,
          classification: 'scraper_swarm',
          action: 'BLOCK',
          source: 'edge',
          reason: 'honeypot_trap_triggered',
          updated_at: now,
        };
      }

      // Recent event
      const eventRecord: RecentEvent = {
        event_id: `evt_${now.toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
        ts_ms: now,
        event_type: 'http',
        site_id: siteId,
        session_id: sessionId,
        ip,
        asn: asnInfo.asn,
        asn_org: asnInfo.asn_org,
        ja4,
        device_fp: deviceFp,
        agent_id: verifiedAgentInfo?.agent_id,
        agent_operator: verifiedAgentInfo?.operator,
        agent_purpose: verifiedAgentInfo?.purpose,
        agent_verified: Boolean(verifiedAgentInfo),
        method: input.method.toUpperCase(),
        path: input.pathWithQuery,
        status: statusForEvent,
        edge_latency_us: elapsedUs,
        risk_score: decision.risk_score,
        classification,
        action: enforcedAction,
        intended_action: intendedAction,
        shadow_mode: state.policy.shadow_mode,
        ua: ua.slice(0, 180),
        pointer_entropy: telemetry?.pointer_entropy,
        webdriver: telemetry?.webdriver,
        software_gl: telemetry?.software_gl,
        reasons,
      };
      state.recent_events.unshift(eventRecord);

      // Update Knowledge Graph
      const sessionNodeId = `Session:${sessionId}`;
      const prevSession = state.graph.nodes.find((n) => n.id === sessionNodeId);
      const reqCount = Number(prevSession?.properties?.request_count || 0) + 1;
      upsertGraphNode(state, {
        id: sessionNodeId,
        raw_id: sessionId,
        label: sessionId.length > 14 ? `${sessionId.slice(0, 12)}…` : sessionId,
        type: 'Session',
        risk: decision.risk_score,
        properties: {
          id: sessionId,
          site_id: siteId,
          ua: ua.slice(0, 140),
          classification,
          risk_score: decision.risk_score,
          request_count: reqCount,
          last_seen: now,
          pointer_entropy: telemetry?.pointer_entropy ?? 0,
          webdriver: telemetry?.webdriver ?? false,
        },
      });

      const ipNodeId = `IP:${ip}`;
      upsertGraphNode(state, {
        id: ipNodeId,
        raw_id: ip,
        label: ip,
        type: 'IP',
        risk: decision.risk_score,
        properties: { addr: ip, risk_score: decision.risk_score, last_seen: now },
      });
      upsertGraphEdge(state, sessionNodeId, ipNodeId, 'FROM_IP');

      const asnNum = asnInfo.asn.replace(/^AS/i, '');
      const asnNodeId = `ASN:${asnNum}`;
      upsertGraphNode(state, {
        id: asnNodeId,
        raw_id: asnNum,
        label: `${asnInfo.asn} ${asnInfo.asn_org.slice(0, 14)}`,
        type: 'ASN',
        risk: asnInfo.is_hosting ? 0.65 : 0.15,
        properties: {
          number: Number(asnNum) || asnNum,
          org: asnInfo.asn_org,
          is_hosting: asnInfo.is_hosting,
        },
      });
      upsertGraphEdge(state, ipNodeId, asnNodeId, 'IN_ASN');

      const ja4NodeId = `JA4Fingerprint:${ja4}`;
      upsertGraphNode(state, {
        id: ja4NodeId,
        raw_id: ja4,
        label: ja4.length > 18 ? `${ja4.slice(0, 11)}…${ja4.slice(-4)}` : ja4,
        type: 'JA4Fingerprint',
        risk: decision.risk_score,
        properties: {
          hash: ja4,
          risk_score: decision.risk_score,
          ip_count: 1,
          session_count: reqCount,
        },
      });
      upsertGraphEdge(state, sessionNodeId, ja4NodeId, 'USED_TLS');

      if (deviceFp) {
        const devNodeId = `DeviceFingerprint:${deviceFp}`;
        upsertGraphNode(state, {
          id: devNodeId,
          raw_id: deviceFp,
          label: deviceFp.length > 16 ? `${deviceFp.slice(0, 11)}…${deviceFp.slice(-4)}` : deviceFp,
          type: 'DeviceFingerprint',
          risk: telemetry?.software_gl ? 0.88 : 0.12,
          properties: {
            hash: deviceFp,
            webgl_renderer: telemetry?.webgl_renderer || 'Browser WebGL',
            software_gl: telemetry?.software_gl ?? false,
            risk_score: telemetry?.software_gl ? 0.88 : 0.12,
          },
        });
        upsertGraphEdge(state, sessionNodeId, devNodeId, 'USED_DEVICE');
      }

      if (verifiedAgentInfo) {
        const agNodeId = `AgentIdentity:${verifiedAgentInfo.agent_id}`;
        upsertGraphNode(state, {
          id: agNodeId,
          raw_id: verifiedAgentInfo.agent_id,
          label: (verifiedAgentInfo.agent_name || verifiedAgentInfo.operator).slice(0, 18),
          type: 'AgentIdentity',
          risk: 0.05,
          properties: {
            id: verifiedAgentInfo.agent_id,
            operator: verifiedAgentInfo.operator,
            agent_name: verifiedAgentInfo.agent_name,
            purpose: verifiedAgentInfo.purpose,
            max_rps: verifiedAgentInfo.max_rps,
            verified: true,
          },
        });
        upsertGraphEdge(state, sessionNodeId, agNodeId, 'CLAIMED_ID');
      }

      const epPath = isTrapHit ? '/_ag/trap' : cleanPath;
      const epNodeId = `Endpoint:${epPath}`;
      upsertGraphNode(state, {
        id: epNodeId,
        raw_id: epPath,
        label: epPath.length > 22 ? `${epPath.slice(0, 20)}…` : epPath,
        type: 'Endpoint',
        risk: isTrapHit ? 0.99 : 0.2,
        properties: { path: epPath, site_id: siteId, is_trap: isTrapHit },
      });
      upsertGraphEdge(state, sessionNodeId, epNodeId, 'HIT', {
        ts: now,
        status: statusForEvent,
        method: input.method.toUpperCase(),
        latency: elapsedUs,
      });

      // Enqueue Tier 3 PendingGpuJob whenever unverified request scores inside [ambiguous_low, ambiguous_high]
      if (
        !verifiedAgentInfo &&
        decision.risk_score >= state.policy.ambiguous_low &&
        decision.risk_score <= state.policy.ambiguous_high
      ) {
        const alreadyQueued = state.pending_gpu_jobs.some((j) => j.session_id === sessionId);
        if (!alreadyQueued) {
          const sessionEvents = state.recent_events
            .filter((e) => e.session_id === sessionId)
            .slice(0, 8);
          const samplePaths = sessionEvents.map((e) => e.path).slice(0, 6);
          if (!samplePaths.includes(input.pathWithQuery)) {
            samplePaths.unshift(input.pathWithQuery);
          }
          const hits = sessionEvents
            .slice()
            .reverse()
            .map((e) => ({
              path: e.path,
              method: e.method,
              status: e.status,
              ts_ms: e.ts_ms,
              latency_us: e.edge_latency_us,
            }));

          const job: PendingGpuJob = {
            job_id: `job_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
            session_id: sessionId,
            site_id: siteId,
            risk_score: decision.risk_score,
            status: 'pending',
            created_ms: now,
            context: {
              ip,
              asn: asnInfo.asn,
              asn_org: asnInfo.asn_org,
              is_hosting: asnInfo.is_hosting,
              ja4,
              device_fp: deviceFp,
              ua: ua || 'unknown',
              trigger_reason: reasons[0] || 'ambiguous_band_session',
              reasons,
              sample_paths: samplePaths,
              hits,
              has_telemetry: Boolean(telemetry),
              request_count: reqCount,
              pointer_entropy: telemetry?.pointer_entropy ?? 0,
              scroll_entropy: telemetry?.scroll_entropy ?? 0,
              webdriver: telemetry?.webdriver ?? false,
              software_gl: telemetry?.software_gl ?? false,
              header_consistency: headerConsistency,
              graph_summary: `Session ${sessionId} from ${ip} (${asnInfo.asn} ${asnInfo.asn_org}) using TLS ${ja4}, ${reqCount} requests across ${samplePaths.join(', ')}`,
            },
          };
          state.pending_gpu_jobs.push(job);
        }
      }
    });
  }

  return decision;
}

export async function ingestCloudTelemetry(payload: {
  site_id?: string;
  session_id?: string;
  device_fp?: string;
  ts?: number;
  path?: string;
  signals?: Partial<SessionTelemetryEntry>;
}): Promise<{ session_id: string }> {
  const sessionId =
    payload.session_id && /^ses_[a-zA-Z0-9_-]{4,40}$/.test(payload.session_id)
      ? payload.session_id
      : `ses_${crypto.randomBytes(6).toString('hex')}`;
  const deviceFp = payload.device_fp || `dev_${crypto.randomBytes(6).toString('hex')}`;
  const sig = payload.signals || {};

  await mutateCloudState((state) => {
    const now = Date.now();
    const entry: SessionTelemetryEntry = {
      device_fp: deviceFp,
      pointer_entropy: Number(sig.pointer_entropy || 0),
      scroll_entropy: Number(sig.scroll_entropy || 0),
      pointer_events: Number(sig.pointer_events || 0),
      scroll_events: Number(sig.scroll_events || 0),
      webdriver: Boolean(sig.webdriver),
      cdp_artifacts: Boolean(sig.cdp_artifacts),
      headless_ua: Boolean(sig.headless_ua),
      software_gl: Boolean(sig.software_gl),
      webgl_renderer: String(sig.webgl_renderer || 'Browser WebGL').slice(0, 120),
      updated_at: now,
    };

    state.session_telemetry[sessionId] = entry;

    const sessionNodeId = `Session:${sessionId}`;
    const devNodeId = `DeviceFingerprint:${deviceFp}`;
    const isSuspect = entry.webdriver || entry.cdp_artifacts || entry.software_gl;
    const risk = isSuspect ? 0.84 : entry.pointer_entropy >= 1.8 ? 0.08 : 0.22;
    const cls: TrafficClassification = isSuspect ? 'unverified_agent' : 'human';

    upsertGraphNode(state, {
      id: sessionNodeId,
      raw_id: sessionId,
      label: sessionId.length > 14 ? `${sessionId.slice(0, 12)}…` : sessionId,
      type: 'Session',
      risk,
      properties: {
        id: sessionId,
        site_id: payload.site_id || 'agendetect.com',
        classification: cls,
        risk_score: risk,
        pointer_entropy: entry.pointer_entropy,
        webdriver: entry.webdriver,
        last_seen: now,
      },
    });

    upsertGraphNode(state, {
      id: devNodeId,
      raw_id: deviceFp,
      label: deviceFp.length > 16 ? `${deviceFp.slice(0, 11)}…${deviceFp.slice(-4)}` : deviceFp,
      type: 'DeviceFingerprint',
      risk: entry.software_gl ? 0.88 : 0.09,
      properties: {
        hash: deviceFp,
        webgl_renderer: entry.webgl_renderer,
        software_gl: entry.software_gl,
        risk_score: entry.software_gl ? 0.88 : 0.09,
      },
    });
    upsertGraphEdge(state, sessionNodeId, devNodeId, 'USED_DEVICE');
  });

  return { session_id: sessionId };
}

export async function updateCloudPolicy(updated: PolicyConfig): Promise<PolicyConfig> {
  await mutateCloudState(
    (state) => {
      state.policy = structuredClone(updated);
    },
    { forceFreshRead: true }
  );
  return updated;
}

export async function recordCloudFeedback(params: {
  session_id: string;
  ja4?: string;
  ip?: string;
  verdict_label: TrafficClassification;
  action_override: GovernanceAction;
  apply_to_ja4?: boolean;
  reasoning: string;
}): Promise<VerdictRecord> {
  const ts = Date.now();
  const scoreMap: Record<TrafficClassification, number> = {
    human: 0.06,
    verified_agent: 0.08,
    unverified_agent: 0.72,
    scraper_swarm: 0.96,
  };
  const score = scoreMap[params.verdict_label];

  const verdictRecord: VerdictRecord = {
    session_id: params.session_id,
    classification: params.verdict_label,
    confidence: 1.0,
    reasoning: params.reasoning,
    rule_hint: params.action_override,
    source: 'human_feedback',
    model: 'operator-ground-truth',
    latency_ms: 1,
    ts_ms: ts,
    ip: params.ip || '',
    ja4: params.ja4 || '',
    sample_paths: ['/dashboard#ground-truth-override'],
  };

  await mutateCloudState(
    (state) => {
      state.risk_cache[`session:${params.session_id}`] = {
        score,
        classification: params.verdict_label,
        action: params.action_override,
        source: 'human_feedback',
        reason: 'operator_ground_truth_feedback',
        updated_at: ts,
      };
      if (params.ja4 && (params.apply_to_ja4 || params.verdict_label === 'scraper_swarm')) {
        state.risk_cache[`ja4:${params.ja4}`] = {
          score,
          classification: params.verdict_label,
          action: params.action_override,
          source: 'human_feedback',
          reason: 'operator_ja4_override',
          updated_at: ts,
        };
      }
      if (params.ip && params.verdict_label === 'scraper_swarm') {
        state.risk_cache[`ip:${params.ip}`] = {
          score,
          classification: params.verdict_label,
          action: params.action_override,
          source: 'human_feedback',
          reason: 'operator_ip_swarm_override',
          updated_at: ts,
        };
      }

      const sid = `Session:${params.session_id}`;
      const vid = `Verdict:${params.verdict_label}`;
      upsertGraphNode(state, {
        id: sid,
        raw_id: params.session_id,
        label: params.session_id.slice(0, 12),
        type: 'Session',
        risk: score,
        properties: {
          id: params.session_id,
          classification: params.verdict_label,
          risk_score: score,
          last_seen: ts,
        },
      });
      upsertGraphNode(state, {
        id: vid,
        raw_id: params.verdict_label,
        label: `Verdict: ${params.verdict_label}`,
        type: 'Verdict',
        risk: score,
        properties: { label: params.verdict_label },
      });
      upsertGraphEdge(state, sid, vid, 'ADJUDICATED_AS', {
        confidence: 1.0,
        source: 'human_feedback',
        reasoning: params.reasoning,
        rule_hint: params.action_override,
        ts,
      });

      state.totals.tier3_adjudications += 1;
      state.recent_verdicts.unshift(verdictRecord);
    },
    { forceFreshRead: true }
  );

  return verdictRecord;
}

export async function registerCloudSite(site: RegisteredSite): Promise<void> {
  await mutateCloudState(
    (state) => {
      state.registry.sites = [
        site,
        ...state.registry.sites.filter((s) => s.site_id !== site.site_id),
      ];
    },
    { forceFreshRead: true }
  );
}

export async function registerCloudAgent(agent: AgentKeyPublic): Promise<void> {
  await mutateCloudState(
    (state) => {
      state.registry.agents = [
        agent,
        ...state.registry.agents.filter((a) => a.agent_id !== agent.agent_id),
      ];
      upsertGraphNode(state, {
        id: `AgentIdentity:${agent.agent_id}`,
        raw_id: agent.agent_id,
        label: agent.agent_name.slice(0, 18),
        type: 'AgentIdentity',
        risk: 0.05,
        properties: {
          id: agent.agent_id,
          operator: agent.operator,
          agent_name: agent.agent_name,
          purpose: agent.purpose,
          max_rps: agent.max_rps,
          verified: true,
        },
      });
    },
    { forceFreshRead: true }
  );
}

export async function recordCloudWaitlist(entry: {
  email: string;
  domain: string;
  monthly_requests: string;
  ts: number;
}): Promise<number> {
  const nonce = crypto.randomBytes(4).toString('hex');
  if (isS3Configured()) {
    try {
      await s3PutJson(`waitlist/${entry.ts}-${nonce}.json`, entry);
    } catch {
      // ignore individual object write hiccup
    }
  }

  const { result } = await mutateCloudState(
    (state) => {
      state.waitlist_count = (state.waitlist_count || 142) + 1;
      return state.waitlist_count;
    },
    { forceFreshRead: true }
  );

  return result;
}

// ============================================================================
// OUTBOUND HTTPS RTX 3080 GPU WORKER QUEUE & VERDICT ENGINE
// ============================================================================

const AUTO_SIM_TEMPLATES = [
  {
    ip: '143.198.114.62',
    asn: 'AS14061',
    asn_org: 'DigitalOcean, LLC',
    ja4: 'ja4_t13d1312h2_3c91f0a4e812',
    ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    risk_score: 0.64,
    pointer_entropy: 0.0,
    webdriver: false,
    software_gl: false,
    reasons: ['spoofed_chrome_ua_missing_sec_fetch', 'fixed_320ms_pagination_cadence', 'datacenter_asn'],
    paths: [
      '/demo-store?page=1',
      '/demo-store?page=2',
      '/demo-store?page=3',
      '/catalog/gpu-clusters',
      '/pricing-feed',
    ],
    summary:
      'Sequential 5-page catalog & pricing traversal at fixed 320ms intervals from AS14061 DigitalOcean with Chrome/126 UA, zero pointer entropy beacon, and missing Sec-Fetch headers.',
  },
  {
    ip: '45.76.208.91',
    asn: 'AS20473',
    asn_org: 'The Constant Company (Vultr)',
    ja4: 'ja4_t13d0900h1_httpx_py312',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0 Safari/537.36',
    risk_score: 0.68,
    pointer_entropy: 0.12,
    webdriver: false,
    software_gl: true,
    reasons: ['tls_ja4_ua_mismatch_python_httpx', 'low_kinematic_entropy', 'datacenter_asn'],
    paths: [
      '/pricing-feed',
      '/catalog/h200-nvlink-rack',
      '/catalog/b200-nvl72-superpod-slice',
      '/articles/state-of-agentic-traffic-2026',
      '/demo-store',
    ],
    summary:
      'High-value GPU SKU & pricing-feed harvesting every 320ms from AS20473 Vultr compute IP; TLS JA4 matches Python httpx while HTTP User-Agent claims macOS Chrome 125 without RFC 9421 Agent-Identity.',
  },
  {
    ip: '185.213.154.119',
    asn: 'AS39351',
    asn_org: '31173 Services AB (Mullvad VPN)',
    ja4: 'ja4_t13d1516h2_safari17_9f1a',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15',
    risk_score: 0.54,
    pointer_entropy: 3.38,
    webdriver: false,
    software_gl: false,
    reasons: ['privacy_vpn_exit_asn', 'delayed_pointer_entropy_beacon_3.38_bits'],
    paths: [
      '/demo-store',
      '/articles/rfc-9421-self-identifying-agents',
      '/articles/agentic-web',
      '/docs',
      '/demo-store?category=GPU+Clusters',
    ],
    summary:
      'Initial 0.54 risk score from shared Mullvad VPN exit IP, followed by organic 3.38-bit pointer trajectory entropy, Apple M3 hardware WebGL, and human reading dwell cadence (8–19s per article).',
  },
  {
    ip: '65.108.91.44',
    asn: 'AS24940',
    asn_org: 'Hetzner Online GmbH',
    ja4: 'ja4_t13d1516h2_chr_headless',
    ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    risk_score: 0.66,
    pointer_entropy: 0.24,
    webdriver: true,
    software_gl: true,
    reasons: ['swiftshader_software_webgl', 'linear_320ms_crawl_cadence', 'hosting_asn_hetzner'],
    paths: [
      '/demo-store',
      '/catalog/gpu-clusters?page=1',
      '/catalog/gpu-clusters?page=2',
      '/catalog/rtx-edge-inference-pod',
      '/pricing-feed',
    ],
    summary:
      'Headless Chromium container on AS24940 Hetzner with Google SwiftShader software WebGL rasterizer and synthetic 0.24-bit linear scroll loop across 5 SKU endpoints at 320ms intervals.',
  },
];

export async function recordWorkerHeartbeat(hb: WorkerHeartbeat): Promise<void> {
  const container = getCacheContainer();
  container.heartbeat = hb;
  container.heartbeatFetchedAt = Date.now();
  if (isS3Configured()) {
    try {
      await s3PutJson('worker-heartbeat.json', hb);
    } catch {
      // ignore transient S3 error
    }
  }
}

export async function getWorkerStatus(): Promise<WorkerStatusResponse> {
  const container = getCacheContainer();
  const now = Date.now();
  let hb = container.heartbeat;

  if ((!hb || now - container.heartbeatFetchedAt >= HEARTBEAT_CACHE_TTL_MS) && isS3Configured()) {
    try {
      const remote = await s3GetJson<WorkerHeartbeat>('worker-heartbeat.json');
      if (remote) {
        hb = remote;
        container.heartbeat = remote;
        container.heartbeatFetchedAt = now;
      }
    } catch {
      // keep cached heartbeat if S3 unavailable
    }
  }

  const state = await getCloudState(false);
  const lastPollMs = hb?.last_poll_ms || 0;
  const online = Boolean(lastPollMs > 0 && now - lastPollMs < 30_000);

  return {
    online,
    worker_id: hb?.worker_id || 'rtx3080-home-01',
    gpu_name: hb?.gpu_name || 'NVIDIA GeForce RTX 3080',
    ollama_model: hb?.ollama_model || 'gemma4:12b',
    last_poll_ms: lastPollMs,
    pending_jobs_count: state.pending_gpu_jobs.filter((j) => j.status === 'pending').length,
    tier3_adjudications: state.totals.tier3_adjudications,
  };
}

export async function pollAndLeaseWorkerJobs(params: {
  worker_id: string;
  gpu_name: string;
  ollama_model: string;
  auto_simulate: boolean;
}): Promise<PendingGpuJob[]> {
  const now = Date.now();
  await recordWorkerHeartbeat({
    online: true,
    worker_id: params.worker_id,
    gpu_name: params.gpu_name,
    ollama_model: params.ollama_model,
    last_poll_ms: now,
  });

  const { result } = await mutateCloudState(
    (state) => {
      let changed = false;
      const ts = Date.now();

      // 1. Reclaim any leased jobs whose lease_expires_ms < Date.now()
      for (const job of state.pending_gpu_jobs) {
        if (job.status === 'leased' && (job.lease_expires_ms || 0) < ts) {
          job.status = 'pending';
          job.lease_expires_ms = undefined;
          job.leased_by = undefined;
          changed = true;
        }
      }

      const pendingCount = state.pending_gpu_jobs.filter((j) => j.status === 'pending').length;

      // 2. Auto-simulate 1 realistic ambiguous stealth traversal session if requested, 0 pending, >30s since last
      if (
        params.auto_simulate &&
        pendingCount === 0 &&
        ts - (state.last_auto_sim_ms || 0) > 30_000
      ) {
        const seq = (state.auto_sim_seq || 0) + 1;
        state.auto_sim_seq = seq;
        state.last_auto_sim_ms = ts;

        const tpl = AUTO_SIM_TEMPLATES[seq % AUTO_SIM_TEMPLATES.length];
        const sessionId = `ses_amb_${crypto.randomBytes(4).toString('hex')}`;
        const devFp = tpl.software_gl ? 'dev_swiftshader_99b1e4c2' : `dev_${crypto.randomBytes(4).toString('hex')}`;

        const isHumanVpn = tpl.pointer_entropy > 2;
        const cadenceStep = isHumanVpn ? 9400 : 320;
        const simHits = tpl.paths.map((p, idx) => ({
          path: p,
          method: 'GET',
          status: 200,
          ts_ms: ts - (tpl.paths.length - 1 - idx) * cadenceStep,
          latency_us: 410 + idx * 14,
        }));

        const simJob: PendingGpuJob = {
          job_id: `job_${ts.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
          session_id: sessionId,
          site_id: 'demo.agendetect.com',
          risk_score: tpl.risk_score,
          status: 'pending',
          created_ms: ts,
          context: {
            ip: tpl.ip,
            asn: tpl.asn,
            asn_org: tpl.asn_org,
            is_hosting: !isHumanVpn,
            ja4: tpl.ja4,
            device_fp: devFp,
            ua: tpl.ua,
            trigger_reason: tpl.reasons[0],
            reasons: tpl.reasons,
            sample_paths: tpl.paths,
            hits: simHits,
            has_telemetry: isHumanVpn || tpl.software_gl,
            request_count: tpl.paths.length,
            cadence_ms: cadenceStep,
            pointer_entropy: tpl.pointer_entropy,
            scroll_entropy: tpl.pointer_entropy > 1 ? 1.84 : 0.05,
            webdriver: tpl.webdriver,
            software_gl: tpl.software_gl,
            header_consistency: tpl.pointer_entropy > 1 ? 0.91 : 0.28,
            graph_summary: tpl.summary,
          },
        };
        state.pending_gpu_jobs.push(simJob);

        // Emit synthetic traversal event & graph neighborhood so it renders live in SSE & SubgraphExplorer!
        const evt: RecentEvent = {
          event_id: `evt_amb_${ts.toString(36)}_${seq}`,
          ts_ms: ts,
          event_type: 'http',
          site_id: 'demo.agendetect.com',
          session_id: sessionId,
          ip: tpl.ip,
          asn: tpl.asn,
          asn_org: tpl.asn_org,
          ja4: tpl.ja4,
          device_fp: devFp,
          method: 'GET',
          path: tpl.paths[0],
          status: 200,
          edge_latency_us: 436,
          risk_score: tpl.risk_score,
          classification: tpl.pointer_entropy > 2 ? 'human' : 'unverified_agent',
          action: state.policy.shadow_mode ? 'ALLOW' : 'THROTTLE',
          intended_action: 'THROTTLE',
          shadow_mode: state.policy.shadow_mode,
          ua: tpl.ua,
          pointer_entropy: tpl.pointer_entropy,
          webdriver: tpl.webdriver,
          software_gl: tpl.software_gl,
          reasons: tpl.reasons,
        };
        state.recent_events.unshift(evt);
        state.totals.total_requests += 5;
        state.totals.unverified_agent += 5;
        state.totals.actions.THROTTLE += 5;

        const sid = `Session:${sessionId}`;
        const ipId = `IP:${tpl.ip}`;
        const asnNum = tpl.asn.replace(/^AS/i, '');
        const asnId = `ASN:${asnNum}`;
        const ja4Id = `JA4Fingerprint:${tpl.ja4}`;
        upsertGraphNode(state, {
          id: sid,
          raw_id: sessionId,
          label: sessionId.slice(0, 12),
          type: 'Session',
          risk: tpl.risk_score,
          properties: {
            id: sessionId,
            site_id: 'demo.agendetect.com',
            classification: 'unverified_agent',
            risk_score: tpl.risk_score,
            request_count: 5,
            pointer_entropy: tpl.pointer_entropy,
            webdriver: tpl.webdriver,
            ua: tpl.ua,
          },
        });
        upsertGraphNode(state, {
          id: ipId,
          raw_id: tpl.ip,
          label: tpl.ip,
          type: 'IP',
          risk: tpl.risk_score,
          properties: { addr: tpl.ip, risk_score: tpl.risk_score },
        });
        upsertGraphNode(state, {
          id: asnId,
          raw_id: asnNum,
          label: `${tpl.asn} ${tpl.asn_org.slice(0, 12)}`,
          type: 'ASN',
          risk: 0.65,
          properties: { number: asnNum, org: tpl.asn_org, is_hosting: true },
        });
        upsertGraphNode(state, {
          id: ja4Id,
          raw_id: tpl.ja4,
          label: tpl.ja4.length > 18 ? `${tpl.ja4.slice(0, 11)}…${tpl.ja4.slice(-4)}` : tpl.ja4,
          type: 'JA4Fingerprint',
          risk: tpl.risk_score,
          properties: { hash: tpl.ja4, risk_score: tpl.risk_score },
        });
        upsertGraphEdge(state, sid, ipId, 'FROM_IP');
        upsertGraphEdge(state, ipId, asnId, 'IN_ASN');
        upsertGraphEdge(state, sid, ja4Id, 'USED_TLS');
        upsertGraphEdge(state, sid, 'Endpoint:/pricing-feed', 'HIT', {
          status: 200,
          method: 'GET',
        });

        changed = true;
      }

      // 3. Lease up to 3 pending jobs
      const leasedNow: PendingGpuJob[] = [];
      for (const job of state.pending_gpu_jobs) {
        if (job.status === 'pending' && leasedNow.length < 3) {
          job.status = 'leased';
          job.lease_expires_ms = ts + 45_000;
          job.leased_by = params.worker_id;
          leasedNow.push(structuredClone(job));
          changed = true;
        }
      }

      return { leasedNow, changed };
    },
    {
      forceFreshRead: true,
      skipWriteIfFalse: (r) => !r.changed,
    }
  );

  return result.leasedNow;
}

export async function submitWorkerVerdict(payload: {
  job_id: string;
  session_id: string;
  verdict: {
    classification?: string;
    confidence?: number;
    reasoning?: string;
    rule_hint?: string;
    recommended_action?: string;
  };
  model?: string;
  gpu_name?: string;
  latency_ms?: number;
  worker_id?: string;
}): Promise<{ verdict: VerdictRecord; remaining_jobs: number }> {
  const validClasses = new Set<TrafficClassification>([
    'human',
    'verified_agent',
    'unverified_agent',
    'scraper_swarm',
  ]);
  const rawCls = (payload.verdict?.classification || 'unverified_agent') as TrafficClassification;
  const classification: TrafficClassification = validClasses.has(rawCls)
    ? rawCls
    : 'unverified_agent';

  const confidence = Math.max(
    0.1,
    Math.min(1.0, Number(payload.verdict?.confidence ?? 0.89))
  );
  const defaultActionMap: Record<TrafficClassification, GovernanceAction> = {
    human: 'ALLOW',
    verified_agent: 'ALLOW',
    unverified_agent: 'SERVE_LITE',
    scraper_swarm: 'BLOCK',
  };
  const ruleHint =
    payload.verdict?.rule_hint ||
    payload.verdict?.recommended_action ||
    defaultActionMap[classification];

  const model = (payload.model || 'gemma4:12b').trim();
  const gpuName = (payload.gpu_name || 'NVIDIA GeForce RTX 3080').trim();
  const workerId = (payload.worker_id || 'rtx3080-home-01').trim();
  const latencyMs = Math.max(1, Math.round(Number(payload.latency_ms || 340)));
  const ts = Date.now();

  await recordWorkerHeartbeat({
    online: true,
    worker_id: workerId,
    gpu_name: gpuName,
    ollama_model: model,
    last_poll_ms: ts,
  });

  const { result } = await mutateCloudState(
    (state) => {
      const matchedJob = state.pending_gpu_jobs.find(
        (j) => j.job_id === payload.job_id || j.session_id === payload.session_id
      );

      state.pending_gpu_jobs = state.pending_gpu_jobs.filter(
        (j) => j.job_id !== payload.job_id && j.session_id !== payload.session_id
      );

      const resolvedScore =
        classification === 'scraper_swarm'
          ? 0.95
          : classification === 'unverified_agent'
            ? 0.74
            : classification === 'verified_agent'
              ? 0.08
              : 0.12;

      const verdictRecord: VerdictRecord = {
        job_id: payload.job_id,
        session_id: payload.session_id,
        classification,
        confidence: Number(confidence.toFixed(2)),
        reasoning:
          (payload.verdict?.reasoning || '').trim() ||
          `RTX 3080 Tier-3 adjudication classified session ${payload.session_id} as ${classification} (${ruleHint}).`,
        rule_hint: ruleHint,
        source: 'llm',
        model,
        gpu_name: gpuName,
        worker_id: workerId,
        latency_ms: latencyMs,
        ts_ms: ts,
        ip: matchedJob?.context.ip,
        ja4: matchedJob?.context.ja4,
        sample_paths: matchedJob?.context.sample_paths || ['/demo-store', '/pricing-feed'],
      };

      state.risk_cache[`session:${payload.session_id}`] = {
        score: resolvedScore,
        classification,
        source: 'llm',
        reason: `tier3_${model}_verdict`,
        updated_at: ts,
      };
      if (matchedJob?.context.ja4 && classification === 'scraper_swarm') {
        state.risk_cache[`ja4:${matchedJob.context.ja4}`] = {
          score: 0.94,
          classification: 'scraper_swarm',
          action: 'BLOCK',
          source: 'llm',
          reason: 'tier3_ja4_swarm_confirmed',
          updated_at: ts,
        };
      }

      const sid = `Session:${payload.session_id}`;
      const vid = `Verdict:${classification}`;
      upsertGraphNode(state, {
        id: sid,
        raw_id: payload.session_id,
        label: payload.session_id.slice(0, 12),
        type: 'Session',
        risk: resolvedScore,
        properties: {
          id: payload.session_id,
          classification,
          risk_score: resolvedScore,
          last_seen: ts,
        },
      });
      upsertGraphNode(state, {
        id: vid,
        raw_id: classification,
        label: `Verdict: ${classification}`,
        type: 'Verdict',
        risk: resolvedScore,
        properties: { label: classification },
      });
      upsertGraphEdge(state, sid, vid, 'ADJUDICATED_AS', {
        confidence: verdictRecord.confidence,
        source: 'llm',
        model,
        gpu_name: gpuName,
        worker_id: workerId,
        reasoning: verdictRecord.reasoning,
        rule_hint: ruleHint,
        ts,
      });

      state.totals.tier3_adjudications += 1;
      state.recent_verdicts.unshift(verdictRecord);

      return {
        verdict: verdictRecord,
        remaining_jobs: state.pending_gpu_jobs.length,
      };
    },
    { forceFreshRead: true }
  );

  return result;
}
