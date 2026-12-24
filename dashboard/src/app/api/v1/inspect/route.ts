import { NextResponse } from 'next/server';
import {
  buildEdgeDecisionHeaders,
  evaluateCloudRequest,
  extractNormalizedHeaders,
  isCloudEngineEnabled,
} from '@/lib/cloud-engine';
import type { InspectResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  if (isCloudEngineEnabled()) {
    const url = new URL(request.url);
    const decision = await evaluateCloudRequest({
      method: 'GET',
      pathWithQuery: `${url.pathname}${url.search}`,
      headers: extractNormalizedHeaders(request.headers),
      persist: true,
    });
    return NextResponse.json(decision, {
      headers: buildEdgeDecisionHeaders(decision),
    });
  }

  const candidateEdges = Array.from(
    new Set([
      process.env.EDGE_INTERNAL_URL || 'http://edge:8080',
      'http://127.0.0.1:8080',
    ])
  );

  const forwardHeaders: Record<string, string> = {};
  for (const key of [
    'user-agent',
    'accept',
    'accept-language',
    'sec-ch-ua',
    'sec-ch-ua-platform',
    'sec-ch-ua-mobile',
    'sec-fetch-site',
    'sec-fetch-mode',
    'sec-fetch-dest',
    'cookie',
    'agent-identity',
    'agent-signature',
    'x-real-ip',
    'x-forwarded-for',
  ]) {
    const val = request.headers.get(key);
    if (val) forwardHeaders[key] = val;
  }

  for (const base of candidateEdges) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1600);
      const res = await fetch(`${base}/api/v1/inspect`, {
        method: 'GET',
        headers: forwardHeaders,
        signal: controller.signal,
        cache: 'no-store',
      });
      clearTimeout(timer);

      if (res.ok) {
        const data = (await res.json()) as InspectResponse;
        return NextResponse.json({ ...data, demo_fallback: false });
      }
    } catch {
      // try next
    }
  }

  const ua = request.headers.get('user-agent') || '';
  const hasSecFetch = Boolean(request.headers.get('sec-fetch-mode'));
  const isLikelyHuman = hasSecFetch || /Mozilla\/5\.0/i.test(ua);

  const fallback: InspectResponse = {
    request_id: `req_local_${Date.now().toString(36)}`,
    session_id: `ses_visitor_${Date.now().toString(36).slice(-6)}`,
    ip: request.headers.get('x-real-ip') || '127.0.0.1',
    ja4: 'ja4_t13d1516h2_9a4c1e2b',
    device_fp: 'dev_browser_local_preview',
    classification: isLikelyHuman ? 'human' : 'unverified_agent',
    risk_score: isLikelyHuman ? 0.11 : 0.64,
    confidence: 0.93,
    action: isLikelyHuman ? 'ALLOW' : 'THROTTLE',
    intended_action: isLikelyHuman ? 'ALLOW' : 'THROTTLE',
    shadow_mode: false,
    latency_us: 468,
    verified_agent: null,
    reasons: isLikelyHuman
      ? ['coherent_browser_sec_headers', 'interactive_session_context']
      : ['missing_sec_fetch_context'],
    signals: {
      rps_10s: 0.2,
      header_consistency: isLikelyHuman ? 0.96 : 0.35,
      pointer_entropy: 3.42,
      webdriver: false,
      hot_cache_source: 'edge_preview_fallback',
    },
    demo_fallback: true,
  };

  return NextResponse.json(fallback);
}
