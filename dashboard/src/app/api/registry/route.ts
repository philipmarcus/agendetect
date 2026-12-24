import { NextResponse } from 'next/server';
import { getCloudState, isCloudEngineEnabled } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';
import { loadStaticPublicKeys } from '@/lib/ed25519';
import { getFallbackStore } from '@/lib/fallback-data';
import type { AgentKeyPublic, RegisteredSite } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  if (isCloudEngineEnabled()) {
    const state = await getCloudState(false);
    return NextResponse.json({
      sites: state.registry.sites,
      agents: state.registry.agents,
      demo_fallback: false,
    });
  }

  const staticAgents = loadStaticPublicKeys();
  const store = getFallbackStore();
  const redis = await getRedis();

  if (!redis) {
    const mergedAgents = new Map<string, AgentKeyPublic>();
    for (const a of staticAgents) mergedAgents.set(a.agent_id, a);
    for (const a of store.mintedAgents) mergedAgents.set(a.agent_id, a);

    return NextResponse.json({
      sites: store.sites,
      agents: Array.from(mergedAgents.values()),
      demo_fallback: true,
    });
  }

  try {
    const pipeline = redis.pipeline();
    pipeline.hgetall('ag:registry:sites');
    pipeline.hgetall('ag:registry:agents');
    const results = await pipeline.exec();

    const sitesHash = (results?.[0]?.[1] as Record<string, string>) || {};
    const agentsHash = (results?.[1]?.[1] as Record<string, string>) || {};

    const sitesMap = new Map<string, RegisteredSite>();
    // Always include the protected demo site
    sitesMap.set('demo.agendetect.com', store.sites[0]);

    for (const [siteId, rawJson] of Object.entries(sitesHash)) {
      try {
        const parsed = JSON.parse(rawJson) as RegisteredSite;
        sitesMap.set(parsed.site_id || siteId, {
          ...parsed,
          site_id: parsed.site_id || siteId,
        });
      } catch {
        // ignore malformed
      }
    }

    const agentsMap = new Map<string, AgentKeyPublic>();
    for (const a of staticAgents) {
      agentsMap.set(a.agent_id, { ...a, built_in: true });
    }
    for (const [agentId, rawJson] of Object.entries(agentsHash)) {
      try {
        const parsed = JSON.parse(rawJson) as AgentKeyPublic;
        const id = parsed.agent_id || agentId;
        agentsMap.set(id, {
          ...parsed,
          agent_id: id,
          built_in: agentsMap.get(id)?.built_in || false,
        });
      } catch {
        // ignore malformed
      }
    }

    return NextResponse.json({
      sites: Array.from(sitesMap.values()),
      agents: Array.from(agentsMap.values()),
      demo_fallback: false,
    });
  } catch {
    return NextResponse.json({
      sites: store.sites,
      agents: [...staticAgents, ...store.mintedAgents],
      demo_fallback: true,
    });
  }
}
