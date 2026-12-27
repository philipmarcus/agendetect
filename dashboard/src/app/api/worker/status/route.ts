import { NextResponse } from 'next/server';
import { getWorkerStatus } from '@/lib/cloud-engine';
import { canUseRedisWorkerBridge, getRedisWorkerStatus } from '@/lib/redis-worker-bridge';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  if (await canUseRedisWorkerBridge()) {
    const redisStatus = await getRedisWorkerStatus();
    if (redisStatus) return NextResponse.json(redisStatus);
  }
  const status = await getWorkerStatus();
  return NextResponse.json(status);
}
