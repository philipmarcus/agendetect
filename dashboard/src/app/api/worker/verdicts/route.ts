import { NextResponse } from 'next/server';
import { submitWorkerVerdict } from '@/lib/cloud-engine';
import { canUseRedisWorkerBridge, submitRedisWorkerVerdict } from '@/lib/redis-worker-bridge';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function isAuthorizedWorker(request: Request): boolean {
  const expected = (process.env.WORKER_SHARED_SECRET || 'ag_rtx_worker_2026_9c4e1b').trim();
  const auth = request.headers.get('authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return false;
  const token = auth.slice(7).trim();
  return Boolean(token && token === expected);
}

export async function POST(request: Request) {
  if (!isAuthorizedWorker(request)) {
    return NextResponse.json(
      { ok: false, error: 'Unauthorized: invalid or missing worker Bearer token.' },
      { status: 401 }
    );
  }

  let body: {
    job_id?: string;
    session_id?: string;
    verdict?: {
      classification?: string;
      confidence?: number;
      reasoning?: string;
      rule_hint?: string;
      recommended_action?: string;
    };
    classification?: string;
    confidence?: number;
    reasoning?: string;
    rule_hint?: string;
    recommended_action?: string;
    model?: string;
    gpu_name?: string;
    latency_ms?: number;
    worker_id?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
  }

  const jobId = (body.job_id || '').trim();
  const sessionId = (body.session_id || '').trim();

  if (!jobId && !sessionId) {
    return NextResponse.json(
      { ok: false, error: 'job_id or session_id is required.' },
      { status: 400 }
    );
  }

  const verdictObj = body.verdict || {
    classification: body.classification,
    confidence: body.confidence,
    reasoning: body.reasoning,
    rule_hint: body.rule_hint,
    recommended_action: body.recommended_action,
  };

  if (await canUseRedisWorkerBridge()) {
    const redisRes = await submitRedisWorkerVerdict({
      job_id: jobId || `job_direct_${Date.now()}`,
      session_id: sessionId || jobId,
      verdict: verdictObj,
      model: body.model || request.headers.get('x-worker-model') || 'gemma4:12b',
      gpu_name: body.gpu_name || request.headers.get('x-worker-gpu') || 'NVIDIA GeForce RTX 3080',
      latency_ms: body.latency_ms,
      worker_id: body.worker_id || request.headers.get('x-worker-id') || 'rtx3080-home-01',
    });
    if (redisRes) {
      return NextResponse.json({ ok: true, ...redisRes });
    }
  }

  const result = await submitWorkerVerdict({
    job_id: jobId || `job_direct_${Date.now()}`,
    session_id: sessionId || jobId,
    verdict: verdictObj,
    model: body.model || request.headers.get('x-worker-model') || 'gemma4:12b',
    gpu_name: body.gpu_name || request.headers.get('x-worker-gpu') || 'NVIDIA GeForce RTX 3080',
    latency_ms: body.latency_ms,
    worker_id: body.worker_id || request.headers.get('x-worker-id') || 'rtx3080-home-01',
  });

  return NextResponse.json({
    ok: true,
    ...result,
  });
}
