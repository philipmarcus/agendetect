import { NextResponse } from 'next/server';
import { getCloudOverview, isCloudEngineEnabled } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';
import {
  buildFallbackOverview,
  getLastMinuteKeys,
  parsePolicyFromHash,
} from '@/lib/fallback-data';
import type {
  ActiveCluster,
  GovernanceAction,
  MinuteBucket,
  OverviewResponse,
  RecentEvent,
  TrafficClassification,
  VerdictRecord,
} from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function toInt(val: string | undefined): number {
  if (!val) return 0;
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function toFloat(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeEvent(raw: Record<string, unknown>): RecentEvent {
  let reasons: string[] = [];
  if (Array.isArray(raw.reasons)) {
    reasons = raw.reasons.map(String);
  } else if (typeof raw.reasons_json === 'string') {
    try {
      const parsed = JSON.parse(raw.reasons_json);
      if (Array.isArray(parsed)) reasons = parsed.map(String);
    } catch {
      // ignore
    }
  }

  return {
    event_id: String(raw.event_id || raw.request_id || `evt_${Date.now()}`),
    ts_ms: toFloat(raw.ts_ms || raw.ts, Date.now()),
    event_type: raw.event_type ? String(raw.event_type) : 'http',
    site_id: String(raw.site_id || 'demo.agendetect.com'),
    session_id: String(raw.session_id || ''),
    ip: String(raw.ip || ''),
    asn: raw.asn ? String(raw.asn) : undefined,
    asn_org: raw.asn_org ? String(raw.asn_org) : undefined,
    ja4: String(raw.ja4 || ''),
    device_fp: raw.device_fp ? String(raw.device_fp) : undefined,
    agent_id: raw.agent_id ? String(raw.agent_id) : undefined,
    agent_operator: raw.agent_operator ? String(raw.agent_operator) : undefined,
    agent_purpose: raw.agent_purpose ? String(raw.agent_purpose) : undefined,
    agent_verified: raw.agent_verified === '1' || raw.agent_verified === true,
    method: String(raw.method || 'GET'),
    path: String(raw.path || '/'),
    status: toFloat(raw.status, 200),
    edge_latency_us: toFloat(raw.edge_latency_us || raw.latency_us, 450),
    risk_score: toFloat(raw.risk_score, 0),
    classification: (raw.classification as TrafficClassification) || 'human',
    action: (raw.action as GovernanceAction) || 'ALLOW',
    intended_action: (raw.intended_action as GovernanceAction) || (raw.action as GovernanceAction) || 'ALLOW',
    shadow_mode: raw.shadow_mode === 'true' || raw.shadow_mode === true,
    ua: raw.ua ? String(raw.ua) : undefined,
    pointer_entropy:
      raw.pointer_entropy !== undefined && raw.pointer_entropy !== ''
        ? toFloat(raw.pointer_entropy)
        : undefined,
    webdriver: raw.webdriver === 'true' || raw.webdriver === true,
    reasons,
  };
}

export async function GET() {
  if (isCloudEngineEnabled()) {
    return NextResponse.json(await getCloudOverview());
  }

  const redis = await getRedis();
  if (!redis) {
    return NextResponse.json(buildFallbackOverview());
  }

  try {
    const minuteKeys = getLastMinuteKeys(30);
    const pipeline = redis.pipeline();

    pipeline.hgetall('ag:stats:totals');
    for (const m of minuteKeys) {
      pipeline.hgetall(m.key);
    }
    pipeline.hgetall('ag:config:policy');
    pipeline.hgetall('ag:clusters:active');
    pipeline.lrange('ag:recent:events', 0, 39);
    pipeline.lrange('ag:recent:verdicts', 0, 24);

    const results = await pipeline.exec();
    if (!results) {
      return NextResponse.json(buildFallbackOverview());
    }

    let cursor = 0;
    const totalsHash = (results[cursor++]?.[1] as Record<string, string>) || {};

    const timeline: MinuteBucket[] = [];
    for (const m of minuteKeys) {
      const bucket = (results[cursor++]?.[1] as Record<string, string>) || {};
      timeline.push({
        minute: m.minute,
        label: m.label,
        human: toInt(bucket.human),
        verified_agent: toInt(bucket.verified_agent),
        unverified_agent: toInt(bucket.unverified_agent),
        scraper_swarm: toInt(bucket.scraper_swarm),
        throttled_or_blocked: toInt(bucket.throttled_or_blocked),
      });
    }

    const policyHash = (results[cursor++]?.[1] as Record<string, string>) || {};
    const clustersHash = (results[cursor++]?.[1] as Record<string, string>) || {};
    const rawEvents = (results[cursor++]?.[1] as string[]) || [];
    const rawVerdicts = (results[cursor++]?.[1] as string[]) || [];

    const policy = parsePolicyFromHash(policyHash);

    const clusters: ActiveCluster[] = [];
    for (const [cid, jsonStr] of Object.entries(clustersHash)) {
      try {
        const parsed = JSON.parse(jsonStr) as ActiveCluster;
        clusters.push({
          ...parsed,
          cluster_id: parsed.cluster_id || cid,
          sample_ips: Array.isArray(parsed.sample_ips) ? parsed.sample_ips : [],
          top_endpoints: Array.isArray(parsed.top_endpoints) ? parsed.top_endpoints : [],
          risk_score: toFloat(parsed.risk_score, 0.8),
        });
      } catch {
        // skip malformed cluster entry
      }
    }
    clusters.sort((a, b) => b.risk_score - a.risk_score || b.distinct_ips - a.distinct_ips);

    const recent_events: RecentEvent[] = [];
    for (const item of rawEvents) {
      try {
        const parsed = JSON.parse(item) as Record<string, unknown>;
        recent_events.push(normalizeEvent(parsed));
      } catch {
        // skip malformed event
      }
    }

    const recent_verdicts: VerdictRecord[] = [];
    for (const item of rawVerdicts) {
      try {
        const parsed = JSON.parse(item) as VerdictRecord;
        recent_verdicts.push({
          ...parsed,
          confidence: toFloat(parsed.confidence, 0.85),
          latency_ms: toFloat(parsed.latency_ms, 0),
          ts_ms: toFloat(parsed.ts_ms, Date.now()),
          sample_paths: Array.isArray(parsed.sample_paths) ? parsed.sample_paths : [],
        });
      } catch {
        // skip malformed verdict
      }
    }

    const latencySum = toInt(totalsHash.latency_us_sum);
    const latencyCount = toInt(totalsHash.latency_count);
    const avg_latency_us =
      latencyCount > 0
        ? Math.round(latencySum / latencyCount)
        : recent_events.length > 0
          ? Math.round(
              recent_events.reduce((acc, e) => acc + e.edge_latency_us, 0) / recent_events.length
            )
          : 0;

    const human = toInt(totalsHash['class:human']);
    const verified_agent = toInt(totalsHash['class:verified_agent']);
    const unverified_agent = toInt(totalsHash['class:unverified_agent']);
    const scraper_swarm = toInt(totalsHash['class:scraper_swarm']);
    const total_requests =
      toInt(totalsHash.total_requests) ||
      human + verified_agent + unverified_agent + scraper_swarm;

    const response: OverviewResponse = {
      totals: {
        total_requests,
        human,
        verified_agent,
        unverified_agent,
        scraper_swarm,
        actions: {
          ALLOW: toInt(totalsHash['action:ALLOW']),
          SERVE_LITE: toInt(totalsHash['action:SERVE_LITE']),
          THROTTLE: toInt(totalsHash['action:THROTTLE']),
          CHALLENGE: toInt(totalsHash['action:CHALLENGE']),
          BLOCK: toInt(totalsHash['action:BLOCK']),
        },
        tier3_adjudications: toInt(totalsHash.tier3_adjudications) || recent_verdicts.length,
        bandwidth_saved_bytes: toInt(totalsHash.bandwidth_saved_bytes),
        avg_latency_us,
      },
      timeline,
      policy,
      clusters,
      recent_events,
      recent_verdicts,
      demo_fallback: false,
      generated_at: Date.now(),
    };

    return NextResponse.json(response);
  } catch {
    return NextResponse.json(buildFallbackOverview());
  }
}
