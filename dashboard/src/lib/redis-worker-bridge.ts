import { getRedis } from './redis';
import { runCypher } from './memgraph';
import type { WorkerStatusResponse } from './types';

const WORKER_HEARTBEAT_KEY = 'ag:worker:heartbeat';
const STREAM_KEY = 'ag:adjudicate';
const GROUP_NAME = 'ag_https_worker_cg';

function isS3CloudMode(): boolean {
  return Boolean((process.env.AG_S3_BUCKET || '').trim());
}

export async function canUseRedisWorkerBridge(): Promise<boolean> {
  if (isS3CloudMode()) return false;
  const r = await getRedis();
  return r !== null;
}

export async function getRedisWorkerStatus(): Promise<WorkerStatusResponse | null> {
  const r = await getRedis();
  if (!r) return null;

  const [hbRaw, tier3Raw, streamLen] = await Promise.all([
    r.get(WORKER_HEARTBEAT_KEY),
    r.hget('ag:stats:totals', 'tier3_adjudications'),
    r.xlen(STREAM_KEY).catch(() => 0),
  ]);

  let hb: { worker_id?: string; gpu_name?: string; ollama_model?: string; last_poll_ms?: number } = {};
  if (hbRaw) {
    try {
      hb = JSON.parse(hbRaw);
    } catch {
      hb = {};
    }
  }
  const lastPoll = Number(hb.last_poll_ms || 0);
  return {
    online: lastPoll > 0 && Date.now() - lastPoll < 30000,
    worker_id: hb.worker_id || 'rtx3080-home-192',
    gpu_name: hb.gpu_name || 'NVIDIA GeForce RTX 3080 (10GB)',
    ollama_model: hb.ollama_model || 'ollama/gemma4:12b',
    last_poll_ms: lastPoll,
    pending_jobs_count: Number(streamLen || 0),
    tier3_adjudications: Number(tier3Raw || 0),
  };
}

export async function pollRedisWorkerJobs(opts: {
  worker_id: string;
  gpu_name: string;
  ollama_model: string;
}) {
  const r = await getRedis();
  if (!r) return null;

  const nowMs = Date.now();
  await r.set(
    WORKER_HEARTBEAT_KEY,
    JSON.stringify({
      online: true,
      worker_id: opts.worker_id,
      gpu_name: opts.gpu_name,
      ollama_model: opts.ollama_model,
      last_poll_ms: nowMs,
    }),
    'EX',
    120
  );

  try {
    await r.xgroup('CREATE', STREAM_KEY, GROUP_NAME, '0', 'MKSTREAM');
  } catch {
    // Group already exists
  }

  const res = (await r
    .xreadgroup('GROUP', GROUP_NAME, opts.worker_id, 'COUNT', 2, 'STREAMS', STREAM_KEY, '>')
    .catch(() => null)) as Array<[string, Array<[string, string[]]>]> | null;

  if (!res || res.length === 0) return [];
  const entries = res[0]?.[1] || [];
  const jobs = [];

  for (const [streamId, flat] of entries) {
    const map: Record<string, string> = {};
    for (let i = 0; i < flat.length; i += 2) {
      map[flat[i]] = flat[i + 1];
    }
    const sessionId = map.session_id || `ses_${streamId}`;
    const siteId = map.site_id || 'demo.agendetect.com';
    const riskScore = Number(map.risk_score || '0.58');

    // Enrich from Memgraph 2-hop context if available
    const rows = await runCypher<{
      ua?: string;
      pointer_entropy?: number;
      webdriver?: boolean;
      ip?: string;
      asn?: string;
      asn_org?: string;
      is_hosting?: boolean;
      ja4?: string;
      shared_ja4_ips?: number;
      hits?: Array<{ path: string; ts: number; status: number; method: string }>;
    }>(
      `MATCH (s:Session {id: $sid})
       OPTIONAL MATCH (s)-[:FROM_IP]->(ip:IP)
       OPTIONAL MATCH (ip)-[:IN_ASN]->(asn:ASN)
       OPTIONAL MATCH (s)-[:USED_TLS]->(j:JA4Fingerprint)
       OPTIONAL MATCH (other:Session)-[:USED_TLS]->(j)
       OPTIONAL MATCH (other)-[:FROM_IP]->(oip:IP)
       WITH s, ip, asn, j, count(DISTINCT oip.addr) AS sharedIps
       OPTIONAL MATCH (s)-[h:HIT]->(ep:Endpoint)
       WITH s, ip, asn, j, sharedIps, h, ep ORDER BY h.ts ASC
       RETURN s.ua AS ua, s.pointer_entropy AS pointer_entropy, s.webdriver AS webdriver,
              ip.addr AS ip, asn.number AS asn, asn.org AS asn_org, asn.is_hosting AS is_hosting,
              j.hash AS ja4, sharedIps AS shared_ja4_ips,
              collect({path: ep.path, ts: h.ts, status: h.status, method: h.method})[-15..] AS hits
       LIMIT 1`,
      { sid: sessionId }
    );

    const row = rows?.[0];
    jobs.push({
      job_id: streamId,
      session_id: sessionId,
      site_id: siteId,
      risk_score: riskScore,
      context: {
        session_id: sessionId,
        site_id: siteId,
        ip: row?.ip || map.ip || '198.51.100.42',
        asn: row?.asn || 'AS20473',
        asn_org: row?.asn_org || 'Cloud Hosting Provider',
        is_hosting: row?.is_hosting ?? true,
        ja4: row?.ja4 || map.ja4 || 'ja4_h2_t13_unknown',
        shared_ja4_ips: Number(row?.shared_ja4_ips || 1),
        device_fp: map.device_fp || '',
        ua: row?.ua || 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
        edge_risk_score: riskScore,
        pointer_entropy: Number(row?.pointer_entropy ?? 0.15),
        webdriver: Boolean(row?.webdriver ?? false),
        request_count: row?.hits?.length || 4,
        hits: (row?.hits || []).filter((h) => Boolean(h?.path)),
      },
    });
  }

  return jobs;
}

export async function submitRedisWorkerVerdict(input: {
  job_id: string;
  session_id: string;
  verdict: {
    classification?: string;
    confidence?: number;
    reasoning?: string;
    rule_hint?: string;
    recommended_action?: string;
  };
  model: string;
  gpu_name: string;
  latency_ms?: number;
  worker_id: string;
}) {
  const r = await getRedis();
  if (!r) return null;

  const nowMs = Date.now();
  const cls = input.verdict.classification || 'unverified_agent';
  const conf = Number(input.verdict.confidence ?? 0.85);
  const reasoning = input.verdict.reasoning || 'Adjudicated by remote RTX 3080 GPU worker.';
  const ruleHint = input.verdict.rule_hint || `monitor:session:${input.session_id}`;
  const recAction =
    input.verdict.recommended_action ||
    (cls === 'scraper_swarm' ? 'BLOCK' : cls === 'unverified_agent' ? 'THROTTLE' : 'ALLOW');

  const calibratedScore =
    cls === 'human'
      ? Math.max(0.04, 0.25 * (1 - conf))
      : cls === 'verified_agent'
      ? 0.05
      : cls === 'scraper_swarm'
      ? Math.min(0.98, 0.8 + 0.18 * conf)
      : Math.min(0.92, 0.55 + 0.35 * conf);

  await runCypher(
    `MERGE (s:Session {id: $sid})
     MERGE (v:Verdict {label: $cls})
     MERGE (s)-[rel:ADJUDICATED_AS {source: 'llm'}]->(v)
     SET rel.confidence = $conf, rel.reasoning = $reasoning, rel.rule_hint = $ruleHint,
         rel.model = $model, rel.ts = $ts, s.classification = $cls, s.risk_score = $score`,
    {
      sid: input.session_id,
      cls,
      conf,
      reasoning,
      ruleHint,
      model: input.model,
      ts: nowMs,
      score: Number(calibratedScore.toFixed(4)),
    }
  );

  const verdictRecord = {
    session_id: input.session_id,
    classification: cls,
    confidence: conf,
    reasoning,
    rule_hint: ruleHint,
    recommended_action: recAction,
    source: 'llm',
    model: input.model,
    gpu_name: input.gpu_name,
    worker_id: input.worker_id,
    latency_ms: input.latency_ms || 0,
    ts_ms: nowMs,
  };

  const pipe = r.pipeline();
  pipe.hset(`ag:risk:session:${input.session_id}`, {
    score: calibratedScore.toFixed(4),
    classification: cls,
    source: 'llm',
    reason: reasoning.slice(0, 220),
    rule_action: recAction,
    updated_at: String(nowMs),
  });
  pipe.expire(`ag:risk:session:${input.session_id}`, 1800);
  pipe.hincrby('ag:stats:totals', 'tier3_adjudications', 1);
  pipe.lpush('ag:recent:verdicts', JSON.stringify(verdictRecord));
  pipe.ltrim('ag:recent:verdicts', 0, 99);
  pipe.publish('ag:live', JSON.stringify({ type: 'verdict', payload: verdictRecord }));
  if (input.job_id.includes('-')) {
    pipe.xack(STREAM_KEY, GROUP_NAME, input.job_id);
  }
  await pipe.exec();

  return { session_id: input.session_id, classification: cls, mode: 'redis_memgraph' };
}
