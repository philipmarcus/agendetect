#!/usr/bin/env node
/**
 * AgenDetect Official Node.js Reference Signer & Verifier (Zero Dependencies, Node 20+)
 *
 * Implements CONTRACTS.md Section 2 Self-Identification Protocol (RFC 9421 / Ed25519):
 *   1. `Agent-Identity`: Base64URL-encoded (no `=`) UTF-8 JSON object:
 *      { agent_id, operator, agent_name, purpose, max_rps, ts, nonce }
 *   2. `Agent-Signature`: Base64URL-encoded (no `=`) 64-byte Ed25519 signature over:
 *      `${UPPERCASE_HTTP_METHOD}\n${REQUEST_PATH_WITH_QUERY}\n${RAW_AGENT_IDENTITY_HEADER}`
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ASN.1 DER prefixes for raw 32-byte Ed25519 private seed (PKCS#8) and public key (SPKI)
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function toBase64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64url');
}

export function fromBase64Url(b64url) {
  if (typeof b64url !== 'string' || b64url.length === 0) {
    throw new Error('Invalid base64url string');
  }
  return Buffer.from(b64url, 'base64url');
}

export function normalizePathWithQuery(pathOrUrl) {
  if (!pathOrUrl) return '/';
  const raw = String(pathOrUrl).trim();
  if (/^https?:\/\//i.test(raw)) {
    const parsed = new URL(raw);
    return (parsed.pathname || '/') + (parsed.search || '');
  }
  return raw.startsWith('/') ? raw : '/' + raw;
}

export function buildCanonicalSigningInput(method, pathWithQuery, rawAgentIdentityHeader) {
  const upperMethod = String(method || 'GET').trim().toUpperCase();
  const normPath = normalizePathWithQuery(pathWithQuery);
  return `${upperMethod}\n${normPath}\n${rawAgentIdentityHeader}`;
}

function parseSeedBytes(options) {
  if (Buffer.isBuffer(options) || options instanceof Uint8Array) {
    const b = Buffer.from(options);
    if (b.length !== 32) throw new Error(`Ed25519 seed must be 32 bytes, got ${b.length}`);
    return b;
  }
  if (typeof options === 'string') {
    const trimmed = options.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    const b = fromBase64Url(trimmed);
    if (b.length !== 32) throw new Error(`Ed25519 seed must decode to 32 bytes, got ${b.length}`);
    return b;
  }
  const hex = options?.privateSeedHex || options?.private_seed_hex;
  if (hex) {
    const b = Buffer.from(String(hex).trim(), 'hex');
    if (b.length !== 32) throw new Error(`private_seed_hex must decode to 32 bytes, got ${b.length}`);
    return b;
  }
  const b64 = options?.privateSeedB64Url || options?.private_seed_b64url;
  if (b64) {
    const b = fromBase64Url(String(b64).trim());
    if (b.length !== 32) throw new Error(`private_seed_b64url must decode to 32 bytes, got ${b.length}`);
    return b;
  }
  throw new Error('Missing Ed25519 private seed (provide privateSeedHex or privateSeedB64Url)');
}

function parsePublicKeyBytes(options) {
  if (Buffer.isBuffer(options) || options instanceof Uint8Array) {
    const b = Buffer.from(options);
    if (b.length !== 32) throw new Error(`Ed25519 public key must be 32 bytes, got ${b.length}`);
    return b;
  }
  if (typeof options === 'string') {
    const trimmed = options.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    const b = fromBase64Url(trimmed);
    if (b.length !== 32) throw new Error(`Ed25519 public key must decode to 32 bytes, got ${b.length}`);
    return b;
  }
  const hex = options?.publicKeyHex || options?.public_key_hex;
  if (hex) {
    const b = Buffer.from(String(hex).trim(), 'hex');
    if (b.length !== 32) throw new Error(`public_key_hex must decode to 32 bytes, got ${b.length}`);
    return b;
  }
  const b64 = options?.publicKeyB64Url || options?.public_key_b64url;
  if (b64) {
    const b = fromBase64Url(String(b64).trim());
    if (b.length !== 32) throw new Error(`public_key_b64url must decode to 32 bytes, got ${b.length}`);
    return b;
  }
  throw new Error('Missing Ed25519 public key (provide publicKeyHex or publicKeyB64Url)');
}

export function createPrivateKeyFromSeed(seedInput) {
  const seed = parseSeedBytes(seedInput);
  return crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8'
  });
}

export function createPublicKeyFromRaw(pubInput) {
  const pub = parsePublicKeyBytes(pubInput);
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, pub]),
    format: 'der',
    type: 'spki'
  });
}

export function derivePublicKeyFromSeed(seedInput) {
  const privKey = createPrivateKeyFromSeed(seedInput);
  const pubKey = crypto.createPublicKey(privKey);
  const spki = pubKey.export({ format: 'der', type: 'spki' });
  const rawPub = spki.subarray(ED25519_SPKI_PREFIX.length);
  return {
    public_key_hex: rawPub.toString('hex'),
    public_key_b64url: rawPub.toString('base64url')
  };
}

export function generateAgentKeypair() {
  const seed = crypto.randomBytes(32);
  const pub = derivePublicKeyFromSeed(seed);
  return {
    alg: 'Ed25519',
    public_key_hex: pub.public_key_hex,
    public_key_b64url: pub.public_key_b64url,
    private_seed_hex: seed.toString('hex'),
    private_seed_b64url: seed.toString('base64url')
  };
}

/**
 * Signs an outgoing HTTP request according to AgenDetect Self-Identification Protocol.
 */
export function signAgentRequest(params) {
  const {
    method = 'GET',
    path: reqPath,
    url,
    agentId,
    agent_id,
    operator,
    agentName,
    agent_name,
    purpose = 'rag_grounding',
    maxRps,
    max_rps,
    ts = Math.floor(Date.now() / 1000),
    nonce = crypto.randomBytes(4).toString('hex')
  } = params;

  const resolvedAgentId = agentId || agent_id;
  if (!resolvedAgentId) throw new Error('signAgentRequest requires agentId / agent_id');

  const identityPayload = {
    agent_id: resolvedAgentId,
    operator: operator || 'Unknown Operator',
    agent_name: agentName || agent_name || resolvedAgentId,
    purpose,
    max_rps: Number(maxRps ?? max_rps ?? 10),
    ts: Math.floor(Number(ts)),
    nonce: String(nonce)
  };

  const rawAgentIdentity = toBase64Url(JSON.stringify(identityPayload));
  const targetPath = normalizePathWithQuery(url || reqPath || '/');
  const canonicalInput = buildCanonicalSigningInput(method, targetPath, rawAgentIdentity);

  const privateKey = params.privateKey || createPrivateKeyFromSeed(params);
  const sigBytes = crypto.sign(null, Buffer.from(canonicalInput, 'utf8'), privateKey);
  const rawAgentSignature = toBase64Url(sigBytes);

  const signatureInput = `ag1=("@method" "@request-target" "agent-identity");alg="ed25519";keyid="${resolvedAgentId}";created=${identityPayload.ts};nonce="${identityPayload.nonce}"`;

  return {
    headers: {
      'Agent-Identity': rawAgentIdentity,
      'Agent-Signature': rawAgentSignature,
      'Signature-Input': signatureInput
    },
    identity: identityPayload,
    canonicalInput
  };
}

function getHeaderCaseInsensitive(headers, targetName) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(targetName) || headers.get(targetName.toLowerCase());
  }
  const lower = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return null;
}

function resolveKeyFromRegistry(registry, agentId) {
  if (!registry) return null;
  if (registry instanceof Map) return registry.get(agentId) || null;
  if (Array.isArray(registry)) return registry.find((k) => k.agent_id === agentId) || null;
  if (Array.isArray(registry.keys)) return registry.keys.find((k) => k.agent_id === agentId) || null;
  if (typeof registry === 'object' && registry[agentId]) return registry[agentId];
  return null;
}

/**
 * Verifies an incoming HTTP request's `Agent-Identity` + `Agent-Signature` headers.
 */
export function verifyAgentRequest(params) {
  const {
    method = 'GET',
    path: reqPath,
    url,
    headers,
    publicKeyHex,
    publicKeyB64Url,
    keyRegistry,
    nowUnix = Math.floor(Date.now() / 1000),
    maxSkewSec = 300
  } = params;

  const rawIdentity = getHeaderCaseInsensitive(headers, 'Agent-Identity');
  const rawSignature = getHeaderCaseInsensitive(headers, 'Agent-Signature');

  if (!rawIdentity || !rawSignature) {
    return { valid: false, identity: null, error: 'missing_agent_headers' };
  }

  if (rawIdentity.includes('=') || rawSignature.includes('=')) {
    return { valid: false, identity: null, error: 'invalid_base64url_padding' };
  }

  let identity;
  try {
    const decoded = fromBase64Url(rawIdentity).toString('utf8');
    identity = JSON.parse(decoded);
  } catch {
    return { valid: false, identity: null, error: 'malformed_agent_identity' };
  }

  if (!identity || typeof identity.agent_id !== 'string' || typeof identity.ts !== 'number') {
    return { valid: false, identity: identity || null, error: 'missing_required_identity_fields' };
  }

  if (Math.abs(nowUnix - identity.ts) > maxSkewSec) {
    return { valid: false, identity, error: 'timestamp_outside_replay_window' };
  }

  let sigBytes;
  try {
    sigBytes = fromBase64Url(rawSignature);
  } catch {
    return { valid: false, identity, error: 'malformed_agent_signature' };
  }
  if (sigBytes.length !== 64) {
    return { valid: false, identity, error: 'invalid_signature_length' };
  }

  let keySource = null;
  if (publicKeyHex || publicKeyB64Url) {
    keySource = { publicKeyHex, publicKeyB64Url };
  } else {
    keySource = resolveKeyFromRegistry(keyRegistry, identity.agent_id);
  }

  if (!keySource) {
    return { valid: false, identity, error: 'unknown_agent_id' };
  }

  let pubKeyObj;
  try {
    pubKeyObj = createPublicKeyFromRaw(keySource);
  } catch {
    return { valid: false, identity, error: 'invalid_public_key' };
  }

  const targetPath = normalizePathWithQuery(url || reqPath || '/');
  const canonicalInput = buildCanonicalSigningInput(method, targetPath, rawIdentity);
  const ok = crypto.verify(null, Buffer.from(canonicalInput, 'utf8'), pubKeyObj, sigBytes);

  if (!ok) {
    return { valid: false, identity, error: 'signature_verification_failed' };
  }

  return { valid: true, identity, error: null };
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function runCli() {
  const args = parseCliArgs(process.argv.slice(2));
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const defaultFixturesPath = path.resolve(__dirname, '../../shared/agent-keys.demo-fixtures.json');

  if (args['verify-json']) {
    const input = JSON.parse(args['verify-json']);
    const result = verifyAgentRequest(input);
    console.log(JSON.stringify(result));
    process.exit(result.valid ? 0 : 1);
  }

  if (args['sign-json']) {
    const input = JSON.parse(args['sign-json']);
    const result = signAgentRequest(input);
    console.log(JSON.stringify(result));
    return;
  }

  if (args['seed-hex'] || args['seed-b64url']) {
    const method = args.method || 'GET';
    const url = args.url || 'https://demo.agendetect.com/pricing-feed';
    const signed = signAgentRequest({
      method,
      url,
      agent_id: args['agent-id'] || 'ag_custom_agent',
      operator: args.operator || 'Custom AI Labs',
      agent_name: args['agent-name'] || 'CustomAgent/1.0',
      purpose: args.purpose || 'rag_grounding',
      max_rps: Number(args['max-rps'] || 10),
      private_seed_hex: args['seed-hex'],
      private_seed_b64url: args['seed-b64url']
    });
    if (args.json) {
      console.log(JSON.stringify(signed, null, 2));
    } else {
      console.log(`curl -i "${url}" \\\n  -H 'Agent-Identity: ${signed.headers['Agent-Identity']}' \\\n  -H 'Agent-Signature: ${signed.headers['Agent-Signature']}'`);
    }
    return;
  }

  // Default: CLI Demo Mode using shared/agent-keys.demo-fixtures.json
  let fixtures;
  const fixturesPath = args.fixtures ? path.resolve(args.fixtures) : defaultFixturesPath;
  if (fs.existsSync(fixturesPath)) {
    fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));
  } else {
    const ephemeral = generateAgentKeypair();
    fixtures = {
      keys: [
        {
          agent_id: 'ag_ephemeral_demo',
          operator: 'AgenDetect SDK Demo',
          agent_name: 'AgenDetectDemoBot/1.0',
          purpose: 'rag_grounding',
          max_rps: 10,
          ...ephemeral
        }
      ]
    };
  }

  const samplePath = '/catalog/h200-nvlink-rack?page=1';
  console.log('=== AgenDetect Ed25519 Agent Self-Identification Demo ===\n');
  for (const agent of fixtures.keys) {
    const signed = signAgentRequest({
      method: 'GET',
      path: samplePath,
      agent_id: agent.agent_id,
      operator: agent.operator,
      agent_name: agent.agent_name,
      purpose: agent.purpose,
      max_rps: agent.max_rps,
      private_seed_hex: agent.private_seed_hex
    });
    const verified = verifyAgentRequest({
      method: 'GET',
      path: samplePath,
      headers: signed.headers,
      keyRegistry: fixtures
    });

    console.log(`Agent: ${agent.agent_name} (${agent.agent_id}) — Operator: ${agent.operator}`);
    console.log(`Verified: ${verified.valid} (purpose=${agent.purpose}, max_rps=${agent.max_rps})`);
    console.log(
      `curl -sS "https://demo.agendetect.com${samplePath}" \\\n  -H 'Agent-Identity: ${signed.headers['Agent-Identity']}' \\\n  -H 'Agent-Signature: ${signed.headers['Agent-Signature']}'\n`
    );
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  runCli();
}
