import { NextResponse } from 'next/server';
import { isCloudEngineEnabled, recordCloudFeedback } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';
import { runCypher } from '@/lib/memgraph';
import { getFallbackStore } from '@/lib/fallback-data';
import type {
  GovernanceAction,
  TrafficClassification,
  VerdictRecord,
} from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const VALID_CLASSES = new Set<TrafficClassification>([
  'human',
  'verified_agent',
  'unverified_agent',
  'scraper_swarm',
]);

const VALID_ACTIONS = new Set<GovernanceAction>([
  'ALLOW',
  'SERVE_LITE',
  'THROTTLE',
  'CHALLENGE',
  'BLOCK',
]);

function defaultActionForClass(cls: TrafficClassification): GovernanceAction {
  switch (cls) {
    case 'human':
      return 'ALLOW';
    case 'verified_agent':
      return 'ALLOW';
    case 'unverified_agent':
      return 'THROTTLE';
    case 'scraper_swarm':
      return 'BLOCK';
  }
}

function defaultScoreForClass(cls: TrafficClassification): number {
  switch (cls) {
    case 'human':
      return 0.06;
    case 'verified_agent':
      return 0.08;
    case 'unverified_agent':
      return 0.72;
    case 'scraper_swarm':
      return 0.96;
  }
}

export async function POST(request: Request) {
  let body: {
    session_id?: string;
    ja4?: string;
    ip?: string;
    verdict_label?: TrafficClassification;
    action_override?: GovernanceAction;
    apply_to_ja4?: boolean;
    notes?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const verdictLabel = body.verdict_label;
  if (!verdictLabel || !VALID_CLASSES.has(verdictLabel)) {
    return NextResponse.json(
      { ok: false, error: 'Invalid verdict_label. Expected human | verified_agent | unverified_agent | scraper_swarm.' },
      { status: 400 }
    );
  }

  const sessionId = (body.session_id || '').trim() || (body.ja4 ? `ja4_scope_${body.ja4.slice(0, 12)}` : '');
  if (!sessionId && !body.ja4 && !body.ip) {
    return NextResponse.json(
      { ok: false, error: 'At least one of session_id, ja4, or ip is required.' },
      { status: 400 }
    );
  }

  const actionOverride: GovernanceAction =
    body.action_override && VALID_ACTIONS.has(body.action_override)
      ? body.action_override
      : defaultActionForClass(verdictLabel);

  const score = defaultScoreForClass(verdictLabel);
  const ts = Date.now();
  const reasoning =
    body.notes?.trim() ||
    `Operator ground-truth override classified entity as ${verdictLabel} with ${actionOverride} enforcement.`;

  const verdictRecord: VerdictRecord = {
    session_id: sessionId || body.ja4 || body.ip || 'operator_target',
    classification: verdictLabel,
    confidence: 1.0,
    reasoning,
    rule_hint: actionOverride,
    source: 'human_feedback',
    model: 'operator-ground-truth',
    latency_ms: 1,
    ts_ms: ts,
    ip: body.ip || '',
    ja4: body.ja4 || '',
    sample_paths: ['/dashboard#ground-truth-override'],
  };

  // Update fallback store as well for seamless consistency
  const store = getFallbackStore();
  store.verdicts.unshift(verdictRecord);
  if (store.verdicts.length > 50) store.verdicts.length = 50;

  if (isCloudEngineEnabled()) {
    const cloudVerdict = await recordCloudFeedback({
      session_id: verdictRecord.session_id,
      ja4: body.ja4,
      ip: body.ip,
      verdict_label: verdictLabel,
      action_override: actionOverride,
      apply_to_ja4: body.apply_to_ja4,
      reasoning,
    });
    return NextResponse.json({
      ok: true,
      verdict: cloudVerdict,
      graph_updated: true,
      redis_updated: true,
      demo_fallback: false,
    });
  }

  // 1. Write (:Session)-[:ADJUDICATED_AS]->(:Verdict) to Memgraph
  let graphUpdated = false;
  if (sessionId) {
    const cypherRes = await runCypher(
      `
      MERGE (s:Session {id: $session_id})
      SET s.classification = $verdict_label,
          s.risk_score = $score,
          s.last_seen = $ts
      MERGE (v:Verdict {label: $verdict_label})
      CREATE (s)-[:ADJUDICATED_AS {
        confidence: 1.0,
        source: 'human_feedback',
        reasoning: $reasoning,
        rule_hint: $action_override,
        ts: $ts
      }]->(v)
      RETURN s.id AS sid
      `,
      {
        session_id: sessionId,
        verdict_label: verdictLabel,
        score,
        reasoning,
        action_override: actionOverride,
        ts,
      }
    );
    graphUpdated = Boolean(cypherRes);
  }

  if (body.ja4 && (body.apply_to_ja4 || verdictLabel === 'scraper_swarm')) {
    await runCypher(
      `
      MERGE (j:JA4Fingerprint {hash: $ja4})
      SET j.risk_score = $score
      RETURN j.hash AS h
      `,
      { ja4: body.ja4, score }
    );
  }

  // 2. Write Redis Hot Cache + ag:recent:verdicts + ag:live Pub/Sub
  let redisUpdated = false;
  const redis = await getRedis();
  if (redis) {
    try {
      const pipeline = redis.pipeline();
      const cacheFields = {
        score: score.toFixed(2),
        classification: verdictLabel,
        source: 'human_feedback',
        reason: 'operator_ground_truth_feedback',
        rule_action: actionOverride,
        updated_at: String(ts),
      };

      if (sessionId) {
        const sKey = `ag:risk:session:${sessionId}`;
        pipeline.hset(sKey, cacheFields);
        pipeline.expire(sKey, 1800);
      }

      if (body.ja4 && (body.apply_to_ja4 !== false || verdictLabel === 'scraper_swarm')) {
        const jKey = `ag:risk:ja4:${body.ja4}`;
        pipeline.hset(jKey, cacheFields);
        pipeline.expire(jKey, 1800);
      }

      if (body.ip && verdictLabel === 'scraper_swarm') {
        const ipKey = `ag:risk:ip:${body.ip}`;
        pipeline.hset(ipKey, cacheFields);
        pipeline.expire(ipKey, 1800);
      }

      const verdictJson = JSON.stringify(verdictRecord);
      pipeline.lpush('ag:recent:verdicts', verdictJson);
      pipeline.ltrim('ag:recent:verdicts', 0, 99);
      pipeline.hincrby('ag:stats:totals', 'tier3_adjudications', 1);
      pipeline.publish(
        'ag:live',
        JSON.stringify({
          type: 'verdict',
          payload: verdictRecord,
        })
      );

      await pipeline.exec();
      redisUpdated = true;
    } catch {
      redisUpdated = false;
    }
  }

  return NextResponse.json({
    ok: true,
    verdict: verdictRecord,
    graph_updated: graphUpdated,
    redis_updated: redisUpdated,
    demo_fallback: !redisUpdated && !graphUpdated,
  });
}
