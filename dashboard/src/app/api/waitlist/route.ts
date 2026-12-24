import { NextResponse } from 'next/server';
import { isCloudEngineEnabled, recordCloudWaitlist } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';
import { getFallbackStore } from '@/lib/fallback-data';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: {
    email?: string;
    domain?: string;
    monthly_requests?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const email = (body.email || '').trim().toLowerCase();
  const domain = (body.domain || '').trim().toLowerCase();
  const monthlyRequests = (body.monthly_requests || '250k-5m').trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json(
      { ok: false, error: 'Please enter a valid work email address.' },
      { status: 400 }
    );
  }

  const record = {
    email,
    domain: domain || email.split('@')[1] || '',
    monthly_requests: monthlyRequests,
    ts: Date.now(),
  };

  const store = getFallbackStore();
  store.waitlist.unshift(record);

  if (isCloudEngineEnabled()) {
    const queueSize = await recordCloudWaitlist(record);
    return NextResponse.json({
      ok: true,
      entry: record,
      queue_size: queueSize,
      demo_fallback: false,
    });
  }

  const redis = await getRedis();
  if (!redis) {
    return NextResponse.json({
      ok: true,
      entry: record,
      queue_size: 142 + store.waitlist.length,
      demo_fallback: true,
    });
  }

  try {
    const len = await redis.lpush('ag:waitlist', JSON.stringify(record));
    return NextResponse.json({
      ok: true,
      entry: record,
      queue_size: 140 + len,
      demo_fallback: false,
    });
  } catch {
    return NextResponse.json({
      ok: true,
      entry: record,
      queue_size: 142 + store.waitlist.length,
      demo_fallback: true,
    });
  }
}
