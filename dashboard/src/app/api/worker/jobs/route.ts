import { NextResponse } from 'next/server';
import { pollAndLeaseWorkerJobs } from '@/lib/cloud-engine';
import { canUseRedisWorkerBridge, pollRedisWorkerJobs } from '@/lib/redis-worker-bridge';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function isAuthorizedWorker(request: Request): boolean {
  const expected = (process.env.WORKER_SHARED_SECRET || 'ag_rtx_worker_2026_9c4e1b').trim();
  const auth = request.headers.get('authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return false;
  const token = auth.slice(7).trim();
  return Boolean(token && token === expected);
}

export async function GET(request: Request) {
  if (!isAuthorizedWorker(request)) {
    return NextResponse.json(
      { ok: false, error: 'Unauthorized: invalid or missing worker Bearer token.' },
      { status: 401 }
    );
  }

  const url = new URL(request.url);
  const autoSimParam = (url.searchParams.get('auto_simulate') || '').toLowerCase();
  const autoSimulate = autoSimParam === '1' || autoSimParam === 'true';

  const workerId = (request.headers.get('x-worker-id') || 'rtx3080-home-01').trim();
  const gpuName = (request.headers.get('x-worker-gpu') || 'NVIDIA GeForce RTX 3080').trim();
  const ollamaModel = (request.headers.get('x-worker-model') || 'gemma4:12b').trim();

  if (await canUseRedisWorkerBridge()) {
    const redisJobs = await pollRedisWorkerJobs({
      worker_id: workerId,
      gpu_name: gpuName,
      ollama_model: ollamaModel,
    });
    if (redisJobs) {
      return NextResponse.json({ ok: true, jobs: redisJobs });
    }
  }

  const leased = await pollAndLeaseWorkerJobs({
    worker_id: workerId,
    gpu_name: gpuName,
    ollama_model: ollamaModel,
    auto_simulate: autoSimulate,
  });

  return NextResponse.json({
    ok: true,
    jobs: leased.map((j) => ({
      job_id: j.job_id,
      session_id: j.session_id,
      site_id: j.site_id,
      risk_score: j.risk_score,
      context: j.context,
    })),
  });
}
