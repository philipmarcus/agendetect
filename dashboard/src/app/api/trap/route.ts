import { NextResponse } from 'next/server';
import {
  buildEdgeDecisionHeaders,
  evaluateCloudRequest,
  extractNormalizedHeaders,
} from '@/lib/cloud-engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const decision = await evaluateCloudRequest({
    method: 'GET',
    pathWithQuery: '/_ag/trap',
    headers: extractNormalizedHeaders(request.headers),
    isTrap: true,
    persist: true,
  });

  const status = decision.shadow_mode ? 200 : 403;
  return NextResponse.json(
    {
      ok: false,
      trap_triggered: true,
      classification: decision.classification,
      risk_score: decision.risk_score,
      action: decision.action,
      policy_url: 'https://agendetect.com/docs#self-id',
      message:
        'Disallowed crawler honeypot endpoint accessed. Session and IP flagged in AgenDetect Hot Cache. Legitimate AI agents should self-identify via RFC 9421 Ed25519 headers.',
    },
    {
      status,
      headers: {
        ...buildEdgeDecisionHeaders(decision),
        'X-Robots-Tag': 'noindex, nofollow',
      },
    }
  );
}
