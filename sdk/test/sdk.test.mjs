import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import {
  derivePublicKeyFromSeed,
  generateAgentKeypair,
  signAgentRequest,
  verifyAgentRequest
} from '../node/agendetect-signer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sdkRoot = path.resolve(__dirname, '..');
const bundlePath = path.join(sdkRoot, 'dist', 'agent-guard.js');
const pySignerPath = path.join(sdkRoot, 'python', 'agendetect_signer.py');
const fixturesPath = path.resolve(sdkRoot, '../shared/agent-keys.demo-fixtures.json');

function createSimulatedBrowser({
  siteId = 'demo.agendetect.com',
  endpoint = '/_ag/telemetry',
  pathname = '/catalog/h200-nvlink-rack',
  search = '?page=1',
  userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  webdriver = false,
  webglRenderer = 'ANGLE (Apple, Apple M3 Pro, OpenGL 4.1)',
  webglVendor = 'Google Inc. (Apple)',
  languages = ['en-US', 'en'],
  pluginsCount = 5,
  hwConcurrency = 12,
  outerWidth = 1512,
  outerHeight = 945,
  innerWidth = 1512,
  innerHeight = 860,
  screenWidth = 1512,
  screenHeight = 982,
  cdpGlobals = {},
  useBeacon = true
} = {}) {
  const winListeners = new Map();
  const docListeners = new Map();
  const sentPayloads = [];
  const timers = [];
  const storage = new Map();
  let cookieJar = '';
  let nowClock = 48;

  const documentMock = {
    visibilityState: 'visible',
    currentScript: {
      dataset: { siteId, endpoint }
    },
    get cookie() {
      return cookieJar;
    },
    set cookie(val) {
      const pair = String(val).split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const k = pair.slice(0, eq);
        const existing = cookieJar
          .split(';')
          .map((s) => s.trim())
          .filter((s) => s && !s.startsWith(k + '='));
        existing.push(pair);
        cookieJar = existing.join('; ');
      }
    },
    querySelector() {
      return this.currentScript;
    },
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext(kind) {
            if (kind === '2d') {
              return {
                fillStyle: '',
                font: '',
                fillRect() {},
                fillText() {},
                beginPath() {},
                arc() {},
                stroke() {}
              };
            }
            if (kind === 'webgl') {
              const ext = {
                UNMASKED_VENDOR_WEBGL: 0x9245,
                UNMASKED_RENDERER_WEBGL: 0x9246
              };
              return {
                RENDERER: 0x1f01,
                getExtension(name) {
                  if (name === 'WEBGL_debug_renderer_info') return ext;
                  if (name === 'WEBGL_lose_context') return { loseContext() {} };
                  return null;
                },
                getParameter(param) {
                  if (param === 0x9245) return webglVendor;
                  if (param === 0x9246 || param === 0x1f01) return webglRenderer;
                  return '';
                }
              };
            }
            return null;
          },
          toDataURL() {
            return `data:image/png;base64,${Buffer.from(webglRenderer).toString('base64')}`;
          }
        };
      }
      return {};
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  const navigatorMock = {
    userAgent,
    webdriver,
    languages,
    language: languages[0] || '',
    plugins: { length: pluginsCount },
    hardwareConcurrency: hwConcurrency,
    deviceMemory: 16,
    maxTouchPoints: 0,
    platform: 'MacIntel',
    sendBeacon: useBeacon
      ? (url, body) => {
          const text = typeof body === 'string' ? body : body._text;
          sentPayloads.push({ transport: 'beacon', url, data: JSON.parse(text) });
          return true;
        }
      : undefined
  };

  class MockBlob {
    constructor(parts, opts) {
      this._text = parts.join('');
      this.type = opts?.type || '';
    }
  }

  const windowMock = {
    ...cdpGlobals,
    document: documentMock,
    navigator: navigatorMock,
    location: {
      hostname: siteId,
      pathname,
      search
    },
    screen: {
      width: screenWidth,
      height: screenHeight,
      availWidth: screenWidth,
      availHeight: screenHeight - 32,
      colorDepth: 30
    },
    devicePixelRatio: 2,
    outerWidth,
    outerHeight,
    innerWidth,
    innerHeight,
    scrollY: 0,
    pageYOffset: 0,
    sessionStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v))
    },
    performance: {
      now: () => nowClock,
      getEntriesByType: (t) => (t === 'navigation' ? [{ domInteractive: 58.4 }] : [])
    },
    crypto: {
      getRandomValues(arr) {
        const b = crypto.randomBytes(arr.length);
        for (let i = 0; i < arr.length; i++) arr[i] = b[i];
        return arr;
      }
    },
    Blob: MockBlob,
    fetch: async (url, opts) => {
      sentPayloads.push({ transport: 'fetch', url, data: JSON.parse(opts.body), opts });
      return { ok: true, status: 202 };
    },
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    }
  };
  windowMock.window = windowMock;

  const ctx = vm.createContext({
    ...windowMock,
    Math,
    Date,
    Intl,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Uint8Array,
    encodeURIComponent,
    decodeURIComponent
  });

  return {
    ctx,
    windowMock,
    documentMock,
    sentPayloads,
    timers,
    advanceClock(ms) {
      nowClock += ms;
      return nowClock;
    },
    emitWindow(type, event = {}) {
      const fns = winListeners.get(type) || [];
      for (const fn of fns) fn(event);
    },
    emitDocument(type, event = {}) {
      const fns = docListeners.get(type) || [];
      for (const fn of fns) fn(event);
    }
  };
}

console.log('Running @agendetect/sdk test suite...\n');

// ---------------------------------------------------------------------------
// 1. Bundle existence & < 8192 byte gzipped budget check
// ---------------------------------------------------------------------------
assert.ok(fs.existsSync(bundlePath), 'dist/agent-guard.js must exist');
const bundleCode = fs.readFileSync(bundlePath, 'utf8');
const rawSize = Buffer.byteLength(bundleCode, 'utf8');
const gzipSize = zlib.gzipSync(Buffer.from(bundleCode, 'utf8'), { level: 9 }).byteLength;

assert.ok(gzipSize < 8192, `Expected gzipped bundle < 8192 bytes, got ${gzipSize}`);
assert.ok(gzipSize < 4096, `Expected gzipped bundle < 4096 bytes target, got ${gzipSize}`);
console.log(`✓ Bundle size verified: ${rawSize} B raw, ${gzipSize} B gzipped (< 4 KB target & < 8 KB hard cap)`);

// ---------------------------------------------------------------------------
// 2. Human Browser Telemetry Simulation & Shannon Entropy Verification
// ---------------------------------------------------------------------------
const humanSim = createSimulatedBrowser();
vm.runInContext(bundleCode, humanSim.ctx, { filename: 'agent-guard.js' });

const ag = humanSim.ctx.window.__agentGuard;
assert.ok(ag, 'window.__agentGuard must be exposed');
assert.match(ag.getSessionId(), /^ses_[0-9a-f]{12}$/, 'session_id must match ses_<12hex>');
assert.match(ag.getDeviceFp(), /^dev_[0-9a-f]{12}$/, 'device_fp must match dev_<12hex>');
assert.ok(humanSim.documentMock.cookie.includes(`_ag_sid=${ag.getSessionId()}`), '_ag_sid cookie persisted');
assert.ok(humanSim.documentMock.cookie.includes('_ag_clearance='), '_ag_clearance cookie set for clean browser');

// Determinism check: second browser with identical hardware traits produces identical device_fp
const humanSim2 = createSimulatedBrowser();
vm.runInContext(bundleCode, humanSim2.ctx, { filename: 'agent-guard.js' });
assert.equal(ag.getDeviceFp(), humanSim2.ctx.window.__agentGuard.getDeviceFp(), 'device_fp must be deterministic');

let updateCallbacks = 0;
const unsub = ag.onUpdate((signals, payload) => {
  updateCallbacks++;
  assert.equal(typeof signals.pointer_entropy, 'number');
  assert.equal(payload.site_id, 'demo.agendetect.com');
});

// Trigger initial 600ms environment flush
assert.equal(humanSim.timers.length, 1);
assert.equal(humanSim.timers[0].ms, 600);
humanSim.timers[0].fn();
assert.equal(humanSim.sentPayloads.length, 1, '600ms initial flush sent');

// Simulate 28 natural curved human mouse movements (accelerating & curving S-arc)
let hx = 120;
let hy = 180;
for (let step = 0; step < 28; step++) {
  const dt = 12 + (step % 5) * 4;
  const t = humanSim.advanceClock(dt);
  const progress = step / 27;
  const speedScale = Math.sin(progress * Math.PI) * 2.4 + 0.25;
  const curveAngle = 0.45 * Math.sin(step * 0.42) + 0.12 * Math.cos(step * 0.9);
  hx += Math.cos(curveAngle) * speedScale * dt;
  hy += Math.sin(curveAngle) * speedScale * dt;
  humanSim.emitWindow('pointermove', { clientX: hx, clientY: hy, timeStamp: t });
}

// Simulate natural inertial human scroll events with decaying delta & varied cadence
const scrollSteps = [
  [14, 8],
  [16, 28],
  [22, 65],
  [38, 155],
  [55, 92],
  [95, 34],
  [120, 9]
];
for (const [dt, dy] of scrollSteps) {
  humanSim.advanceClock(dt);
  humanSim.windowMock.scrollY += dy;
  humanSim.emitWindow('scroll');
}

// Simulate natural human typing cadence (varied intervals, no key characters inspected)
for (const dt of [118, 74, 162, 93, 210]) {
  humanSim.advanceClock(dt);
  humanSim.emitWindow('keydown', {});
}

const humanSignals = ag.getSignals();
assert.ok(
  humanSignals.pointer_entropy >= 2.0 && humanSignals.pointer_entropy <= 4.8,
  `Expected human pointer_entropy in [2.0, 4.8], got ${humanSignals.pointer_entropy}`
);
assert.equal(humanSignals.pointer_events, 28);
assert.ok(humanSignals.scroll_entropy >= 1.2, `Expected human scroll_entropy >= 1.2, got ${humanSignals.scroll_entropy}`);
assert.equal(humanSignals.scroll_events, 7);
assert.equal(humanSignals.keypress_cadence, true, 'Human typing cadence detected without key capture');
assert.equal(humanSignals.webdriver, false);
assert.equal(humanSignals.cdp_artifacts, false);
assert.equal(humanSignals.headless_ua, false);
assert.equal(humanSignals.software_gl, false);
assert.equal(humanSignals.screen_match, true);
assert.equal(humanSignals.dom_hydration_ms, 58);
assert.ok(updateCallbacks > 20, 'onUpdate listener notified on pointer/scroll/keydown updates');
assert.ok(humanSim.sentPayloads.length >= 2, 'Interaction auto-flush triggered once pointer_events >= 12');

// Verify identify() + visibilitychange hidden flush + CONTRACTS.md Section 3 schema
ag.identify({
  token: 'tok_demo_123',
  agentId: 'ag_anthropic_research',
  operator: 'Anthropic',
  purpose: 'user_delegated_browsing'
});
humanSim.documentMock.visibilityState = 'hidden';
humanSim.emitDocument('visibilitychange');
unsub();

const latestPayload = humanSim.sentPayloads[humanSim.sentPayloads.length - 1].data;
assert.deepEqual(
  Object.keys(latestPayload).sort(),
  ['device_fp', 'path', 'self_id', 'session_id', 'signals', 'site_id', 'ts'],
  'Top-level telemetry keys must match CONTRACTS.md Section 3'
);
assert.deepEqual(
  Object.keys(latestPayload.signals).sort(),
  [
    'cdp_artifacts',
    'dom_hydration_ms',
    'headless_ua',
    'hw_concurrency',
    'keypress_cadence',
    'languages_count',
    'plugins_count',
    'pointer_entropy',
    'pointer_events',
    'screen_match',
    'scroll_entropy',
    'scroll_events',
    'software_gl',
    'webdriver',
    'webgl_renderer'
  ],
  'Signal keys must match CONTRACTS.md Section 3'
);
assert.equal(latestPayload.path, '/catalog/h200-nvlink-rack?page=1');
assert.equal(latestPayload.self_id.agent_id, 'ag_anthropic_research');
console.log(
  `✓ Human browser simulation verified: pointer_entropy=${humanSignals.pointer_entropy} bits, scroll_entropy=${humanSignals.scroll_entropy} bits`
);

// ---------------------------------------------------------------------------
// 3. Headless Stealth Bot Simulation (Linear Pointer Jumps + Fetch Fallback)
// ---------------------------------------------------------------------------
const botSim = createSimulatedBrowser({
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/128.0.0.0 Safari/537.36',
  webdriver: true,
  webglRenderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
  languages: [],
  pluginsCount: 0,
  outerWidth: 0,
  outerHeight: 0,
  cdpGlobals: { cdc_adoQpoasnfa76pfcZLmcfl_Array: true, __playwright: true },
  useBeacon: false
});
vm.runInContext(bundleCode, botSim.ctx, { filename: 'agent-guard.js' });

// Bot moves pointer in exact linear interpolated jumps from (10, 10) -> (310, 160)
for (let step = 0; step < 15; step++) {
  const t = botSim.advanceClock(20);
  botSim.emitWindow('pointermove', { clientX: 10 + step * 20, clientY: 10 + step * 10, timeStamp: t });
}

const botSignals = botSim.ctx.window.__agentGuard.getSignals();
assert.ok(botSignals.pointer_entropy < 0.5, `Expected linear bot pointer_entropy < 0.5, got ${botSignals.pointer_entropy}`);
assert.equal(botSignals.webdriver, true);
assert.equal(botSignals.cdp_artifacts, true);
assert.equal(botSignals.headless_ua, true);
assert.equal(botSignals.software_gl, true);
assert.equal(botSignals.languages_count, 0);
assert.equal(botSignals.screen_match, false);
assert.equal(botSim.sentPayloads[0].transport, 'fetch', 'Fallback to fetch(..., { keepalive: true }) works');
assert.equal(botSim.sentPayloads[0].opts.keepalive, true);
console.log(`✓ Headless bot simulation verified: pointer_entropy=${botSignals.pointer_entropy} bits, headless flags=true`);

// ---------------------------------------------------------------------------
// 4. Node & Python Reference Signers — All 3 Demo Fixture Agents
// ---------------------------------------------------------------------------
const fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));
assert.equal(fixtures.keys.length, 3, 'Expected 3 demo agents in agent-keys.demo-fixtures.json');

for (const agent of fixtures.keys) {
  // Verify seed -> public key derivation matches fixture
  const derived = derivePublicKeyFromSeed(agent.private_seed_hex);
  assert.equal(derived.public_key_hex, agent.public_key_hex, `${agent.agent_id} public_key_hex mismatch`);
  assert.equal(derived.public_key_b64url, agent.public_key_b64url, `${agent.agent_id} public_key_b64url mismatch`);

  // Sign with Node & verify with Node
  const fixedTs = Math.floor(Date.now() / 1000);
  const signedNode = signAgentRequest({
    method: 'GET',
    url: 'https://demo.agendetect.com/catalog/gpu-clusters?page=1',
    agent_id: agent.agent_id,
    operator: agent.operator,
    agent_name: agent.agent_name,
    purpose: agent.purpose,
    max_rps: agent.max_rps,
    private_seed_hex: agent.private_seed_hex,
    ts: fixedTs,
    nonce: 'a1b2c3d4'
  });

  assert.ok(!signedNode.headers['Agent-Identity'].includes('='), 'Agent-Identity must omit = padding');
  assert.ok(!signedNode.headers['Agent-Signature'].includes('='), 'Agent-Signature must omit = padding');

  const verifiedNode = verifyAgentRequest({
    method: 'GET',
    path: '/catalog/gpu-clusters?page=1',
    headers: signedNode.headers,
    keyRegistry: fixtures,
    nowUnix: fixedTs + 12
  });
  assert.equal(verifiedNode.valid, true, `Node verification failed for ${agent.agent_id}: ${verifiedNode.error}`);
  assert.equal(verifiedNode.identity.agent_id, agent.agent_id);

  // Tamper checks (method, path, replay window)
  const badPath = verifyAgentRequest({
    method: 'GET',
    path: '/catalog/gpu-clusters?page=2',
    headers: signedNode.headers,
    keyRegistry: fixtures,
    nowUnix: fixedTs
  });
  assert.equal(badPath.valid, false);
  assert.equal(badPath.error, 'signature_verification_failed');

  const expired = verifyAgentRequest({
    method: 'GET',
    path: '/catalog/gpu-clusters?page=1',
    headers: signedNode.headers,
    keyRegistry: fixtures,
    nowUnix: fixedTs + 305
  });
  assert.equal(expired.valid, false);
  assert.equal(expired.error, 'timestamp_outside_replay_window');

  // Cross-verify: Sign with Python -> Verify with Node, AND verify exact byte-for-byte signature parity!
  const pyOut = execFileSync(
    'python3',
    [
      pySignerPath,
      '--sign-json',
      JSON.stringify({
        method: 'GET',
        path: '/catalog/gpu-clusters?page=1',
        agent_id: agent.agent_id,
        operator: agent.operator,
        agent_name: agent.agent_name,
        purpose: agent.purpose,
        max_rps: agent.max_rps,
        private_seed_hex: agent.private_seed_hex,
        ts: fixedTs,
        nonce: 'a1b2c3d4'
      })
    ],
    { encoding: 'utf8' }
  );
  const signedPy = JSON.parse(pyOut);
  assert.equal(
    signedPy.headers['Agent-Identity'],
    signedNode.headers['Agent-Identity'],
    `Python vs Node Agent-Identity parity for ${agent.agent_id}`
  );
  assert.equal(
    signedPy.headers['Agent-Signature'],
    signedNode.headers['Agent-Signature'],
    `Python vs Node Ed25519 Agent-Signature parity for ${agent.agent_id}`
  );

  // Verify Node-signed headers inside Python verifier
  const pyVerifyOut = execFileSync(
    'python3',
    [
      pySignerPath,
      '--verify-json',
      JSON.stringify({
        method: 'GET',
        path: '/catalog/gpu-clusters?page=1',
        headers: signedNode.headers,
        key_registry: fixtures,
        now_unix: fixedTs + 5
      })
    ],
    { encoding: 'utf8' }
  );
  const verifiedPy = JSON.parse(pyVerifyOut);
  assert.equal(verifiedPy.valid, true, `Python verification failed for ${agent.agent_id}`);
}

// Ephemeral keypair generation smoke check
const freshKey = generateAgentKeypair();
const freshSig = signAgentRequest({
  method: 'POST',
  path: '/api/v1/evaluate',
  agent_id: 'ag_fresh_test',
  operator: 'SDK Unit Test',
  private_seed_b64url: freshKey.private_seed_b64url
});
const freshVer = verifyAgentRequest({
  method: 'POST',
  path: '/api/v1/evaluate',
  headers: freshSig.headers,
  publicKeyB64Url: freshKey.public_key_b64url
});
assert.equal(freshVer.valid, true);

console.log('✓ Node & Python Ed25519 signers verified across all 3 demo agents (byte-for-byte signature parity!)');
console.log('\nALL @agendetect/sdk TESTS PASSED.');
