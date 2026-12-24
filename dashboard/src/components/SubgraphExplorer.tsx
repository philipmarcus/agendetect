'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Crosshair,
  GitBranch,
  Layers,
  Maximize2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  GovernanceAction,
  GraphEdge,
  GraphNode,
  GraphNodeType,
  SubgraphResponse,
  TrafficClassification,
} from '@/lib/types';

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

export interface ExternalGraphFocus {
  id: string;
  type: string;
  nonce: number;
}

interface SubgraphExplorerProps {
  externalFocus?: ExternalGraphFocus | null;
  adminToken?: string;
  onFeedbackSuccess?: (msg: string) => void;
}

function getNodeColor(node: GraphNode): string {
  if (node.type === 'Session') {
    const cls = String(node.properties?.classification || '');
    if (cls === 'human') return '#38BDF8';
    if (cls === 'verified_agent') return '#10B981';
    if (cls === 'scraper_swarm') return '#F43F5E';
    if (cls === 'unverified_agent') return '#F59E0B';
    return node.risk >= 0.8 ? '#F43F5E' : node.risk >= 0.4 ? '#F59E0B' : '#38BDF8';
  }

  switch (node.type) {
    case 'JA4Fingerprint':
      return node.risk >= 0.75 ? '#F43F5E' : '#FB7185';
    case 'DeviceFingerprint':
      return '#FB923C';
    case 'IP':
      return node.risk >= 0.8 ? '#FB7185' : '#60A5FA';
    case 'ASN':
      return '#818CF8';
    case 'AgentIdentity':
      return '#10B981';
    case 'Endpoint':
      return node.properties?.is_trap ? '#F43F5E' : '#94A3B8';
    case 'Verdict':
      return '#A78BFA';
    default:
      return '#38BDF8';
  }
}

function getNodeGlyph(type: GraphNodeType): string {
  switch (type) {
    case 'Session':
      return 'SES';
    case 'JA4Fingerprint':
      return 'JA4';
    case 'DeviceFingerprint':
      return 'DEV';
    case 'IP':
      return 'IP';
    case 'ASN':
      return 'ASN';
    case 'AgentIdentity':
      return 'AGT';
    case 'Endpoint':
      return 'URL';
    case 'Verdict':
      return 'VRD';
  }
}

function getNodeRadius(node: GraphNode): number {
  switch (node.type) {
    case 'JA4Fingerprint':
    case 'AgentIdentity':
    case 'Verdict':
      return 20;
    case 'DeviceFingerprint':
    case 'Session':
      return 17;
    case 'Endpoint':
    case 'ASN':
      return 16;
    case 'IP':
    default:
      return 14;
  }
}

function mapNodeTypeToQueryParam(type: GraphNodeType): string {
  switch (type) {
    case 'Session':
      return 'session';
    case 'JA4Fingerprint':
      return 'ja4';
    case 'DeviceFingerprint':
      return 'device';
    case 'IP':
      return 'ip';
    case 'ASN':
      return 'asn';
    case 'AgentIdentity':
      return 'agent';
    case 'Endpoint':
      return 'endpoint';
    case 'Verdict':
      return 'verdict';
  }
}

export function SubgraphExplorer({
  externalFocus,
  adminToken,
  onFeedbackSuccess,
}: SubgraphExplorerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [graphData, setGraphData] = useState<SubgraphResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllEdgeLabels, setShowAllEdgeLabels] = useState(true);
  const [feedbackBusy, setFeedbackBusy] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);

  // Simulation mutable refs for smooth 60fps canvas rendering without React re-render overhead
  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<GraphEdge[]>([]);
  const alphaRef = useRef<number>(1.0);
  const transformRef = useRef<{ x: number; y: number; k: number }>({ x: 0, y: 0, k: 1 });
  const dragStateRef = useRef<{
    mode: 'none' | 'pan' | 'node';
    nodeId: string | null;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  }>({
    mode: 'none',
    nodeId: null,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false,
  });

  const loadSubgraph = useCallback(async (focus: string | null, type = 'overview') => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (focus && type !== 'overview') {
        params.set('focus', focus);
        params.set('type', type);
      } else {
        params.set('type', 'overview');
      }

      const res = await fetch(`/api/graph/subgraph?${params.toString()}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as SubgraphResponse;
      setGraphData(data);

      // Initialize node positions around concentric golden-angle spiral
      const width = containerRef.current?.clientWidth || 760;
      const height = containerRef.current?.clientHeight || 520;
      const cx = width / 2;
      const cy = height / 2;

      const prevPos = new Map<string, { x: number; y: number }>();
      for (const old of simNodesRef.current) {
        prevPos.set(old.id, { x: old.x, y: old.y });
      }

      const simNodes: SimNode[] = data.nodes.map((n, idx) => {
        const isFocused =
          data.focus && (n.raw_id === data.focus || n.id === data.focus);
        if (isFocused) {
          return {
            ...n,
            x: cx,
            y: cy,
            vx: 0,
            vy: 0,
            radius: getNodeRadius(n) + 3,
          };
        }
        const existing = prevPos.get(n.id);
        const angle = idx * 2.3999632; // Golden angle radians
        const dist = 55 + Math.sqrt(idx + 1) * 38;
        return {
          ...n,
          x: existing ? existing.x : cx + Math.cos(angle) * dist,
          y: existing ? existing.y : cy + Math.sin(angle) * dist,
          vx: 0,
          vy: 0,
          radius: getNodeRadius(n),
        };
      });

      simNodesRef.current = simNodes;
      simEdgesRef.current = data.edges;
      alphaRef.current = 1.0;
      transformRef.current = { x: 0, y: 0, k: 1 };

      // Auto-select focused node or highest-risk / adjudicated hub
      if (data.focus) {
        const match = data.nodes.find(
          (n) => n.raw_id === data.focus || n.id === data.focus
        );
        if (match) setSelectedId(match.id);
      } else if (data.nodes.length > 0) {
        const best =
          data.nodes.find((n) => n.type === 'JA4Fingerprint' && n.risk >= 0.8) ||
          data.nodes.find((n) => n.type === 'Session' && n.risk >= 0.6) ||
          data.nodes[0];
        setSelectedId(best.id);
      }
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSubgraph(null, 'overview');
  }, [loadSubgraph]);

  useEffect(() => {
    if (externalFocus && externalFocus.id) {
      loadSubgraph(externalFocus.id, externalFocus.type || 'session');
    }
  }, [externalFocus, loadSubgraph]);

  // Physics & HiDPI Canvas render loop
  useEffect(() => {
    let rafId = 0;

    const stepAndDraw = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) {
        rafId = requestAnimationFrame(stepAndDraw);
        return;
      }

      const width = container.clientWidth || 760;
      const height = container.clientHeight || 520;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      const nodes = simNodesRef.current;
      const edges = simEdgesRef.current;
      const alpha = alphaRef.current;

      // Run force physics step while alpha > 0.015
      if (alpha > 0.015 && nodes.length > 0) {
        const cx = width / 2;
        const cy = height / 2;
        const nodeIndex = new Map<string, SimNode>();
        for (const n of nodes) nodeIndex.set(n.id, n);

        // Pairwise repulsion
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let distSq = dx * dx + dy * dy;
            if (distSq < 1) {
              dx = (Math.random() - 0.5) * 2;
              dy = (Math.random() - 0.5) * 2;
              distSq = 4;
            }
            const dist = Math.sqrt(distSq);
            const minDist = a.radius + b.radius + 36;
            const repulse = (2400 * alpha) / distSq;
            const collide = dist < minDist ? ((minDist - dist) * 0.14 * alpha) : 0;
            const force = repulse + collide;
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;

            if (dragStateRef.current.nodeId !== a.id) {
              a.vx -= fx;
              a.vy -= fy;
            }
            if (dragStateRef.current.nodeId !== b.id) {
              b.vx += fx;
              b.vy += fy;
            }
          }
        }

        // Edge spring attraction
        for (const e of edges) {
          const s = nodeIndex.get(e.source);
          const t = nodeIndex.get(e.target);
          if (!s || !t) continue;
          const dx = t.x - s.x;
          const dy = t.y - s.y;
          const dist = Math.max(1, Math.hypot(dx, dy));
          const targetLen = 112;
          const spring = (dist - targetLen) * 0.038 * alpha;
          const fx = (dx / dist) * spring;
          const fy = (dy / dist) * spring;

          if (dragStateRef.current.nodeId !== s.id) {
            s.vx += fx;
            s.vy += fy;
          }
          if (dragStateRef.current.nodeId !== t.id) {
            t.vx -= fx;
            t.vy -= fy;
          }
        }

        // Center gravity & velocity integration
        for (const n of nodes) {
          if (dragStateRef.current.nodeId === n.id) continue;
          n.vx += (cx - n.x) * 0.0065 * alpha;
          n.vy += (cy - n.y) * 0.0065 * alpha;
          n.vx *= 0.78;
          n.vy *= 0.78;
          n.x += n.vx;
          n.y += n.vy;
        }

        alphaRef.current *= 0.972;
      }

      // Draw frame
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(stepAndDraw);
        return;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // Subtle coordinate grid dots
      const { x: tx, y: ty, k } = transformRef.current;
      ctx.translate(tx, ty);
      ctx.scale(k, k);

      const nodeMap = new Map<string, SimNode>();
      for (const n of nodes) nodeMap.set(n.id, n);

      const q = searchQuery.trim().toLowerCase();
      const activeId = hoveredId || selectedId;
      const connectedNodes = new Set<string>();
      if (activeId) {
        connectedNodes.add(activeId);
        for (const e of edges) {
          if (e.source === activeId) connectedNodes.add(e.target);
          if (e.target === activeId) connectedNodes.add(e.source);
        }
      }

      // Draw directed edges
      for (const e of edges) {
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (!s || !t) continue;

        const isHighlighted =
          activeId && (e.source === activeId || e.target === activeId);
        const dimmed = activeId && !isHighlighted;

        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 2) continue;

        const ux = dx / dist;
        const uy = dy / dist;
        const startX = s.x + ux * (s.radius + 2);
        const startY = s.y + uy * (s.radius + 2);
        const endX = t.x - ux * (t.radius + 5);
        const endY = t.y - uy * (t.radius + 5);

        let stroke = 'rgba(148, 163, 184, 0.26)';
        if (e.type === 'ADJUDICATED_AS') stroke = 'rgba(167, 139, 250, 0.65)';
        else if (e.type === 'CLAIMED_ID') stroke = 'rgba(16, 185, 129, 0.55)';
        else if (e.type === 'USED_TLS' || e.type === 'USED_DEVICE')
          stroke = 'rgba(251, 113, 133, 0.42)';

        if (isHighlighted) {
          stroke =
            e.type === 'ADJUDICATED_AS'
              ? '#A78BFA'
              : e.type === 'CLAIMED_ID'
                ? '#10B981'
                : '#38BDF8';
        } else if (dimmed) {
          stroke = 'rgba(148, 163, 184, 0.09)';
        }

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(endX, endY);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = isHighlighted ? 1.8 : 1.1;
        ctx.stroke();

        // Arrowhead
        const arrowLen = isHighlighted ? 7 : 5.5;
        const angle = Math.atan2(dy, dx);
        ctx.beginPath();
        ctx.moveTo(endX, endY);
        ctx.lineTo(
          endX - arrowLen * Math.cos(angle - Math.PI / 6),
          endY - arrowLen * Math.sin(angle - Math.PI / 6)
        );
        ctx.lineTo(
          endX - arrowLen * Math.cos(angle + Math.PI / 6),
          endY - arrowLen * Math.sin(angle + Math.PI / 6)
        );
        ctx.closePath();
        ctx.fillStyle = stroke;
        ctx.fill();

        // Edge label
        if ((showAllEdgeLabels && k >= 0.72 && !dimmed) || isHighlighted) {
          const mx = (startX + endX) / 2;
          const my = (startY + endY) / 2;
          ctx.font = '500 8.5px "JetBrains Mono", monospace';
          const textW = ctx.measureText(e.type).width;
          ctx.fillStyle = 'rgba(7, 10, 16, 0.84)';
          ctx.fillRect(mx - textW / 2 - 3, my - 6, textW + 6, 11);
          ctx.fillStyle = isHighlighted ? '#E2E8F0' : 'rgba(148, 163, 184, 0.82)';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(e.type, mx, my);
        }
      }

      // Draw nodes
      for (const n of nodes) {
        const color = getNodeColor(n);
        const isSelected = n.id === selectedId;
        const isHovered = n.id === hoveredId;
        const matchesQuery =
          q.length > 0 &&
          (n.raw_id.toLowerCase().includes(q) ||
            n.label.toLowerCase().includes(q) ||
            n.type.toLowerCase().includes(q));
        const dimmed =
          (activeId && !connectedNodes.has(n.id)) ||
          (q.length > 0 && !matchesQuery);

        ctx.save();
        if (dimmed) ctx.globalAlpha = 0.25;

        // Outer halo for selected, hovered, search match, or high-risk JA4 cluster hub
        if (isSelected || isHovered || matchesQuery || (n.type === 'JA4Fingerprint' && n.risk >= 0.85)) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + (isSelected ? 7 : 5), 0, Math.PI * 2);
          ctx.strokeStyle = matchesQuery ? '#38BDF8' : color;
          ctx.globalAlpha = dimmed ? 0.15 : isSelected ? 0.55 : 0.28;
          ctx.lineWidth = isSelected ? 2.5 : 1.5;
          ctx.stroke();
          ctx.globalAlpha = dimmed ? 0.25 : 1;
        }

        // Core dark obsidian disc
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = '#0D121C';
        ctx.fill();
        ctx.lineWidth = isSelected ? 2.6 : 1.8;
        ctx.strokeStyle = color;
        ctx.stroke();

        // Subtle inner tint
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius - 2, 0, Math.PI * 2);
        ctx.fillStyle = `${color}1F`;
        ctx.fill();

        // Center 3-letter type glyph
        ctx.font = '700 8.5px "JetBrains Mono", monospace';
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(getNodeGlyph(n.type), n.x, n.y + 0.5);

        // Label tag below node
        ctx.font = '500 10px "JetBrains Mono", monospace';
        const lw = ctx.measureText(n.label).width;
        ctx.fillStyle = 'rgba(7, 10, 16, 0.82)';
        ctx.fillRect(n.x - lw / 2 - 3, n.y + n.radius + 4, lw + 6, 13);
        ctx.fillStyle = isSelected ? '#FFFFFF' : '#CBD5E1';
        ctx.fillText(n.label, n.x, n.y + n.radius + 10.5);

        ctx.restore();
      }

      ctx.restore();
      rafId = requestAnimationFrame(stepAndDraw);
    };

    rafId = requestAnimationFrame(stepAndDraw);
    return () => cancelAnimationFrame(rafId);
  }, [hoveredId, selectedId, searchQuery, showAllEdgeLabels]);

  // Coordinate helper: screen -> simulation space
  const screenToWorld = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { wx: 0, wy: 0 };
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const { x, y, k } = transformRef.current;
    return {
      wx: (sx - x) / k,
      wy: (sy - y) / k,
    };
  };

  const findNodeAt = (wx: number, wy: number): SimNode | null => {
    const nodes = simNodesRef.current;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (Math.hypot(wx - n.x, wy - n.y) <= n.radius + 5) {
        return n;
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { wx, wy } = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAt(wx, wy);
    e.currentTarget.setPointerCapture(e.pointerId);

    if (hit) {
      dragStateRef.current = {
        mode: 'node',
        nodeId: hit.id,
        startX: e.clientX,
        startY: e.clientY,
        origX: hit.x,
        origY: hit.y,
        moved: false,
      };
      setSelectedId(hit.id);
      alphaRef.current = Math.max(alphaRef.current, 0.35);
    } else {
      dragStateRef.current = {
        mode: 'pan',
        nodeId: null,
        startX: e.clientX,
        startY: e.clientY,
        origX: transformRef.current.x,
        origY: transformRef.current.y,
        moved: false,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (drag.mode === 'node' && drag.nodeId) {
      const dx = (e.clientX - drag.startX) / transformRef.current.k;
      const dy = (e.clientY - drag.startY) / transformRef.current.k;
      if (Math.hypot(dx, dy) > 2) drag.moved = true;
      const target = simNodesRef.current.find((n) => n.id === drag.nodeId);
      if (target) {
        target.x = drag.origX + dx;
        target.y = drag.origY + dy;
        target.vx = 0;
        target.vy = 0;
        alphaRef.current = Math.max(alphaRef.current, 0.25);
      }
      return;
    }

    if (drag.mode === 'pan') {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 2) drag.moved = true;
      transformRef.current = {
        ...transformRef.current,
        x: drag.origX + dx,
        y: drag.origY + dy,
      };
      return;
    }

    const { wx, wy } = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAt(wx, wy);
    setHoveredId(hit ? hit.id : null);
  };

  const handlePointerUp = () => {
    dragStateRef.current = {
      mode: 'none',
      nodeId: null,
      startX: 0,
      startY: 0,
      origX: 0,
      origY: 0,
      moved: false,
    };
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { wx, wy } = screenToWorld(e.clientX, e.clientY);
    const hit = findNodeAt(wx, wy);
    if (hit) {
      loadSubgraph(hit.raw_id, mapNodeTypeToQueryParam(hit.type));
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const prev = transformRef.current;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextK = Math.min(3.0, Math.max(0.35, prev.k * factor));
    const ratio = nextK / prev.k;

    transformRef.current = {
      k: nextK,
      x: mx - (mx - prev.x) * ratio,
      y: my - (my - prev.y) * ratio,
    };
  };

  const adjustZoom = (factor: number) => {
    const container = containerRef.current;
    const cx = (container?.clientWidth || 700) / 2;
    const cy = (container?.clientHeight || 500) / 2;
    const prev = transformRef.current;
    const nextK = Math.min(3.0, Math.max(0.35, prev.k * factor));
    const ratio = nextK / prev.k;
    transformRef.current = {
      k: nextK,
      x: cx - (cx - prev.x) * ratio,
      y: cy - (cy - prev.y) * ratio,
    };
  };

  const selectedNode = useMemo(() => {
    if (!graphData || !selectedId) return null;
    return graphData.nodes.find((n) => n.id === selectedId) || null;
  }, [graphData, selectedId]);

  const selectedNeighbors = useMemo(() => {
    if (!graphData || !selectedNode) return [];
    const items: Array<{ direction: 'out' | 'in'; edgeType: string; node: GraphNode }> = [];
    const map = new Map(graphData.nodes.map((n) => [n.id, n]));
    for (const e of graphData.edges) {
      if (e.source === selectedNode.id) {
        const target = map.get(e.target);
        if (target) items.push({ direction: 'out', edgeType: e.type, node: target });
      } else if (e.target === selectedNode.id) {
        const source = map.get(e.source);
        if (source) items.push({ direction: 'in', edgeType: e.type, node: source });
      }
    }
    return items;
  }, [graphData, selectedNode]);

  const handleFeedback = async (
    verdictLabel: TrafficClassification,
    actionOverride: GovernanceAction
  ) => {
    if (!selectedNode) return;
    setFeedbackBusy(verdictLabel);
    setFeedbackBanner(null);

    // Resolve session_id, ja4, ip from selected node + 1-hop neighbors
    let session_id = selectedNode.type === 'Session' ? selectedNode.raw_id : '';
    let ja4 = selectedNode.type === 'JA4Fingerprint' ? selectedNode.raw_id : '';
    let ip = selectedNode.type === 'IP' ? selectedNode.raw_id : '';

    for (const nb of selectedNeighbors) {
      if (!session_id && nb.node.type === 'Session') session_id = nb.node.raw_id;
      if (!ja4 && nb.node.type === 'JA4Fingerprint') ja4 = nb.node.raw_id;
      if (!ip && nb.node.type === 'IP') ip = nb.node.raw_id;
    }

    if (!session_id) {
      session_id = `ses_${selectedNode.type.toLowerCase()}_${selectedNode.raw_id.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 12)}`;
    }

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (adminToken) headers['X-Admin-Token'] = adminToken;

      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          session_id,
          ja4: ja4 || undefined,
          ip: ip || undefined,
          verdict_label: verdictLabel,
          action_override: actionOverride,
          apply_to_ja4: selectedNode.type === 'JA4Fingerprint' || verdictLabel === 'scraper_swarm',
        }),
      });

      if (res.ok) {
        const msg = `Wrote (:Session)-[:ADJUDICATED_AS {source:'human_feedback'}]->(:Verdict {label:'${verdictLabel}'}) & updated Redis Hot Cache (${actionOverride})`;
        setFeedbackBanner(msg);
        onFeedbackSuccess?.(msg);
        await loadSubgraph(
          graphData?.focus || null,
          graphData?.focus_type || 'overview'
        );
      }
    } catch {
      // ignore
    } finally {
      setFeedbackBusy(null);
    }
  };

  return (
    <div className="panel-card overflow-hidden rounded-2xl">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-violet-400/30 bg-violet-500/10">
            <GitBranch className="h-4 w-4 text-violet-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-white">
                Tier 2 Memgraph Knowledge Graph Explorer
              </h2>
              <span className="rounded border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-slate-300">
                {graphData?.nodes.length || 0} nodes • {graphData?.edges.length || 0} edges
              </span>
              {graphData?.focus && (
                <span className="rounded border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                  2-hop: {graphData.focus}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Click any node to inspect &amp; label ground truth • Double-click node to expand 2-hop neighborhood
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter JA4, IP, Session..."
              className="w-44 rounded-lg border border-white/10 bg-[#070A10] py-1.5 pl-8 pr-2.5 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:border-sky-400/50 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowAllEdgeLabels((v) => !v)}
            className={`rounded-lg border px-2.5 py-1.5 font-mono text-[11px] transition-colors ${
              showAllEdgeLabels
                ? 'border-violet-400/40 bg-violet-500/15 text-violet-200'
                : 'border-white/10 bg-[#070A10] text-slate-400'
            }`}
          >
            Edge Labels
          </button>

          <button
            type="button"
            onClick={() => loadSubgraph(null, 'overview')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#070A10] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-white/20 hover:bg-white/[0.06]"
          >
            <Layers className="h-3.5 w-3.5 text-emerald-400" />
            <span>Overview Graph</span>
          </button>
        </div>
      </div>

      {/* Main Split Body: Canvas + Inspector */}
      <div className="grid lg:grid-cols-12">
        {/* Left 8 Cols: Interactive Force Canvas */}
        <div
          ref={containerRef}
          className="relative h-[520px] select-none border-b border-white/[0.08] bg-[#070A10] bg-cyber-grid lg:col-span-8 lg:border-b-0 lg:border-r"
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDoubleClick={handleDoubleClick}
            onWheel={handleWheel}
            className={`h-full w-full ${hoveredId ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'}`}
          />

          {/* Floating Zoom & Physics Controls */}
          <div className="absolute right-3 top-3 flex flex-col gap-1.5 rounded-xl border border-white/10 bg-[#0D121C]/90 p-1.5 backdrop-blur">
            <button
              type="button"
              onClick={() => adjustZoom(1.2)}
              title="Zoom In"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => adjustZoom(0.82)}
              title="Zoom Out"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                transformRef.current = { x: 0, y: 0, k: 1 };
                alphaRef.current = 0.65;
              }}
              title="Reset Fit & Re-layout"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                loadSubgraph(
                  graphData?.focus || null,
                  graphData?.focus_type || 'overview'
                )
              }
              title="Refresh from Memgraph"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-emerald-400' : ''}`} />
            </button>
          </div>

          {/* Bottom Legend Strip */}
          <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center gap-x-3.5 gap-y-1 rounded-xl border border-white/[0.08] bg-[#0D121C]/90 px-3 py-2 font-mono text-[10px] text-slate-300 backdrop-blur">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#38BDF8]" /> Human Session
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#10B981]" /> Verified Agent / ID
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#F59E0B]" /> Stealth Session
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#F43F5E]" /> Swarm / High-Fanout JA4
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#FB923C]" /> Device FP
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#818CF8]" /> IP / ASN
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#A78BFA]" /> LLM / Operator Verdict
            </span>
          </div>
        </div>

        {/* Right 4 Cols: Entity Inspector & 1-Click Ground-Truth Feedback */}
        <div className="flex h-[520px] flex-col justify-between bg-[#0D121C] p-5 lg:col-span-4">
          {selectedNode ? (
            <>
              <div className="overflow-y-auto pr-1">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span
                      className="inline-block rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase"
                      style={{
                        color: getNodeColor(selectedNode),
                        borderColor: `${getNodeColor(selectedNode)}55`,
                        backgroundColor: `${getNodeColor(selectedNode)}18`,
                      }}
                    >
                      {selectedNode.type}
                    </span>
                    <h3 className="mt-1.5 break-all font-mono text-sm font-semibold text-white">
                      {selectedNode.raw_id}
                    </h3>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      loadSubgraph(
                        selectedNode.raw_id,
                        mapNodeTypeToQueryParam(selectedNode.type)
                      )
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-400/10 px-2.5 py-1 font-mono text-[11px] font-medium text-sky-300 transition-colors hover:bg-sky-400/20"
                  >
                    <Crosshair className="h-3 w-3" />
                    <span>2-Hop Focus</span>
                  </button>
                </div>

                {/* Risk Meter */}
                <div className="mt-4 rounded-xl border border-white/[0.08] bg-[#070A10] p-3">
                  <div className="flex items-center justify-between font-mono text-xs">
                    <span className="text-slate-400">Entity Risk Score</span>
                    <span
                      className="font-bold"
                      style={{ color: getNodeColor(selectedNode) }}
                    >
                      {selectedNode.risk.toFixed(2)}
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.round(selectedNode.risk * 100)}%`,
                        backgroundColor: getNodeColor(selectedNode),
                      }}
                    />
                  </div>
                </div>

                {/* Properties Table */}
                <div className="mt-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Memgraph Properties
                  </div>
                  <div className="mt-1.5 divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#070A10] font-mono text-[11px]">
                    {Object.entries(selectedNode.properties || {}).map(([k, v]) => (
                      <div key={k} className="flex items-start justify-between gap-3 px-3 py-1.5">
                        <span className="text-slate-400">{k}</span>
                        <span className="max-w-[190px] truncate text-right text-slate-200" title={String(v)}>
                          {String(v)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Connected Edges */}
                <div className="mt-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Connected Relationships ({selectedNeighbors.length})
                  </div>
                  <div className="mt-1.5 max-h-36 space-y-1 overflow-y-auto">
                    {selectedNeighbors.map((nb, i) => (
                      <button
                        key={`${nb.node.id}_${i}`}
                        type="button"
                        onClick={() => setSelectedId(nb.node.id)}
                        className="flex w-full items-center justify-between rounded-lg border border-white/[0.06] bg-[#070A10] px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors hover:border-white/20"
                      >
                        <span className="text-violet-300">
                          {nb.direction === 'out' ? `-[:${nb.edgeType}]->` : `<-[:${nb.edgeType}]-`}
                        </span>
                        <span className="truncate pl-2 text-slate-200">{nb.node.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Bottom: 1-Click Ground-Truth Operator Feedback */}
              <div className="mt-4 border-t border-white/[0.08] pt-3.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                    <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                    1-Click Ground-Truth Override
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">KG + Redis Cache</span>
                </div>

                {feedbackBanner && (
                  <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2 font-mono text-[10px] text-emerald-300">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{feedbackBanner}</span>
                  </div>
                )}

                <div className="mt-2.5 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={feedbackBusy !== null}
                    onClick={() => handleFeedback('human', 'ALLOW')}
                    className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2 py-2 text-[11px] font-semibold text-[#38BDF8] transition-all hover:bg-[#38BDF8]/20 disabled:opacity-50"
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    <span>Mark Human</span>
                  </button>

                  <button
                    type="button"
                    disabled={feedbackBusy !== null}
                    onClick={() => handleFeedback('verified_agent', 'ALLOW')}
                    className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-2 py-2 text-[11px] font-semibold text-[#10B981] transition-all hover:bg-[#10B981]/20 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Approve Agent</span>
                  </button>

                  <button
                    type="button"
                    disabled={feedbackBusy !== null}
                    onClick={() => handleFeedback('scraper_swarm', 'BLOCK')}
                    className="flex flex-col items-center justify-center gap-1 rounded-xl border border-[#F43F5E]/35 bg-[#F43F5E]/10 px-2 py-2 text-[11px] font-semibold text-[#F43F5E] transition-all hover:bg-[#F43F5E]/20 disabled:opacity-50"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    <span>Swarm Block</span>
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center text-center font-mono text-xs text-slate-500">
              Select any node in the Knowledge Graph to inspect Memgraph properties and enforce ground-truth labels.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
