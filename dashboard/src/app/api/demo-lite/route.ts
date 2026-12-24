import { NextResponse } from 'next/server';
import {
  buildEdgeDecisionHeaders,
  evaluateCloudRequest,
  extractNormalizedHeaders,
} from '@/lib/cloud-engine';
import { DEMO_CATALOG_PRODUCTS, DEMO_RESEARCH_ARTICLES } from '@/lib/demo-store-data';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const category = url.searchParams.get('category') || '';

  const decision = await evaluateCloudRequest({
    method: 'GET',
    pathWithQuery: `/demo-store?format=lite${category ? `&category=${encodeURIComponent(category)}` : ''}`,
    originalPath: url.pathname + url.search,
    site_id: 'demo.agendetect.com',
    headers: {
      ...extractNormalizedHeaders(request.headers),
      accept: 'text/markdown',
    },
    persist: true,
  });

  if (!decision.shadow_mode && decision.action === 'BLOCK') {
    return new NextResponse(
      `# 403 Blocked by AgenDetect Edge\n\n- **Session**: \`${decision.session_id}\`\n- **Classification**: \`${decision.classification}\` (risk \`${decision.risk_score.toFixed(2)}\`)\n- **Self-Identification Policy**: https://agendetect.com/docs#self-id\n`,
      {
        status: 403,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          ...buildEdgeDecisionHeaders(decision),
        },
      }
    );
  }

  const products = category
    ? DEMO_CATALOG_PRODUCTS.filter((p) =>
        p.category.toLowerCase().includes(category.toLowerCase())
      )
    : DEMO_CATALOG_PRODUCTS;

  const lines: string[] = [
    '# Meridian Compute & Research — Canonical SERVE_LITE Markdown Feed',
    '',
    '> Token-efficient machine representation negotiated via AgenDetect `SERVE_LITE` (`X-AgenDetect-Mode: lite`).',
    '> Saves ~86% egress bandwidth vs. full hydrated HTML storefront.',
    '',
    '## AgenDetect Edge Decision Metadata',
    `- **Session**: \`${decision.session_id}\``,
    `- **Classification**: \`${decision.classification}\``,
    `- **Risk Score**: \`${decision.risk_score.toFixed(2)}\``,
    `- **Action**: \`SERVE_LITE\``,
    `- **Edge Latency**: \`${decision.latency_us} us\``,
    `- **Agent Policy Discovery**: \`/.well-known/agent-policy.json\``,
    '',
    '## Enterprise AI Hardware & Optical Interconnect Catalog',
    '',
    '| SKU | System | Category | Unit Price (USD) | Spot / Hr | Reserved / Mo | Stock | Lead Time |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...products.map(
      (p) =>
        `| \`${p.sku}\` | **${p.name}** | ${p.category} | $${p.unit_price_usd.toLocaleString()} | $${p.hourly_spot_usd.toFixed(2)}/hr | $${p.monthly_reserved_usd.toLocaleString()}/mo | ${p.stock_units} | ${p.lead_time_days}d |`
    ),
    '',
    '## Hardware Architecture Specifications',
    '',
    ...products.flatMap((p) => [
      `### ${p.sku} — ${p.name}`,
      `- **Summary**: ${p.tagline}`,
      `- **Accelerators**: ${p.specs.accelerators}`,
      `- **Memory Bandwidth**: ${p.specs.memory_bandwidth}`,
      `- **Interconnect Fabric**: ${p.specs.nvlink_fabric}`,
      `- **Host Compute**: ${p.specs.host_cpu}`,
      `- **Storage**: ${p.specs.local_nvme}`,
      `- **Regions**: ${p.datacenter_regions.join(', ')}`,
      '',
    ]),
    '## Meridian Systems Research Publications',
    '',
    ...DEMO_RESEARCH_ARTICLES.flatMap((a) => [
      `### ${a.title}`,
      `*${a.author} • ${a.published_at} • ${a.category} (${a.read_minutes} min read)*`,
      '',
      a.summary,
      '',
      ...a.key_findings.map((f) => `- ${f}`),
      '',
    ]),
  ];

  return new NextResponse(lines.join('\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      ...buildEdgeDecisionHeaders({
        ...decision,
        action: 'SERVE_LITE',
      }),
      'X-AgenDetect-Mode': 'lite',
    },
  });
}
