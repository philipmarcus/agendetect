import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { isCloudEngineEnabled, registerCloudAgent } from '@/lib/cloud-engine';
import { getRedis } from '@/lib/redis';
import { mintEd25519Keypair, signRfc9421AgentRequest } from '@/lib/ed25519';
import { getFallbackStore } from '@/lib/fallback-data';
import type { AgentKeyPublic } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 18);
}

export async function POST(request: Request) {
  let body: {
    operator?: string;
    agent_name?: string;
    purpose?: string;
    max_rps?: number;
    contact?: string;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const operator = (body.operator || '').trim();
  const agentName = (body.agent_name || '').trim();
  const purpose = (body.purpose || 'rag_grounding').trim();
  const maxRps = Math.max(1, Math.min(200, Math.round(Number(body.max_rps) || 10)));
  const contact = (body.contact || '').trim() || 'https://agendetect.com/docs#self-id';

  if (!operator || !agentName) {
    return NextResponse.json(
      { ok: false, error: 'Both operator and agent_name are required to mint an Ed25519 identity.' },
      { status: 400 }
    );
  }

  const suffix = crypto.randomBytes(3).toString('hex');
  const agent_id = `ag_${slugify(operator) || 'custom'}_${suffix}`;
  const kp = mintEd25519Keypair();

  const publicRecord: AgentKeyPublic = {
    agent_id,
    operator,
    agent_name: agentName,
    purpose,
    max_rps: maxRps,
    contact,
    alg: 'Ed25519',
    public_key_hex: kp.public_key_hex,
    public_key_b64url: kp.public_key_b64url,
    built_in: false,
    created_at: Date.now(),
  };

  const store = getFallbackStore();
  store.mintedAgents.unshift(publicRecord);

  // Sign an immediately runnable live test token against /api/v1/inspect
  const testPath = '/api/v1/inspect';
  const signedSample = signRfc9421AgentRequest({
    method: 'GET',
    pathWithQuery: testPath,
    agent_id,
    operator,
    agent_name: agentName,
    purpose,
    max_rps: maxRps,
    public_key_b64url: kp.public_key_b64url,
    private_seed_b64url: kp.private_seed_b64url,
  });

  const reqHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') || 'https';
  const dynamicBase = reqHost ? `${proto}://${reqHost}` : 'https://agendetect.com';

  const targetBase =
    process.env.NEXT_PUBLIC_DEMO_URL ||
    process.env.NEXT_PUBLIC_EDGE_URL ||
    (isCloudEngineEnabled() ? dynamicBase : 'https://demo.agendetect.com');

  const curlCommand = [
    `curl -i "${targetBase}${testPath}" \\`,
    `  -H "User-Agent: ${agentName}" \\`,
    `  -H "Agent-Identity: ${signedSample.agentIdentityHeader}" \\`,
    `  -H "Agent-Signature: ${signedSample.agentSignatureHeader}" \\`,
    `  -H 'Signature-Input: ${signedSample.signatureInputHeader}'`,
  ].join('\n');

  const pythonSnippet = `import base64, json, secrets, time, urllib.request
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

AGENT_ID = "${agent_id}"
PRIVATE_SEED_HEX = "${kp.private_seed_hex}"

def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

def signed_get(base_url: str, path_with_query: str):
    identity = {
        "agent_id": AGENT_ID,
        "operator": ${JSON.stringify(operator)},
        "agent_name": ${JSON.stringify(agentName)},
        "purpose": ${JSON.stringify(purpose)},
        "max_rps": ${maxRps},
        "ts": int(time.time()),
        "nonce": secrets.token_hex(4),
    }
    identity_hdr = b64u(json.dumps(identity, separators=(",", ":")).encode("utf-8"))
    signing_input = f"GET\\n{path_with_query}\\n{identity_hdr}".encode("utf-8")

    priv = Ed25519PrivateKey.from_private_bytes(bytes.fromhex(PRIVATE_SEED_HEX))
    sig_hdr = b64u(priv.sign(signing_input))

    req = urllib.request.Request(
        f"{base_url}{path_with_query}",
        headers={
            "User-Agent": ${JSON.stringify(agentName)},
            "Accept": "text/markdown, application/json;q=0.9",
            "Agent-Identity": identity_hdr,
            "Agent-Signature": sig_hdr,
        },
    )
    with urllib.request.urlopen(req) as resp:
        print("Edge Class:", resp.headers.get("X-AgenDetect-Class"))
        print("Edge Action:", resp.headers.get("X-AgenDetect-Action"))
        return resp.read().decode("utf-8")

if __name__ == "__main__":
    print(signed_get("${targetBase}", "/api/v1/inspect"))`;

  if (isCloudEngineEnabled()) {
    await registerCloudAgent(publicRecord);
    return NextResponse.json({
      ok: true,
      agent: publicRecord,
      credentials: {
        agent_id,
        public_key_hex: kp.public_key_hex,
        public_key_b64url: kp.public_key_b64url,
        private_seed_hex: kp.private_seed_hex,
        private_seed_b64url: kp.private_seed_b64url,
      },
      curl_command: curlCommand,
      python_snippet: pythonSnippet,
      demo_fallback: false,
    });
  }

  const redis = await getRedis();
  let demoFallback = true;
  if (redis) {
    try {
      await redis.hset('ag:registry:agents', agent_id, JSON.stringify(publicRecord));
      demoFallback = false;
    } catch {
      demoFallback = true;
    }
  }

  return NextResponse.json({
    ok: true,
    agent: publicRecord,
    credentials: {
      agent_id,
      public_key_hex: kp.public_key_hex,
      public_key_b64url: kp.public_key_b64url,
      private_seed_hex: kp.private_seed_hex,
      private_seed_b64url: kp.private_seed_b64url,
    },
    curl_command: curlCommand,
    python_snippet: pythonSnippet,
    demo_fallback: demoFallback,
  });
}
