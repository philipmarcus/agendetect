import { NextResponse } from 'next/server';
import {
  buildEdgeDecisionHeaders,
  evaluateCloudRequest,
  extractNormalizedHeaders,
} from '@/lib/cloud-engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: {
    site_id?: string;
    method?: string;
    path?: string;
    ip?: string;
    headers?: Record<string, string>;
  } = {};

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const incomingHeaders = extractNormalizedHeaders(request.headers);
  const evalHeaders =
    body.headers && typeof body.headers === 'object'
      ? extractNormalizedHeaders(body.headers)
      : incomingHeaders;

  const decision = await evaluateCloudRequest({
    method: (body.method || 'GET').toUpperCase(),
    pathWithQuery: body.path || '/',
    site_id: body.site_id || evalHeaders.host || 'demo.agendetect.com',
    ip: body.ip,
    headers: evalHeaders,
    persist: true,
  });

  return NextResponse.json(decision, {
    headers: buildEdgeDecisionHeaders(decision),
  });
}
