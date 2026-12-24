import { NextResponse } from 'next/server';
import { getCloudState, isCloudEngineEnabled, updateCloudPolicy } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';
import {
  DEFAULT_POLICY,
  getFallbackStore,
  parsePolicyFromHash,
} from '@/lib/fallback-data';
import type { GovernanceAction, PolicyConfig, TrafficClassification } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const VALID_ACTIONS = new Set<GovernanceAction>([
  'ALLOW',
  'SERVE_LITE',
  'THROTTLE',
  'CHALLENGE',
  'BLOCK',
]);

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export async function GET() {
  if (isCloudEngineEnabled()) {
    const state = await getCloudState(false);
    return NextResponse.json({
      policy: state.policy,
      demo_fallback: false,
    });
  }

  const redis = await getRedis();
  if (!redis) {
    return NextResponse.json({
      policy: getFallbackStore().policy,
      demo_fallback: true,
    });
  }

  try {
    const raw = await redis.hgetall('ag:config:policy');
    const policy = parsePolicyFromHash(raw);
    return NextResponse.json({
      policy,
      demo_fallback: false,
    });
  } catch {
    return NextResponse.json({
      policy: getFallbackStore().policy,
      demo_fallback: true,
    });
  }
}

export async function POST(request: Request) {
  const expectedToken = process.env.ADMIN_TOKEN || 'agendetect-admin-2026';
  const providedToken = request.headers.get('x-admin-token') || '';

  if (!providedToken || providedToken !== expectedToken) {
    return NextResponse.json(
      {
        ok: false,
        locked: true,
        error:
          'Policy modification is locked. Click "Admin Unlock" in the top bar and provide a valid X-Admin-Token.',
      },
      { status: 401 }
    );
  }

  let body: Partial<PolicyConfig>;
  try {
    body = (await request.json()) as Partial<PolicyConfig>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
  }

  const cloudMode = isCloudEngineEnabled();
  const redis = cloudMode ? null : await getRedis();
  let current = cloudMode ? (await getCloudState(true)).policy : getFallbackStore().policy;
  if (redis) {
    try {
      const raw = await redis.hgetall('ag:config:policy');
      current = parsePolicyFromHash(raw);
    } catch {
      // fall back to current
    }
  }

  const classes: TrafficClassification[] = [
    'human',
    'verified_agent',
    'unverified_agent',
    'scraper_swarm',
  ];

  const mergedMatrix = { ...current.action_matrix };
  if (body.action_matrix && typeof body.action_matrix === 'object') {
    for (const cls of classes) {
      const candidate = body.action_matrix[cls];
      if (candidate && VALID_ACTIONS.has(candidate)) {
        mergedMatrix[cls] = candidate;
      }
    }
  }

  const ambiguousLow = clamp(
    Number.isFinite(Number(body.ambiguous_low))
      ? Number(body.ambiguous_low)
      : current.ambiguous_low,
    0.05,
    0.9
  );
  const ambiguousHigh = clamp(
    Number.isFinite(Number(body.ambiguous_high))
      ? Number(body.ambiguous_high)
      : current.ambiguous_high,
    Math.min(0.95, ambiguousLow + 0.05),
    0.98
  );

  const updated: PolicyConfig = {
    shadow_mode:
      typeof body.shadow_mode === 'boolean' ? body.shadow_mode : current.shadow_mode,
    ambiguous_low: Number(ambiguousLow.toFixed(2)),
    ambiguous_high: Number(ambiguousHigh.toFixed(2)),
    throttle_threshold: Number(
      clamp(
        Number.isFinite(Number(body.throttle_threshold))
          ? Number(body.throttle_threshold)
          : current.throttle_threshold,
        0.1,
        0.99
      ).toFixed(2)
    ),
    block_threshold: Number(
      clamp(
        Number.isFinite(Number(body.block_threshold))
          ? Number(body.block_threshold)
          : current.block_threshold,
        0.15,
        1.0
      ).toFixed(2)
    ),
    tarpit_ms: Math.round(
      clamp(
        Number.isFinite(Number(body.tarpit_ms))
          ? Number(body.tarpit_ms)
          : current.tarpit_ms ?? DEFAULT_POLICY.tarpit_ms,
        0,
        5000
      )
    ),
    action_matrix: mergedMatrix,
  };

  getFallbackStore().policy = structuredClone(updated);

  if (cloudMode) {
    await updateCloudPolicy(updated);
    return NextResponse.json({
      ok: true,
      policy: updated,
      demo_fallback: false,
    });
  }

  if (!redis) {
    return NextResponse.json({
      ok: true,
      policy: updated,
      demo_fallback: true,
    });
  }

  try {
    const pipeline = redis.pipeline();
    pipeline.hset('ag:config:policy', {
      shadow_mode: updated.shadow_mode ? 'true' : 'false',
      ambiguous_low: updated.ambiguous_low.toFixed(2),
      ambiguous_high: updated.ambiguous_high.toFixed(2),
      throttle_threshold: updated.throttle_threshold.toFixed(2),
      block_threshold: updated.block_threshold.toFixed(2),
      tarpit_ms: String(updated.tarpit_ms),
      action_matrix: JSON.stringify(updated.action_matrix),
    });
    pipeline.publish(
      'ag:live',
      JSON.stringify({
        type: 'policy',
        payload: updated,
      })
    );
    await pipeline.exec();

    return NextResponse.json({
      ok: true,
      policy: updated,
      demo_fallback: false,
    });
  } catch {
    return NextResponse.json({
      ok: true,
      policy: updated,
      demo_fallback: true,
    });
  }
}
