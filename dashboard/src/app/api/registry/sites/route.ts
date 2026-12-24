import { NextResponse } from 'next/server';
import { isCloudEngineEnabled, registerCloudSite } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';
import { getFallbackStore } from '@/lib/fallback-data';
import type { RegisteredSite } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  let body: {
    domain?: string;
    name?: string;
    upstream_url?: string;
    mode?: 'shadow' | 'active';
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const cleanDomain = (body.domain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');

  if (!cleanDomain || !cleanDomain.includes('.')) {
    return NextResponse.json(
      { ok: false, error: 'Please provide a valid domain (e.g. docs.acme.ai).' },
      { status: 400 }
    );
  }

  const site: RegisteredSite = {
    site_id: cleanDomain,
    domain: cleanDomain,
    name: (body.name || cleanDomain).trim(),
    upstream_url: (body.upstream_url || `https://origin.${cleanDomain}`).trim(),
    mode: body.mode === 'active' ? 'active' : 'shadow',
    created_at: Date.now(),
    built_in: false,
  };

  const store = getFallbackStore();
  store.sites = [site, ...store.sites.filter((s) => s.site_id !== site.site_id)];

  const reqHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') || 'https';
  const dynamicBase = reqHost ? `${proto}://${reqHost}` : 'https://agendetect.com';
  const edgePublic =
    process.env.NEXT_PUBLIC_EDGE_URL ||
    (isCloudEngineEnabled() ? dynamicBase : 'https://edge.agendetect.com');
  const snippet = `<script src="${edgePublic}/_ag/agent-guard.js" data-site-id="${site.site_id}" async></script>`;
  const cnameRecord = `${site.domain}  300  IN  CNAME  edge.agendetect.com.`;

  if (isCloudEngineEnabled()) {
    await registerCloudSite(site);
    return NextResponse.json({
      ok: true,
      site,
      snippet,
      cname_record: cnameRecord,
      demo_fallback: false,
    });
  }

  const redis = await getRedis();
  if (!redis) {
    return NextResponse.json({
      ok: true,
      site,
      snippet,
      cname_record: cnameRecord,
      demo_fallback: true,
    });
  }

  try {
    await redis.hset('ag:registry:sites', site.site_id, JSON.stringify(site));
    return NextResponse.json({
      ok: true,
      site,
      snippet,
      cname_record: cnameRecord,
      demo_fallback: false,
    });
  } catch {
    return NextResponse.json({
      ok: true,
      site,
      snippet,
      cname_record: cnameRecord,
      demo_fallback: true,
    });
  }
}
