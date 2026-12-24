export type TrafficClassification =
  | 'human'
  | 'verified_agent'
  | 'unverified_agent'
  | 'scraper_swarm';

export type GovernanceAction =
  | 'ALLOW'
  | 'SERVE_LITE'
  | 'THROTTLE'
  | 'CHALLENGE'
  | 'BLOCK';

export type ActionMatrix = Record<TrafficClassification, GovernanceAction>;

export interface PolicyConfig {
  shadow_mode: boolean;
  ambiguous_low: number;
  ambiguous_high: number;
  throttle_threshold: number;
  block_threshold: number;
  tarpit_ms: number;
  action_matrix: ActionMatrix;
}

export interface TrafficTotals {
  total_requests: number;
  human: number;
  verified_agent: number;
  unverified_agent: number;
  scraper_swarm: number;
  actions: Record<GovernanceAction, number>;
  tier3_adjudications: number;
  bandwidth_saved_bytes: number;
  avg_latency_us: number;
}

export interface MinuteBucket {
  minute: string;
  label: string;
  human: number;
  verified_agent: number;
  unverified_agent: number;
  scraper_swarm: number;
  throttled_or_blocked: number;
}

export interface ActiveCluster {
  cluster_id: string;
  fingerprint_type: 'ja4' | 'device' | string;
  fingerprint_hash: string;
  distinct_ips: number;
  distinct_sessions: number;
  sample_ips: string[];
  top_endpoints: string[];
  risk_score: number;
  classification: TrafficClassification;
  reason: string;
  updated_at: number;
}

export interface RecentEvent {
  event_id: string;
  ts_ms: number;
  event_type?: string;
  site_id: string;
  session_id: string;
  ip: string;
  asn?: string;
  asn_org?: string;
  ja4: string;
  device_fp?: string;
  agent_id?: string;
  agent_operator?: string;
  agent_purpose?: string;
  agent_verified?: boolean;
  method: string;
  path: string;
  status: number;
  edge_latency_us: number;
  risk_score: number;
  classification: TrafficClassification;
  action: GovernanceAction;
  intended_action: GovernanceAction;
  shadow_mode: boolean;
  ua?: string;
  pointer_entropy?: number;
  scroll_entropy?: number;
  webdriver?: boolean;
  software_gl?: boolean;
  reasons?: string[];
}

export interface VerdictRecord {
  session_id: string;
  classification: TrafficClassification;
  confidence: number;
  reasoning: string;
  rule_hint: GovernanceAction | string;
  source: 'llm' | 'human_feedback' | 'graph' | 'edge' | string;
  model: string;
  latency_ms: number;
  ts_ms: number;
  ip?: string;
  ja4?: string;
  sample_paths?: string[];
  worker_id?: string;
  gpu_name?: string;
  job_id?: string;
}

export interface WorkerHeartbeat {
  online: boolean;
  worker_id: string;
  gpu_name: string;
  ollama_model: string;
  last_poll_ms: number;
}

export interface WorkerStatusResponse {
  online: boolean;
  worker_id: string;
  gpu_name: string;
  ollama_model: string;
  last_poll_ms: number;
  pending_jobs_count: number;
  tier3_adjudications: number;
}

export interface PendingGpuJob {
  job_id: string;
  session_id: string;
  site_id: string;
  risk_score: number;
  status: 'pending' | 'leased';
  created_ms: number;
  lease_expires_ms?: number;
  leased_by?: string;
  context: {
    ip: string;
    asn: string;
    asn_org: string;
    is_hosting?: boolean;
    ja4: string;
    device_fp?: string;
    ua: string;
    trigger_reason: string;
    reasons: string[];
    sample_paths: string[];
    hits?: Array<{
      path: string;
      method: string;
      status: number;
      ts_ms: number;
      latency_us: number;
    }>;
    has_telemetry?: boolean;
    request_count: number;
    cadence_ms?: number;
    pointer_entropy: number;
    scroll_entropy: number;
    webdriver: boolean;
    software_gl: boolean;
    header_consistency: number;
    graph_summary: string;
  };
}

export type GraphNodeType =
  | 'Session'
  | 'IP'
  | 'ASN'
  | 'JA4Fingerprint'
  | 'DeviceFingerprint'
  | 'AgentIdentity'
  | 'Endpoint'
  | 'Verdict';

export interface GraphNode {
  id: string;
  raw_id: string;
  label: string;
  type: GraphNodeType;
  properties: Record<string, unknown>;
  risk: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type:
    | 'FROM_IP'
    | 'IN_ASN'
    | 'USED_TLS'
    | 'USED_DEVICE'
    | 'CLAIMED_ID'
    | 'HIT'
    | 'ADJUDICATED_AS'
    | string;
  properties: Record<string, unknown>;
}

export interface SubgraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  focus: string | null;
  focus_type: string;
  demo_fallback: boolean;
}

export interface OverviewResponse {
  totals: TrafficTotals;
  timeline: MinuteBucket[];
  policy: PolicyConfig;
  clusters: ActiveCluster[];
  recent_events: RecentEvent[];
  recent_verdicts: VerdictRecord[];
  demo_fallback: boolean;
  generated_at: number;
}

export interface AgentKeyPublic {
  agent_id: string;
  operator: string;
  agent_name: string;
  purpose: string;
  max_rps: number;
  contact?: string;
  alg: string;
  public_key_hex: string;
  public_key_b64url: string;
  built_in?: boolean;
  created_at?: number;
}

export interface AgentKeyFixture extends AgentKeyPublic {
  private_seed_hex: string;
  private_seed_b64url: string;
}

export interface RegisteredSite {
  site_id: string;
  domain: string;
  name: string;
  upstream_url: string;
  mode: 'shadow' | 'active';
  created_at: number;
  built_in?: boolean;
}

export interface InspectResponse {
  request_id: string;
  session_id: string;
  ip: string;
  ja4: string;
  device_fp?: string;
  classification: TrafficClassification;
  risk_score: number;
  confidence: number;
  action: GovernanceAction;
  intended_action: GovernanceAction;
  shadow_mode: boolean;
  latency_us: number;
  verified_agent: {
    agent_id: string;
    operator: string;
    agent_name?: string;
    purpose?: string;
    max_rps?: number;
  } | null;
  reasons: string[];
  signals: {
    rps_10s?: number;
    header_consistency?: number;
    pointer_entropy?: number;
    webdriver?: boolean;
    hot_cache_source?: string;
    [key: string]: unknown;
  };
  demo_fallback?: boolean;
}

export interface PlaygroundDuelSide {
  label: string;
  http_status: number;
  roundtrip_us: number;
  edge_latency_us: number;
  headers: Record<string, string>;
  decision: InspectResponse;
  sent_headers: Record<string, string>;
}

export interface PlaygroundCompareResponse {
  stealth_bot: PlaygroundDuelSide;
  verified_agent: PlaygroundDuelSide & {
    decoded_identity: Record<string, unknown>;
    signing_input: string;
  };
  edge_url: string;
  demo_fallback: boolean;
  ts: number;
}
