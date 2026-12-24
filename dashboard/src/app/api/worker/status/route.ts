import { NextResponse } from 'next/server';
import { getWorkerStatus } from '@/lib/cloud-engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const status = await getWorkerStatus();
  return NextResponse.json(status);
}
