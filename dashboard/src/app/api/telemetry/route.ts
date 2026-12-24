import { NextResponse } from 'next/server';
import { ingestCloudTelemetry, isCloudEngineEnabled } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Agent-Identity, Agent-Signature',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request: Request) {
  let payload: {
    site_id?: string;
    session_id?: string;
    device_fp?: string;
    ts?: number;
    path?: string;
    signals?: Record<string, unknown>;
  } = {};

  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Invalid telemetry payload' },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  if (isCloudEngineEnabled()) {
    const res = await ingestCloudTelemetry(payload);
    const response = NextResponse.json(
      { ok: true, session_id: res.session_id },
      { status: 202, headers: CORS_HEADERS }
    );
    const cookieHdr = request.headers.get('cookie') || '';
    if (!cookieHdr.includes('_ag_sid=')) {
      response.cookies.set('_ag_sid', res.session_id, {
        path: '/',
        maxAge: 1800,
        sameSite: 'lax',
      });
    }
    return response;
  }

  const sessionId = payload.session_id || `ses_${Date.now().toString(16)}`;
  const redis = await getRedis();
  if (redis) {
    try {
      const sig = payload.signals || {};
      const webdriver = Boolean(sig.webdriver);
      const pointerEntropy = Number(sig.pointer_entropy || 0);
      const score = webdriver ? 0.85 : pointerEntropy >= 1.8 ? 0.08 : 0.25;
      await redis.hset(`ag:risk:session:${sessionId}`, {
        score: score.toFixed(2),
        classification: webdriver ? 'unverified_agent' : 'human',
        source: 'edge',
        reason: 'telemetry_beacon',
        updated_at: String(Date.now()),
      });
      await redis.expire(`ag:risk:session:${sessionId}`, 1800);
    } catch {
      // ignore
    }
  }

  return NextResponse.json(
    { ok: true, session_id: sessionId },
    { status: 202, headers: CORS_HEADERS }
  );
}
