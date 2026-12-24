import type {
  ActiveCluster,
  GovernanceAction,
  GraphEdge,
  GraphNode,
  MinuteBucket,
  OverviewResponse,
  PolicyConfig,
  RecentEvent,
  RegisteredSite,
  SubgraphResponse,
  TrafficClassification,
  VerdictRecord,
  AgentKeyPublic,
} from './types';

export const DEFAULT_POLICY: PolicyConfig = {
  shadow_mode: false,
  ambiguous_low: 0.4,
  ambiguous_high: 0.75,
  throttle_threshold: 0.62,
  block_threshold: 0.88,
  tarpit_ms: 350,
  action_matrix: {
    human: 'ALLOW',
    verified_agent: 'ALLOW',
    unverified_agent: 'THROTTLE',
    scraper_swarm: 'BLOCK',
  },
};

declare global {
  // eslint-disable-next-line no-var
  var __agFallbackStore:
    | {
        policy: PolicyConfig;
        verdicts: VerdictRecord[];
        sites: RegisteredSite[];
        mintedAgents: AgentKeyPublic[];
        waitlist: Array<{
          email: string;
          domain: string;
          monthly_requests: string;
          ts: number;
        }>;
      }
    | undefined;
}

export function getFallbackStore() {
  if (!global.__agFallbackStore) {
    global.__agFallbackStore = {
      policy: structuredClone(DEFAULT_POLICY),
      verdicts: [],
      sites: [
        {
          site_id: 'demo.agendetect.com',
          domain: 'demo.agendetect.com',
          name: 'AgenDetect Demo Publisher & GPU Catalog',
          upstream_url: 'http://demo-target:8085',
          mode: 'active',
          created_at: Date.now() - 86400_000 * 14,
          built_in: true,
        },
      ],
      mintedAgents: [],
      waitlist: [],
    };
  }
  return global.__agFallbackStore;
}

export function parsePolicyFromHash(raw: Record<string, string> | null | undefined): PolicyConfig {
  if (!raw || Object.keys(raw).length === 0) {
    return structuredClone(getFallbackStore().policy);
  }

  let actionMatrix = structuredClone(DEFAULT_POLICY.action_matrix);
  if (raw.action_matrix) {
    try {
      const parsed = JSON.parse(raw.action_matrix) as Partial<
        Record<TrafficClassification, GovernanceAction>
      >;
      actionMatrix = {
        human: parsed.human || DEFAULT_POLICY.action_matrix.human,
        verified_agent: parsed.verified_agent || DEFAULT_POLICY.action_matrix.verified_agent,
        unverified_agent: parsed.unverified_agent || DEFAULT_POLICY.action_matrix.unverified_agent,
        scraper_swarm: parsed.scraper_swarm || DEFAULT_POLICY.action_matrix.scraper_swarm,
      };
    } catch {
      // keep default matrix
    }
  }

  const num = (val: string | undefined, fallback: number) => {
    if (val === undefined || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };

  return {
    shadow_mode: raw.shadow_mode === 'true',
    ambiguous_low: num(raw.ambiguous_low, DEFAULT_POLICY.ambiguous_low),
    ambiguous_high: num(raw.ambiguous_high, DEFAULT_POLICY.ambiguous_high),
    throttle_threshold: num(raw.throttle_threshold, DEFAULT_POLICY.throttle_threshold),
    block_threshold: num(raw.block_threshold, DEFAULT_POLICY.block_threshold),
    tarpit_ms: Math.round(num(raw.tarpit_ms, DEFAULT_POLICY.tarpit_ms)),
    action_matrix: actionMatrix,
  };
}

export function getLastMinuteKeys(count = 30): Array<{ key: string; minute: string; label: string }> {
  const now = Date.now();
  const items: Array<{ key: string; minute: string; label: string }> = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now - i * 60_000);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const min = String(d.getUTCMinutes()).padStart(2, '0');
    const minute = `${yyyy}${mm}${dd}${hh}${min}`;
    items.push({
      key: `ag:stats:minute:${minute}`,
      minute,
      label: `${hh}:${min}`,
    });
  }
  return items;
}

export function buildFallbackOverview(): OverviewResponse {
  const store = getFallbackStore();
  const now = Date.now();
  const minuteKeys = getLastMinuteKeys(30);

  const timeline: MinuteBucket[] = minuteKeys.map((m, idx) => {
    const wave = Math.sin(idx * 0.35);
    const burst = idx >= 20 && idx <= 26 ? 1.85 : 1.0;
    const human = Math.round(52 + wave * 11 + (idx % 3) * 4);
    const verified_agent = Math.round(24 + Math.cos(idx * 0.28) * 6);
    const unverified_agent = Math.round(19 + Math.sin(idx * 0.5) * 5);
    const scraper_swarm = Math.round((28 + (idx % 5) * 3) * burst);
    return {
      minute: m.minute,
      label: m.label,
      human,
      verified_agent,
      unverified_agent,
      scraper_swarm,
      throttled_or_blocked: unverified_agent + scraper_swarm,
    };
  });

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

  const baseVerdicts: VerdictRecord[] = [
    {
      session_id: 'ses_7c41d9a20f1e',
      classification: 'unverified_agent',
      confidence: 0.92,
      reasoning:
        'Session traversed 11 paginated /catalog/gpu-clusters?page=* routes at fixed 410ms cadence with Chrome/126 UA, zero DOM pointer telemetry beacon, and missing Sec-Fetch-User headers. Behavioral signature matches autonomous RAG price-harvesting agent omitting RFC 9421 Agent-Identity.',
      rule_hint: 'SERVE_LITE',
      source: 'llm',
      model: 'gemma4:12b',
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
        '2-hop Memgraph neighborhood reveals JA4 ja4_t13d1516h2_8daaf6152771 shared across 18 distinct AS14061/AS20473 hosting IPs within 90 seconds, coupled with a honeypot /_ag/trap traversal.',
      rule_hint: 'BLOCK',
      source: 'llm',
      model: 'gemma4:12b',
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
      latency_ms: 356,
      ts_ms: now - 92_000,
      ip: '198.199.74.12',
      ja4: 'ja4_t13d1516h2_chr_headless',
      sample_paths: ['/catalog/inference-nodes', '/pricing-feed'],
    },
  ];

  const recent_verdicts = [...store.verdicts, ...baseVerdicts].slice(0, 25);

  const recent_events: RecentEvent[] = [
    {
      event_id: 'evt_901a',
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
      action: store.policy.action_matrix.verified_agent,
      intended_action: store.policy.action_matrix.verified_agent,
      shadow_mode: store.policy.shadow_mode,
      reasons: ['rfc9421_ed25519_verified', 'within_declared_rps_15'],
    },
    {
      event_id: 'evt_901b',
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
      status: store.policy.shadow_mode ? 200 : 403,
      edge_latency_us: 390,
      risk_score: 0.94,
      classification: 'scraper_swarm',
      action: store.policy.shadow_mode ? 'ALLOW' : 'BLOCK',
      intended_action: 'BLOCK',
      shadow_mode: store.policy.shadow_mode,
      reasons: ['hot_cache_ja4_swarm_fanout_18_ips', 'datacenter_asn'],
    },
    {
      event_id: 'evt_901c',
      ts_ms: now - 3700,
      site_id: 'demo.agendetect.com',
      session_id: 'ses_hum_91f4a0',
      ip: '73.162.41.198',
      asn: 'AS7922',
      asn_org: 'Comcast Cable Communications',
      ja4: 'ja4_t13d1516h2_chr126_mac',
      device_fp: 'dev_83ab901c22f1',
      method: 'GET',
      path: '/catalog/h200-nvlink',
      status: 200,
      edge_latency_us: 518,
      risk_score: 0.09,
      classification: 'human',
      action: 'ALLOW',
      intended_action: 'ALLOW',
      shadow_mode: store.policy.shadow_mode,
      pointer_entropy: 3.72,
      webdriver: false,
      reasons: ['coherent_browser_sec_headers', 'high_pointer_entropy_beacon'],
    },
    {
      event_id: 'evt_901d',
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
      action: store.policy.shadow_mode ? 'ALLOW' : 'THROTTLE',
      intended_action: 'THROTTLE',
      shadow_mode: store.policy.shadow_mode,
      reasons: ['spoofed_chrome_ua_missing_sec_fetch', 'no_telemetry_beacon'],
    },
    {
      event_id: 'evt_901e',
      ts_ms: now - 6900,
      site_id: 'demo.agendetect.com',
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
      path: '/docs/agent-policy',
      status: 200,
      edge_latency_us: 461,
      risk_score: 0.06,
      classification: 'verified_agent',
      action: 'ALLOW',
      intended_action: 'ALLOW',
      shadow_mode: store.policy.shadow_mode,
      reasons: ['rfc9421_ed25519_verified', 'within_declared_rps_10'],
    },
    {
      event_id: 'evt_901f',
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
      status: store.policy.shadow_mode ? 200 : 403,
      edge_latency_us: 344,
      risk_score: 0.98,
      classification: 'scraper_swarm',
      action: store.policy.shadow_mode ? 'ALLOW' : 'BLOCK',
      intended_action: 'BLOCK',
      shadow_mode: store.policy.shadow_mode,
      reasons: ['honeypot_trap_triggered', 'ja4_swarm_cluster'],
    },
    {
      event_id: 'evt_901g',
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
      path: '/pricing-feed',
      status: 200,
      edge_latency_us: 509,
      risk_score: 0.11,
      classification: 'verified_agent',
      action: 'SERVE_LITE',
      intended_action: 'SERVE_LITE',
      shadow_mode: store.policy.shadow_mode,
      reasons: ['rfc9421_ed25519_verified', 'markdown_lite_negotiated'],
    },
    {
      event_id: 'evt_901h',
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
      shadow_mode: store.policy.shadow_mode,
      pointer_entropy: 3.64,
      webdriver: false,
      reasons: ['llm_tier3_cleared_human', 'high_pointer_entropy_beacon'],
    },
  ];

  return {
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
      tier3_adjudications: 1_842 + store.verdicts.length,
      bandwidth_saved_bytes: 942_518_400,
      avg_latency_us: 492,
    },
    timeline,
    policy: structuredClone(store.policy),
    clusters,
    recent_events,
    recent_verdicts,
    demo_fallback: true,
    generated_at: now,
  };
}

export function buildFallbackSubgraph(
  focus: string | null,
  focusType = 'overview'
): SubgraphResponse {
  const nodes: GraphNode[] = [
    // Swarm JA4 & Device hubs
    {
      id: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771',
      raw_id: 'ja4_t13d1516h2_8daaf6152771',
      label: 'ja4_t13d15...2771',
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
      id: 'DeviceFingerprint:dev_swiftshader_99b1e4c2',
      raw_id: 'dev_swiftshader_99b1e4c2',
      label: 'dev_swifts...e4c2',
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
    // Swarm sessions + rotating IPs + ASNs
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
      id: 'Session:ses_swarm_78f10c',
      raw_id: 'ses_swarm_78f10c',
      label: 'ses_swarm_78',
      type: 'Session',
      risk: 0.92,
      properties: {
        id: 'ses_swarm_78f10c',
        site_id: 'demo.agendetect.com',
        classification: 'scraper_swarm',
        risk_score: 0.92,
        request_count: 28,
        pointer_entropy: 0,
        webdriver: true,
      },
    },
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
      id: 'IP:138.197.88.203',
      raw_id: '138.197.88.203',
      label: '138.197.88.203',
      type: 'IP',
      risk: 0.9,
      properties: { addr: '138.197.88.203', risk_score: 0.9 },
    },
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

    // Ambiguous / Stealth sessions adjudicated by Tier 3 LLM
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
      id: 'JA4Fingerprint:ja4_t13d1312h2_3c91f0a4e812',
      raw_id: 'ja4_t13d1312h2_3c91f0a4e812',
      label: 'ja4_t13d13...e812',
      type: 'JA4Fingerprint',
      risk: 0.78,
      properties: {
        hash: 'ja4_t13d1312h2_3c91f0a4e812',
        ip_count: 6,
        session_count: 9,
        risk_score: 0.78,
      },
    },
    {
      id: 'IP:143.198.52.109',
      raw_id: '143.198.52.109',
      label: '143.198.52.109',
      type: 'IP',
      risk: 0.68,
      properties: { addr: '143.198.52.109', risk_score: 0.68 },
    },

    // Ambiguous VPN Human cleared by Tier 3 LLM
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
      id: 'IP:185.213.154.68',
      raw_id: '185.213.154.68',
      label: '185.213.154.68',
      type: 'IP',
      risk: 0.35,
      properties: { addr: '185.213.154.68', risk_score: 0.35 },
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

    // Verified Agents (RFC 9421)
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
      id: 'IP:34.198.71.14',
      raw_id: '34.198.71.14',
      label: '34.198.71.14',
      type: 'IP',
      risk: 0.12,
      properties: { addr: '34.198.71.14', risk_score: 0.12 },
    },
    {
      id: 'ASN:16509',
      raw_id: '16509',
      label: 'AS16509 AWS',
      type: 'ASN',
      risk: 0.25,
      properties: { number: 16509, org: 'Amazon.com, Inc.', is_hosting: true },
    },

    // Endpoints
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

    // Verdicts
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
  ];

  const edges: GraphEdge[] = [
    // Swarm JA4 fan-out
    {
      id: 'e1',
      source: 'Session:ses_9b02e81c44d3',
      target: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771',
      type: 'USED_TLS',
      properties: {},
    },
    {
      id: 'e2',
      source: 'Session:ses_swarm_22d19b',
      target: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771',
      type: 'USED_TLS',
      properties: {},
    },
    {
      id: 'e3',
      source: 'Session:ses_swarm_44a81f',
      target: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771',
      type: 'USED_TLS',
      properties: {},
    },
    {
      id: 'e4',
      source: 'Session:ses_swarm_78f10c',
      target: 'JA4Fingerprint:ja4_t13d1516h2_8daaf6152771',
      type: 'USED_TLS',
      properties: {},
    },
    // Swarm Device fan-out
    {
      id: 'e5',
      source: 'Session:ses_9b02e81c44d3',
      target: 'DeviceFingerprint:dev_swiftshader_99b1e4c2',
      type: 'USED_DEVICE',
      properties: {},
    },
    {
      id: 'e6',
      source: 'Session:ses_swarm_22d19b',
      target: 'DeviceFingerprint:dev_swiftshader_99b1e4c2',
      type: 'USED_DEVICE',
      properties: {},
    },
    {
      id: 'e7',
      source: 'Session:ses_swarm_44a81f',
      target: 'DeviceFingerprint:dev_swiftshader_99b1e4c2',
      type: 'USED_DEVICE',
      properties: {},
    },
    // Swarm IPs -> ASNs
    {
      id: 'e8',
      source: 'Session:ses_9b02e81c44d3',
      target: 'IP:159.89.214.41',
      type: 'FROM_IP',
      properties: {},
    },
    {
      id: 'e9',
      source: 'Session:ses_swarm_22d19b',
      target: 'IP:167.99.118.92',
      type: 'FROM_IP',
      properties: {},
    },
    {
      id: 'e10',
      source: 'Session:ses_swarm_44a81f',
      target: 'IP:45.76.192.14',
      type: 'FROM_IP',
      properties: {},
    },
    {
      id: 'e11',
      source: 'Session:ses_swarm_78f10c',
      target: 'IP:138.197.88.203',
      type: 'FROM_IP',
      properties: {},
    },
    { id: 'e12', source: 'IP:159.89.214.41', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    { id: 'e13', source: 'IP:167.99.118.92', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    { id: 'e14', source: 'IP:138.197.88.203', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    { id: 'e15', source: 'IP:45.76.192.14', target: 'ASN:20473', type: 'IN_ASN', properties: {} },
    // Swarm Hits & Verdict
    {
      id: 'e16',
      source: 'Session:ses_9b02e81c44d3',
      target: 'Endpoint:/catalog/gpu-clusters',
      type: 'HIT',
      properties: { status: 403, method: 'GET' },
    },
    {
      id: 'e17',
      source: 'Session:ses_9b02e81c44d3',
      target: 'Endpoint:/pricing-feed',
      type: 'HIT',
      properties: { status: 403, method: 'GET' },
    },
    {
      id: 'e18',
      source: 'Session:ses_swarm_22d19b',
      target: 'Endpoint:/_ag/trap',
      type: 'HIT',
      properties: { status: 403, method: 'GET' },
    },
    {
      id: 'e19',
      source: 'Session:ses_swarm_44a81f',
      target: 'Endpoint:/catalog/gpu-clusters',
      type: 'HIT',
      properties: { status: 403, method: 'GET' },
    },
    {
      id: 'e20',
      source: 'Session:ses_9b02e81c44d3',
      target: 'Verdict:scraper_swarm',
      type: 'ADJUDICATED_AS',
      properties: { confidence: 0.96, source: 'llm' },
    },

    // Stealth session
    {
      id: 'e21',
      source: 'Session:ses_7c41d9a20f1e',
      target: 'JA4Fingerprint:ja4_t13d1312h2_3c91f0a4e812',
      type: 'USED_TLS',
      properties: {},
    },
    {
      id: 'e22',
      source: 'Session:ses_7c41d9a20f1e',
      target: 'IP:143.198.52.109',
      type: 'FROM_IP',
      properties: {},
    },
    { id: 'e23', source: 'IP:143.198.52.109', target: 'ASN:14061', type: 'IN_ASN', properties: {} },
    {
      id: 'e24',
      source: 'Session:ses_7c41d9a20f1e',
      target: 'Endpoint:/pricing-feed',
      type: 'HIT',
      properties: { status: 200, method: 'GET' },
    },
    {
      id: 'e25',
      source: 'Session:ses_7c41d9a20f1e',
      target: 'Endpoint:/catalog/gpu-clusters',
      type: 'HIT',
      properties: { status: 200, method: 'GET' },
    },
    {
      id: 'e26',
      source: 'Session:ses_7c41d9a20f1e',
      target: 'Verdict:unverified_agent',
      type: 'ADJUDICATED_AS',
      properties: { confidence: 0.92, source: 'llm', rule_hint: 'SERVE_LITE' },
    },

    // Cleared human session
    {
      id: 'e27',
      source: 'Session:ses_3e90a2b71c08',
      target: 'IP:185.213.154.68',
      type: 'FROM_IP',
      properties: {},
    },
    {
      id: 'e28',
      source: 'Session:ses_3e90a2b71c08',
      target: 'DeviceFingerprint:dev_apple_m3_7712ca',
      type: 'USED_DEVICE',
      properties: {},
    },
    {
      id: 'e29',
      source: 'Session:ses_3e90a2b71c08',
      target: 'Endpoint:/articles/agentic-web',
      type: 'HIT',
      properties: { status: 200, method: 'GET' },
    },
    {
      id: 'e30',
      source: 'Session:ses_3e90a2b71c08',
      target: 'Verdict:human',
      type: 'ADJUDICATED_AS',
      properties: { confidence: 0.88, source: 'llm' },
    },

    // Verified Agents
    {
      id: 'e31',
      source: 'Session:ses_perp_881a2c',
      target: 'AgentIdentity:ag_perplexity_verified',
      type: 'CLAIMED_ID',
      properties: {},
    },
    {
      id: 'e32',
      source: 'Session:ses_perp_881a2c',
      target: 'IP:34.198.71.14',
      type: 'FROM_IP',
      properties: {},
    },
    { id: 'e33', source: 'IP:34.198.71.14', target: 'ASN:16509', type: 'IN_ASN', properties: {} },
    {
      id: 'e34',
      source: 'Session:ses_perp_881a2c',
      target: 'Endpoint:/articles/agentic-web',
      type: 'HIT',
      properties: { status: 200, method: 'GET' },
    },
    {
      id: 'e35',
      source: 'Session:ses_claude_419f0e',
      target: 'AgentIdentity:ag_anthropic_research',
      type: 'CLAIMED_ID',
      properties: {},
    },
    {
      id: 'e36',
      source: 'Session:ses_claude_419f0e',
      target: 'Endpoint:/articles/agentic-web',
      type: 'HIT',
      properties: { status: 200, method: 'GET' },
    },
  ];

  // Overlay any operator feedback verdicts recorded in fallback store
  const store = getFallbackStore();
  for (const fv of store.verdicts) {
    const sid = `Session:${fv.session_id}`;
    const vid = `Verdict:${fv.classification}`;
    if (!nodes.some((n) => n.id === sid)) {
      nodes.push({
        id: sid,
        raw_id: fv.session_id,
        label: fv.session_id.slice(0, 12),
        type: 'Session',
        risk: fv.classification === 'scraper_swarm' ? 0.95 : fv.classification === 'human' ? 0.08 : 0.5,
        properties: {
          id: fv.session_id,
          classification: fv.classification,
        },
      });
    }
    if (!nodes.some((n) => n.id === vid)) {
      nodes.push({
        id: vid,
        raw_id: fv.classification,
        label: `Verdict: ${fv.classification}`,
        type: 'Verdict',
        risk: fv.classification === 'scraper_swarm' ? 0.95 : 0.1,
        properties: { label: fv.classification },
      });
    }
    const edgeId = `fb_${fv.session_id}_${fv.ts_ms}`;
    edges.push({
      id: edgeId,
      source: sid,
      target: vid,
      type: 'ADJUDICATED_AS',
      properties: { confidence: 1.0, source: 'human_feedback', rule_hint: fv.rule_hint },
    });
  }

  if (!focus || focusType === 'overview') {
    return {
      nodes,
      edges,
      focus: null,
      focus_type: 'overview',
      demo_fallback: true,
    };
  }

  const rawFocus = focus.includes(':') ? focus.split(':').slice(1).join(':') : focus;
  const anchor = nodes.find((n) => n.id === focus || n.raw_id === rawFocus);
  if (!anchor) {
    return {
      nodes,
      edges,
      focus: rawFocus,
      focus_type: focusType,
      demo_fallback: true,
    };
  }

  // 2-hop BFS neighborhood filter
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
    demo_fallback: true,
  };
}
