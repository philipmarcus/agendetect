import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const reqHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') || 'https';
  const originBase = reqHost ? `${proto}://${reqHost}` : 'https://agendetect.com';

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || originBase;
  const edgeUrl = process.env.NEXT_PUBLIC_EDGE_URL || originBase;

  return NextResponse.json({
    protocol: 'agendetect-rfc9421-v1',
    specification: `${siteUrl}/docs#self-id`,
    registry_endpoint: `${siteUrl}/api/registry/agents`,
    inspect_endpoint: `${edgeUrl}/api/v1/inspect`,
    signature: {
      algorithm: 'Ed25519',
      headers_required: ['Agent-Identity', 'Agent-Signature'],
      optional_rfc9421_header: 'Signature-Input',
      canonical_signing_input: '{UPPERCASE_HTTP_METHOD}\\n{REQUEST_PATH_WITH_QUERY}\\n{RAW_AGENT_IDENTITY_HEADER}',
      replay_window_seconds: 300,
    },
    tiers: {
      verified_agent: {
        action: 'ALLOW',
        lite_markdown_header: 'Accept: text/markdown',
        default_max_rps: 15,
      },
      unverified_agent: {
        action: 'THROTTLE',
        tarpit_ms: 350,
      },
      scraper_swarm: {
        action: 'BLOCK',
      },
    },
  });
}
