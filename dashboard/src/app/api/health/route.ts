import { NextResponse } from 'next/server';
import { getWorkerStatus, isCloudEngineEnabled } from '@/lib/cloud-engine';
import { isS3Configured } from '@/lib/s3-client';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const cloudMode = isCloudEngineEnabled();
  const s3Ready = isS3Configured();
  const worker = cloudMode ? await getWorkerStatus() : null;

  return NextResponse.json({
    ok: true,
    service: 'agendetect-cloud-control-plane',
    mode: cloudMode ? 'aws_amplify_s3_serverless' : 'redis_memgraph',
    s3_configured: s3Ready,
    s3_bucket: process.env.AG_S3_BUCKET || null,
    region: process.env.AG_AWS_REGION || 'us-east-1',
    rtx_worker_online: worker?.online ?? false,
    ts: Date.now(),
  });
}
