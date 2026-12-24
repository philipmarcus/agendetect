import http from 'node:http';
import https from 'node:https';
import { NextResponse } from 'next/server';
import {
  buildEdgeDecisionHeaders,
  evaluateCloudRequest,
  isCloudEngineEnabled,
  registerCloudAgent,
} from '@/lib/cloud-engine';
import {
  loadAgentFixtures,
  mintEd25519Keypair,
  signRfc9421AgentRequest,
} from '@/lib/ed25519';
import type {
  GovernanceAction,
  InspectResponse,
  PlaygroundCompareResponse,
  PlaygroundDuelSide,
  TrafficClassification,
} from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface RawHttpResult {
  statusCode: number;
  headers: Record<string, string>;
  bodyText: string;
  roundtripUs: number;
}

function rawHttpRequest(
  baseUrl: string,
  pathWithQuery: string,
  headers: Record<string, string>
): Promise<RawHttpResult> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(pathWithQuery, baseUrl);
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const startNs = process.hrtime.bigint();

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        timeout: 2200,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const elapsedUs = Number((process.hrtime.bigint() - startNs) / BigInt(1000));
          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') outHeaders[k.toLowerCase()] = v;
            else if (Array.isArray(v)) outHeaders[k.toLowerCase()] = v.join(', ');
          }
          resolve({
            statusCode: res.statusCode || 200,
            headers: outHeaders,
            bodyText: Buffer.concat(chunks).toString('utf8'),
            roundtripUs: elapsedUs,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Edge request timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseEdgeDecision(
  res: RawHttpResult,
  fallbackClass: TrafficClassification,
  fallbackScore: number,
  fallbackAction: GovernanceAction
): InspectResponse {
  try {
    const parsed = JSON.parse(res.bodyText) as Partial<InspectResponse>;
    if (parsed && typeof parsed === 'object' && parsed.classification) {
      return {
        request_id: parsed.request_id || `req_${Date.now()}`,
        session_id:
          parsed.session_id || res.headers['x-agendetect-session'] || `ses_${Date.now()}`,
        ip: parsed.ip || '127.0.0.1',
        ja4: parsed.ja4 || 'ja4_h1_local_probe',
        device_fp: parsed.device_fp,
        classification: parsed.classification,
        risk_score: Number(parsed.risk_score ?? res.headers['x-agendetect-score'] ?? fallbackScore),
        confidence: Number(parsed.confidence ?? 0.92),
        action:
          (parsed.action as GovernanceAction) ||
          (res.headers['x-agendetect-action'] as GovernanceAction) ||
          fallbackAction,
        intended_action:
          (parsed.intended_action as GovernanceAction) ||
          (parsed.action as GovernanceAction) ||
          fallbackAction,
        shadow_mode:
          parsed.shadow_mode ?? res.headers['x-agendetect-shadow'] === 'true',
        latency_us: Number(
          parsed.latency_us ?? res.headers['x-agendetect-latency-us'] ?? res.roundtripUs
        ),
        verified_agent: parsed.verified_agent || null,
        reasons: Array.isArray(parsed.reasons) ? parsed.reasons : [],
        signals: parsed.signals || {},
      };
    }
  } catch {
    // Non-JSON body (e.g. HTML/text challenge or block) -> extract from X-AgenDetect-* headers
  }

  return {
    request_id: `req_${Date.now()}`,
    session_id: res.headers['x-agendetect-session'] || `ses_${Date.now()}`,
    ip: '127.0.0.1',
    ja4: 'ja4_t13d1516h2_probe',
    classification:
      (res.headers['x-agendetect-class'] as TrafficClassification) || fallbackClass,
    risk_score: Number(res.headers['x-agendetect-score'] ?? fallbackScore),
    confidence: 0.91,
    action: (res.headers['x-agendetect-action'] as GovernanceAction) || fallbackAction,
    intended_action:
      (res.headers['x-agendetect-action'] as GovernanceAction) || fallbackAction,
    shadow_mode: res.headers['x-agendetect-shadow'] === 'true',
    latency_us: Number(res.headers['x-agendetect-latency-us'] ?? res.roundtripUs),
    verified_agent: null,
    reasons: [],
    signals: {},
  };
}

export async function POST() {
  const fixtures = loadAgentFixtures();
  const perplexity = fixtures.find((f) => f.agent_id === 'ag_perplexity_verified') || fixtures[0];

  const signingMaterial = perplexity
    ? {
        agent_id: perplexity.agent_id,
        operator: perplexity.operator,
        agent_name: perplexity.agent_name,
        purpose: perplexity.purpose,
        max_rps: perplexity.max_rps,
        public_key_b64url: perplexity.public_key_b64url,
        private_seed_b64url: perplexity.private_seed_b64url,
      }
    : (() => {
        const kp = mintEd25519Keypair();
        return {
          agent_id: 'ag_perplexity_verified',
          operator: 'Perplexity AI',
          agent_name: 'PerplexityBot-Verified/2.0',
          purpose: 'rag_grounding',
          max_rps: 15,
          public_key_b64url: kp.public_key_b64url,
          private_seed_b64url: kp.private_seed_b64url,
        };
      })();

  const stealthPath = '/api/v1/inspect?target=%2Fpricing-feed&profile=stealth';
  const verifiedPath = '/api/v1/inspect?target=%2Fpricing-feed&profile=verified';

  const stealthHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Accept: '*/*',
    Connection: 'close',
  };

  const signed = signRfc9421AgentRequest({
    method: 'GET',
    pathWithQuery: verifiedPath,
    ...signingMaterial,
  });

  const verifiedHeaders: Record<string, string> = {
    'User-Agent': `${signingMaterial.agent_name} (+https://perplexity.ai/bot)`,
    Accept: 'text/markdown, application/json;q=0.9',
    'Agent-Identity': signed.agentIdentityHeader,
    'Agent-Signature': signed.agentSignatureHeader,
    'Signature-Input': signed.signatureInputHeader,
    Connection: 'close',
  };

  if (isCloudEngineEnabled()) {
    if (!perplexity) {
      await registerCloudAgent({
        agent_id: signingMaterial.agent_id,
        operator: signingMaterial.operator,
        agent_name: signingMaterial.agent_name,
        purpose: signingMaterial.purpose,
        max_rps: signingMaterial.max_rps,
        alg: 'Ed25519',
        public_key_hex: Buffer.from(signingMaterial.public_key_b64url, 'base64url').toString('hex'),
        public_key_b64url: signingMaterial.public_key_b64url,
        built_in: true,
      });
    }

    const simSecret = process.env.SIMULATOR_SECRET || 'agendetect-sim-2026';
    const [stealthDecision, verifiedDecision] = await Promise.all([
      evaluateCloudRequest({
        method: 'GET',
        pathWithQuery: stealthPath,
        site_id: 'demo.agendetect.com',
        headers: {
          ...stealthHeaders,
          'x-simulator-secret': simSecret,
          'x-simulated-ip': '198.51.100.77',
          'x-simulated-asn': 'AS20473',
          'x-simulated-asn-org': 'The Constant Company (Vultr)',
          'x-simulated-ja4': 'ja4_t13d1312h1_py_urllib',
        },
        persist: true,
      }),
      evaluateCloudRequest({
        method: 'GET',
        pathWithQuery: verifiedPath,
        site_id: 'demo.agendetect.com',
        headers: {
          ...verifiedHeaders,
          'x-simulator-secret': simSecret,
          'x-simulated-ip': '34.198.71.14',
          'x-simulated-asn': 'AS16509',
          'x-simulated-asn-org': 'Amazon.com, Inc.',
          'x-simulated-ja4': 'ja4_t13d1516h2_perp_sdk20',
        },
        persist: true,
      }),
    ]);

    const lowerHeaders = (hdrs: Record<string, string>) =>
      Object.fromEntries(Object.entries(hdrs).map(([k, v]) => [k.toLowerCase(), v]));

    const cloudPayload: PlaygroundCompareResponse = {
      stealth_bot: {
        label: 'Spoofed Chrome UA (Stealth Scraper)',
        http_status:
          stealthDecision.action === 'BLOCK'
            ? 403
            : stealthDecision.action === 'THROTTLE'
              ? 429
              : 200,
        roundtrip_us: stealthDecision.latency_us + 94,
        edge_latency_us: stealthDecision.latency_us,
        headers: lowerHeaders(buildEdgeDecisionHeaders(stealthDecision)),
        decision: stealthDecision,
        sent_headers: stealthHeaders,
      },
      verified_agent: {
        label: 'RFC 9421 Ed25519 Signed Agent (PerplexityBot-Verified/2.0)',
        http_status: 200,
        roundtrip_us: verifiedDecision.latency_us + 78,
        edge_latency_us: verifiedDecision.latency_us,
        headers: lowerHeaders(buildEdgeDecisionHeaders(verifiedDecision)),
        decision: verifiedDecision,
        sent_headers: verifiedHeaders,
        decoded_identity: signed.decodedIdentity,
        signing_input: signed.signingInput,
      },
      edge_url: 'amplify-cloud-edge://tier1-inline',
      demo_fallback: false,
      ts: Date.now(),
    };

    return NextResponse.json(cloudPayload);
  }

  const candidateEdges = Array.from(
    new Set([
      process.env.EDGE_INTERNAL_URL || 'http://edge:8080',
      'http://127.0.0.1:8080',
    ])
  );

  for (const edgeBase of candidateEdges) {
    try {
      const [stealthRaw, verifiedRaw] = await Promise.all([
        rawHttpRequest(edgeBase, stealthPath, stealthHeaders),
        rawHttpRequest(edgeBase, verifiedPath, verifiedHeaders),
      ]);

      const stealthDecision = parseEdgeDecision(
        stealthRaw,
        'unverified_agent',
        0.71,
        'THROTTLE'
      );
      const verifiedDecision = parseEdgeDecision(
        verifiedRaw,
        'verified_agent',
        0.07,
        'ALLOW'
      );

      const extractAgHeaders = (h: Record<string, string>) => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(h)) {
          if (k.startsWith('x-agendetect-') || k === 'link') {
            out[k] = v;
          }
        }
        return out;
      };

      const stealthSide: PlaygroundDuelSide = {
        label: 'Spoofed Chrome UA (Stealth Scraper)',
        http_status: stealthRaw.statusCode,
        roundtrip_us: stealthRaw.roundtripUs,
        edge_latency_us: stealthDecision.latency_us || stealthRaw.roundtripUs,
        headers: extractAgHeaders(stealthRaw.headers),
        decision: stealthDecision,
        sent_headers: stealthHeaders,
      };

      const payload: PlaygroundCompareResponse = {
        stealth_bot: stealthSide,
        verified_agent: {
          label: 'RFC 9421 Ed25519 Signed Agent (PerplexityBot-Verified/2.0)',
          http_status: verifiedRaw.statusCode,
          roundtrip_us: verifiedRaw.roundtripUs,
          edge_latency_us: verifiedDecision.latency_us || verifiedRaw.roundtripUs,
          headers: extractAgHeaders(verifiedRaw.headers),
          decision: verifiedDecision,
          sent_headers: verifiedHeaders,
          decoded_identity: signed.decodedIdentity,
          signing_input: signed.signingInput,
        },
        edge_url: edgeBase,
        demo_fallback: false,
        ts: Date.now(),
      };

      return NextResponse.json(payload);
    } catch {
      // try next candidate edge URL
    }
  }

  // Fallback when /edge container is offline locally (still uses real Ed25519 signature!)
  const fallbackPayload: PlaygroundCompareResponse = {
    stealth_bot: {
      label: 'Spoofed Chrome UA (Stealth Scraper)',
      http_status: 429,
      roundtrip_us: 612,
      edge_latency_us: 438,
      headers: {
        'x-agendetect-session': 'ses_stealth_9f12a40e',
        'x-agendetect-class': 'unverified_agent',
        'x-agendetect-score': '0.74',
        'x-agendetect-action': 'THROTTLE',
        'x-agendetect-shadow': 'false',
        'x-agendetect-latency-us': '438',
        link: '<https://agendetect.com/docs#self-id>; rel="agent-policy"',
      },
      decision: {
        request_id: `req_stealth_${Date.now()}`,
        session_id: 'ses_stealth_9f12a40e',
        ip: '198.51.100.77',
        ja4: 'ja4_t13d1312h1_py_urllib',
        classification: 'unverified_agent',
        risk_score: 0.74,
        confidence: 0.91,
        action: 'THROTTLE',
        intended_action: 'THROTTLE',
        shadow_mode: false,
        latency_us: 438,
        verified_agent: null,
        reasons: [
          'spoofed_chrome_ua_missing_sec_fetch_headers',
          'missing_accept_language',
          'zero_telemetry_beacon_entropy',
        ],
        signals: {
          rps_10s: 4.2,
          header_consistency: 0.21,
          pointer_entropy: 0,
          webdriver: false,
          hot_cache_source: 'edge_heuristic',
        },
        demo_fallback: true,
      },
      sent_headers: stealthHeaders,
    },
    verified_agent: {
      label: 'RFC 9421 Ed25519 Signed Agent (PerplexityBot-Verified/2.0)',
      http_status: 200,
      roundtrip_us: 540,
      edge_latency_us: 392,
      headers: {
        'x-agendetect-session': 'ses_perp_verified_01',
        'x-agendetect-class': 'verified_agent',
        'x-agendetect-score': '0.07',
        'x-agendetect-action': 'ALLOW',
        'x-agendetect-shadow': 'false',
        'x-agendetect-latency-us': '392',
      },
      decision: {
        request_id: `req_ver_${Date.now()}`,
        session_id: 'ses_perp_verified_01',
        ip: '34.198.71.14',
        ja4: 'ja4_t13d1516h2_perp_sdk20',
        classification: 'verified_agent',
        risk_score: 0.07,
        confidence: 0.99,
        action: 'ALLOW',
        intended_action: 'ALLOW',
        shadow_mode: false,
        latency_us: 392,
        verified_agent: {
          agent_id: signingMaterial.agent_id,
          operator: signingMaterial.operator,
          agent_name: signingMaterial.agent_name,
          purpose: signingMaterial.purpose,
          max_rps: signingMaterial.max_rps,
        },
        reasons: [
          'rfc9421_ed25519_signature_valid',
          'replay_window_fresh_300s',
          'within_declared_max_rps_15',
        ],
        signals: {
          rps_10s: 1.1,
          header_consistency: 1.0,
          hot_cache_source: 'agent_registry',
        },
        demo_fallback: true,
      },
      sent_headers: verifiedHeaders,
      decoded_identity: signed.decodedIdentity,
      signing_input: signed.signingInput,
    },
    edge_url: process.env.EDGE_INTERNAL_URL || 'http://edge:8080',
    demo_fallback: true,
    ts: Date.now(),
  };

  return NextResponse.json(fallbackPayload);
}
