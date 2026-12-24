import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentKeyFixture, AgentKeyPublic } from './types';

const DEFAULT_PUBLIC_KEYS: AgentKeyPublic[] = [
  {
    agent_id: 'ag_perplexity_verified',
    operator: 'Perplexity AI',
    agent_name: 'PerplexityBot-Verified/2.0',
    purpose: 'rag_grounding',
    max_rps: 15,
    contact: 'https://perplexity.ai/bot',
    alg: 'Ed25519',
    public_key_hex: '148c9ebde188502e37450b79dc9e2f5c4bca961eeb925ba7cf19cf2f4baa1c62',
    public_key_b64url: 'FIyeveGIUC43RQt53J4vXEvKlh7rklunzxnPL0uqHGI',
    built_in: true,
  },
  {
    agent_id: 'ag_anthropic_research',
    operator: 'Anthropic',
    agent_name: 'Claude-Research-Agent/1.4',
    purpose: 'user_delegated_browsing',
    max_rps: 10,
    contact: 'https://anthropic.com/agents',
    alg: 'Ed25519',
    public_key_hex: '95e2cebccb21428e6eb81a2f396426d8f9ff6fb5cd189dd5ab3d42a82cfdeaff',
    public_key_b64url: 'leLOvMshQo5uuBovOWQm2Pn_b7XNGJ3Vqz1CqCz96v8',
    built_in: true,
  },
  {
    agent_id: 'ag_shopcopilot',
    operator: 'ShopCopilot Labs',
    agent_name: 'ShopCopilot-PriceCheck/3.1',
    purpose: 'commerce_comparison',
    max_rps: 8,
    contact: 'https://agendetect.com/docs#verified-agents',
    alg: 'Ed25519',
    public_key_hex: '6236afe6ca59911aa21f752406754789f8f948f37ce279214be2bd63c665c7db',
    public_key_b64url: 'Yjav5spZkRqiH3UkBnVHifj5SPN84nkhS-K9Y8Zlx9s',
    built_in: true,
  },
];

function findExistingFile(candidates: (string | undefined)[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore fs errors
    }
  }
  return null;
}

export function loadStaticPublicKeys(): AgentKeyPublic[] {
  const filePath = findExistingFile([
    process.env.AGENT_KEYS_PATH,
    '/app/shared/agent-keys.public.json',
    path.resolve(process.cwd(), '../shared/agent-keys.public.json'),
    path.resolve(process.cwd(), 'shared/agent-keys.public.json'),
  ]);

  if (!filePath) return DEFAULT_PUBLIC_KEYS;

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { keys?: AgentKeyPublic[] };
    if (Array.isArray(raw.keys) && raw.keys.length > 0) {
      return raw.keys.map((k) => ({ ...k, built_in: true }));
    }
  } catch {
    // fall back
  }
  return DEFAULT_PUBLIC_KEYS;
}

export function loadAgentFixtures(): AgentKeyFixture[] {
  const filePath = findExistingFile([
    process.env.AGENT_FIXTURES_PATH,
    '/app/shared/agent-keys.demo-fixtures.json',
    path.resolve(process.cwd(), '../shared/agent-keys.demo-fixtures.json'),
    path.resolve(process.cwd(), 'shared/agent-keys.demo-fixtures.json'),
  ]);

  if (!filePath) return [];

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { keys?: AgentKeyFixture[] };
    if (Array.isArray(raw.keys)) {
      return raw.keys;
    }
  } catch {
    // ignore
  }
  return [];
}

export function mintEd25519Keypair(): {
  public_key_hex: string;
  public_key_b64url: string;
  private_seed_hex: string;
  private_seed_b64url: string;
} {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const jwk = privateKey.export({ format: 'jwk' }) as {
    x: string;
    d: string;
  };

  const public_key_b64url = jwk.x;
  const private_seed_b64url = jwk.d;
  const public_key_hex = Buffer.from(public_key_b64url, 'base64url').toString('hex');
  const private_seed_hex = Buffer.from(private_seed_b64url, 'base64url').toString('hex');

  return {
    public_key_hex,
    public_key_b64url,
    private_seed_hex,
    private_seed_b64url,
  };
}

export function signRfc9421AgentRequest(params: {
  method: string;
  pathWithQuery: string;
  agent_id: string;
  operator: string;
  agent_name: string;
  purpose: string;
  max_rps: number;
  public_key_b64url: string;
  private_seed_b64url: string;
}): {
  agentIdentityHeader: string;
  agentSignatureHeader: string;
  signatureInputHeader: string;
  decodedIdentity: Record<string, unknown>;
  signingInput: string;
} {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(4).toString('hex');

  const identityPayload = {
    agent_id: params.agent_id,
    operator: params.operator,
    agent_name: params.agent_name,
    purpose: params.purpose,
    max_rps: params.max_rps,
    ts,
    nonce,
  };

  const agentIdentityHeader = Buffer.from(JSON.stringify(identityPayload), 'utf8').toString(
    'base64url'
  );

  const upperMethod = params.method.toUpperCase();
  const signingInput = `${upperMethod}\n${params.pathWithQuery}\n${agentIdentityHeader}`;

  const privateKey = crypto.createPrivateKey({
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: params.public_key_b64url,
      d: params.private_seed_b64url,
    },
    format: 'jwk',
  });

  const signatureBuf = crypto.sign(null, Buffer.from(signingInput, 'utf8'), privateKey);
  const agentSignatureHeader = signatureBuf.toString('base64url');
  const signatureInputHeader = `sig1=("@method" "@path" "agent-identity");created=${ts};keyid="${params.agent_id}";alg="ed25519"`;

  return {
    agentIdentityHeader,
    agentSignatureHeader,
    signatureInputHeader,
    decodedIdentity: identityPayload,
    signingInput,
  };
}
