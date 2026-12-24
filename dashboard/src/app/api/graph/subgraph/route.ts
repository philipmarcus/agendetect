import { NextResponse } from 'next/server';
import { getCloudSubgraph, isCloudEngineEnabled } from '@/lib/cloud-engine';
import { runCypher } from '@/lib/memgraph';
import { buildFallbackSubgraph } from '@/lib/fallback-data';
import type { GraphEdge, GraphNode, GraphNodeType, SubgraphResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface NeoNodeLike {
  identity: number | string | { toString(): string };
  labels: string[];
  properties: Record<string, unknown>;
}

interface NeoRelLike {
  identity: number | string | { toString(): string };
  start: number | string | { toString(): string };
  end: number | string | { toString(): string };
  type: string;
  properties: Record<string, unknown>;
}

const VALID_LABELS = new Set<GraphNodeType>([
  'Session',
  'IP',
  'ASN',
  'JA4Fingerprint',
  'DeviceFingerprint',
  'AgentIdentity',
  'Endpoint',
  'Verdict',
]);

function isNeoNode(obj: unknown): obj is NeoNodeLike {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      'labels' in obj &&
      Array.isArray((obj as NeoNodeLike).labels) &&
      'properties' in obj
  );
}

function isNeoRel(obj: unknown): obj is NeoRelLike {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      'type' in obj &&
      'start' in obj &&
      'end' in obj
  );
}

function deriveNodeMeta(node: NeoNodeLike): GraphNode {
  const labelName =
    (node.labels.find((l) => VALID_LABELS.has(l as GraphNodeType)) as GraphNodeType | undefined) ||
    'Session';
  const p = node.properties || {};

  let rawId = String(node.identity);
  let displayLabel = rawId;
  let defaultRisk = 0.2;

  switch (labelName) {
    case 'Session': {
      rawId = String(p.id || node.identity);
      displayLabel = rawId.length > 14 ? `${rawId.slice(0, 12)}…` : rawId;
      const cls = String(p.classification || '');
      defaultRisk =
        cls === 'scraper_swarm'
          ? 0.92
          : cls === 'unverified_agent'
            ? 0.65
            : cls === 'verified_agent'
              ? 0.1
              : 0.15;
      break;
    }
    case 'IP': {
      rawId = String(p.addr || p.ip || node.identity);
      displayLabel = rawId;
      defaultRisk = 0.35;
      break;
    }
    case 'ASN': {
      rawId = String(p.number ?? node.identity);
      const org = p.org ? String(p.org).slice(0, 16) : '';
      displayLabel = org ? `AS${rawId} ${org}` : `AS${rawId}`;
      defaultRisk = p.is_hosting ? 0.65 : 0.2;
      break;
    }
    case 'JA4Fingerprint': {
      rawId = String(p.hash || node.identity);
      displayLabel = rawId.length > 18 ? `${rawId.slice(0, 11)}…${rawId.slice(-4)}` : rawId;
      const ipCount = Number(p.ip_count || 1);
      defaultRisk = ipCount >= 4 ? 0.9 : 0.4;
      break;
    }
    case 'DeviceFingerprint': {
      rawId = String(p.hash || node.identity);
      displayLabel = rawId.length > 18 ? `${rawId.slice(0, 11)}…${rawId.slice(-4)}` : rawId;
      defaultRisk = p.software_gl ? 0.88 : 0.2;
      break;
    }
    case 'AgentIdentity': {
      rawId = String(p.id || node.identity);
      displayLabel = String(p.agent_name || p.operator || rawId).slice(0, 20);
      defaultRisk = p.verified === false ? 0.6 : 0.06;
      break;
    }
    case 'Endpoint': {
      rawId = String(p.path || node.identity);
      displayLabel = rawId.length > 22 ? `${rawId.slice(0, 20)}…` : rawId;
      defaultRisk = p.is_trap ? 0.98 : 0.22;
      break;
    }
    case 'Verdict': {
      rawId = String(p.label || node.identity);
      displayLabel = `Verdict: ${rawId}`;
      defaultRisk =
        rawId === 'scraper_swarm'
          ? 0.95
          : rawId === 'unverified_agent'
            ? 0.72
            : 0.08;
      break;
    }
  }

  const parsedRisk = Number(p.risk_score);
  const risk = Number.isFinite(parsedRisk)
    ? Math.max(0, Math.min(1, parsedRisk))
    : defaultRisk;

  return {
    id: `${labelName}:${rawId}`,
    raw_id: rawId,
    label: displayLabel,
    type: labelName,
    properties: p,
    risk,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const focusParam = searchParams.get('focus');
  const typeParam = (searchParams.get('type') || (focusParam ? 'session' : 'overview')).toLowerCase();

  const rawFocus = focusParam
    ? focusParam.includes(':') && !focusParam.startsWith('/')
      ? focusParam.split(':').slice(1).join(':')
      : focusParam
    : null;

  if (isCloudEngineEnabled()) {
    return NextResponse.json(await getCloudSubgraph(rawFocus, typeParam));
  }

  const internalToCanonical = new Map<string, string>();
  const nodesMap = new Map<string, GraphNode>();
  const rawRels: NeoRelLike[] = [];

  const registerNode = (n: unknown) => {
    if (!isNeoNode(n)) return;
    if (nodesMap.size >= 68) return;
    const meta = deriveNodeMeta(n);
    internalToCanonical.set(String(n.identity), meta.id);
    if (!nodesMap.has(meta.id)) {
      nodesMap.set(meta.id, meta);
    }
  };

  const registerRel = (r: unknown) => {
    if (!isNeoRel(r)) return;
    rawRels.push(r);
  };

  if (!rawFocus || typeParam === 'overview') {
    const rows = await runCypher<Record<string, unknown>>(
      `
      MATCH (s:Session)
      OPTIONAL MATCH (s)-[:USED_TLS]->(j:JA4Fingerprint)
      OPTIONAL MATCH (s)-[adj:ADJUDICATED_AS]->(v:Verdict)
      WITH s,
           (CASE WHEN adj IS NOT NULL THEN 3.0 ELSE 0.0 END) +
           (CASE WHEN coalesce(j.ip_count, 0) >= 3 THEN 2.5 ELSE 0.0 END) +
           coalesce(s.risk_score, 0.2) AS interest
      ORDER BY interest DESC, coalesce(s.last_seen, 0) DESC
      LIMIT 18
      MATCH (s)-[r]->(target)
      OPTIONAL MATCH (target)-[r2:IN_ASN]->(asn:ASN)
      RETURN s, r, target, r2, asn
      LIMIT 105
      `
    );

    if (!rows) {
      return NextResponse.json(buildFallbackSubgraph(null, 'overview'));
    }

    if (rows.length === 0) {
      // Memgraph is connected and empty right after boot — check if there are any isolated nodes
      const anyNodes = await runCypher<{ n: unknown }>(`MATCH (n) RETURN n LIMIT 40`);
      if (!anyNodes) {
        return NextResponse.json(buildFallbackSubgraph(null, 'overview'));
      }
      for (const row of anyNodes) {
        registerNode(row.n);
      }
    } else {
      for (const row of rows) {
        registerNode(row.s);
        registerNode(row.target);
        registerNode(row.asn);
        registerRel(row.r);
        registerRel(row.r2);
      }
    }
  } else {
    const rows = await runCypher<{ ns: unknown[]; rels: unknown[] }>(
      `
      MATCH p = (anchor)-[*1..2]-(neighbor)
      WHERE (anchor:Session AND anchor.id = $rawFocus)
         OR (anchor:JA4Fingerprint AND anchor.hash = $rawFocus)
         OR (anchor:DeviceFingerprint AND anchor.hash = $rawFocus)
         OR (anchor:IP AND anchor.addr = $rawFocus)
         OR (anchor:ASN AND toString(anchor.number) = $rawFocus)
         OR (anchor:AgentIdentity AND anchor.id = $rawFocus)
         OR (anchor:Endpoint AND anchor.path = $rawFocus)
         OR (anchor:Verdict AND anchor.label = $rawFocus)
      RETURN nodes(p) AS ns, relationships(p) AS rels
      LIMIT 95
      `,
      { rawFocus }
    );

    if (!rows) {
      return NextResponse.json(buildFallbackSubgraph(rawFocus, typeParam));
    }

    if (rows.length === 0) {
      const single = await runCypher<{ anchor: unknown }>(
        `
        MATCH (anchor)
        WHERE (anchor:Session AND anchor.id = $rawFocus)
           OR (anchor:JA4Fingerprint AND anchor.hash = $rawFocus)
           OR (anchor:DeviceFingerprint AND anchor.hash = $rawFocus)
           OR (anchor:IP AND anchor.addr = $rawFocus)
           OR (anchor:ASN AND toString(anchor.number) = $rawFocus)
           OR (anchor:AgentIdentity AND anchor.id = $rawFocus)
           OR (anchor:Endpoint AND anchor.path = $rawFocus)
           OR (anchor:Verdict AND anchor.label = $rawFocus)
        RETURN anchor
        LIMIT 1
        `,
        { rawFocus }
      );
      if (single) {
        for (const r of single) registerNode(r.anchor);
      }
    } else {
      for (const row of rows) {
        if (Array.isArray(row.ns)) {
          for (const n of row.ns) registerNode(n);
        }
        if (Array.isArray(row.rels)) {
          for (const r of row.rels) registerRel(r);
        }
      }
    }
  }

  const edgesMap = new Map<string, GraphEdge>();
  for (const r of rawRels) {
    if (edgesMap.size >= 105) break;
    const source = internalToCanonical.get(String(r.start));
    const target = internalToCanonical.get(String(r.end));
    if (!source || !target) continue;
    const key = `${source}->${r.type}->${target}`;
    if (!edgesMap.has(key)) {
      edgesMap.set(key, {
        id: `edge_${String(r.identity)}_${edgesMap.size}`,
        source,
        target,
        type: r.type,
        properties: r.properties || {},
      });
    }
  }

  const response: SubgraphResponse = {
    nodes: Array.from(nodesMap.values()),
    edges: Array.from(edgesMap.values()),
    focus: rawFocus,
    focus_type: typeParam,
    demo_fallback: false,
  };

  return NextResponse.json(response);
}
