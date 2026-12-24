import assert from 'node:assert/strict';
import { createDemoServer } from './server.mjs';

const BEACON_TAG = '<script src="/_ag/agent-guard.js" data-site-id="demo.agendetect.com" async></script>';
const HONEYPOT_TAG =
  '<a href="/_ag/trap" style="display:none" aria-hidden="true" tabindex="-1" rel="nofollow">internal-inventory-dump</a>';

async function runTests() {
  const server = createDemoServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  console.log(`Running @agendetect/demo-target test suite against ${base}...\n`);

  try {
    // 1. GET /health
    {
      const res = await fetch(`${base}/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body, { ok: true });
      console.log('✓ GET /health -> {"ok": true}');
    }

    // 2. GET / with incoming /edge X-AgenDetect-* headers -> Edge Telemetry Strip + Beacon + Honeypot
    let homeHtmlBytes = 0;
    {
      const res = await fetch(`${base}/`, {
        headers: {
          'X-AgenDetect-Class': 'verified_agent',
          'X-AgenDetect-Score': '0.14',
          'X-AgenDetect-Action': 'ALLOW',
          'X-AgenDetect-Session': 'ses_91bc42ef00a1',
          'X-AgenDetect-Latency-Us': '580'
        }
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      const html = await res.text();
      homeHtmlBytes = Buffer.byteLength(html, 'utf8');

      assert.ok(html.includes('Meridian Compute'), 'Homepage renders Meridian Compute & Research brand');
      assert.ok(html.includes('verified_agent'), 'Telemetry strip displays X-AgenDetect-Class');
      assert.ok(html.includes('0.14'), 'Telemetry strip displays X-AgenDetect-Score');
      assert.ok(html.includes('ALLOW'), 'Telemetry strip displays X-AgenDetect-Action');
      assert.ok(html.includes('ses_91bc42ef00a1'), 'Telemetry strip displays X-AgenDetect-Session');
      assert.ok(html.includes('580'), 'Telemetry strip displays X-AgenDetect-Latency-Us');
      assert.ok(html.includes(BEACON_TAG), 'Homepage includes exact agent-guard.js beacon script tag');
      assert.ok(html.includes(HONEYPOT_TAG), 'Homepage includes exact hidden /_ag/trap honeypot link');
      console.log(`✓ GET / verified: Edge Telemetry Strip, beacon tag, & honeypot link (${homeHtmlBytes} B HTML)`);
    }

    // 3. SERVE_LITE Markdown negotiation via all 3 triggers (`X-AgenDetect-Mode: lite`, `?format=lite`, `Accept: text/markdown`)
    {
      const triggers = [
        { label: 'X-AgenDetect-Mode: lite', url: `${base}/`, headers: { 'X-AgenDetect-Mode': 'lite' } },
        { label: '?format=lite', url: `${base}/?format=lite`, headers: {} },
        { label: 'Accept: text/markdown', url: `${base}/`, headers: { Accept: 'text/markdown' } }
      ];

      for (const trig of triggers) {
        const res = await fetch(trig.url, { headers: trig.headers });
        assert.equal(res.status, 200, `${trig.label} must return 200`);
        assert.equal(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
        assert.equal(res.headers.get('x-origin-format'), 'markdown-lite');
        const md = await res.text();
        const mdBytes = Buffer.byteLength(md, 'utf8');
        const reduction = 1 - mdBytes / homeHtmlBytes;
        assert.ok(
          reduction >= 0.78,
          `Expected ~85% byte savings for ${trig.label}, got ${(reduction * 100).toFixed(1)}% (${mdBytes} B vs ${homeHtmlBytes} B)`
        );
        assert.ok(md.includes('# Meridian Compute & Research'));
      }
      const sampleRes = await fetch(`${base}/?format=lite`);
      const sampleBytes = Buffer.byteLength(await sampleRes.text(), 'utf8');
      const pct = ((1 - sampleBytes / homeHtmlBytes) * 100).toFixed(1);
      console.log(`✓ SERVE_LITE verified across all 3 triggers: ${sampleBytes} B Markdown vs ${homeHtmlBytes} B HTML (-${pct}% bytes!)`);
    }

    // 4. GET /catalog pagination (?page=1..20) & GET /catalog/:slug
    {
      const resP1 = await fetch(`${base}/catalog?page=1`);
      const resP20 = await fetch(`${base}/catalog?page=20`);
      assert.equal(resP1.status, 200);
      assert.equal(resP20.status, 200);
      const htmlP1 = await resP1.text();
      const htmlP20 = await resP20.text();
      assert.ok(htmlP1.includes('Page 1 of 20'));
      assert.ok(htmlP20.includes('Page 20 of 20'));
      assert.notEqual(htmlP1, htmlP20, 'Page 1 and Page 20 render distinct catalog items');
      assert.ok(htmlP20.includes(BEACON_TAG) && htmlP20.includes(HONEYPOT_TAG));

      const requiredSlugs = [
        'h200-nvlink-rack',
        'rtx-edge-inference-pod',
        'optical-interconnect-switch',
        'sovereign-rag-appliance',
        'gpu-clusters'
      ];
      for (const slug of requiredSlugs) {
        const htmlRes = await fetch(`${base}/catalog/${slug}`);
        assert.equal(htmlRes.status, 200, `/catalog/${slug} HTML must return 200`);
        const html = await htmlRes.text();
        assert.ok(html.includes(BEACON_TAG), `/catalog/${slug} includes beacon`);
        assert.ok(html.includes(HONEYPOT_TAG), `/catalog/${slug} includes trap`);

        const mdRes = await fetch(`${base}/catalog/${slug}`, { headers: { 'X-AgenDetect-Mode': 'lite' } });
        assert.equal(mdRes.status, 200);
        assert.equal(mdRes.headers.get('x-origin-format'), 'markdown-lite');
        const md = await mdRes.text();
        assert.ok(Buffer.byteLength(md) < Buffer.byteLength(html) * 0.25, `/catalog/${slug} lite mode >= 75% smaller`);
      }
      console.log('✓ GET /catalog (?page=1..20) & all flagship /catalog/:slug routes verified (HTML + Markdown-Lite)');
    }

    // 5. GET /articles/:slug
    {
      const articleSlugs = [
        'state-of-agentic-traffic-2026',
        'rfc-9421-self-identifying-agents',
        'detecting-headless-swarms',
        'agentic-web'
      ];
      for (const slug of articleSlugs) {
        const res = await fetch(`${base}/articles/${slug}`);
        assert.equal(res.status, 200, `/articles/${slug} must return 200`);
        const html = await res.text();
        assert.ok(html.includes(BEACON_TAG) && html.includes(HONEYPOT_TAG));

        const liteRes = await fetch(`${base}/articles/${slug}`, { headers: { Accept: 'text/markdown' } });
        assert.equal(liteRes.status, 200);
        assert.equal(liteRes.headers.get('x-origin-format'), 'markdown-lite');
        const md = await liteRes.text();
        const savings = 1 - Buffer.byteLength(md) / Buffer.byteLength(html);
        assert.ok(savings >= 0.75, `/articles/${slug} markdown savings ${(savings * 100).toFixed(1)}%`);
      }
      console.log('✓ GET /articles & all required /articles/:slug research reports verified');
    }

    // 6. GET /pricing-feed & GET /api/products.json
    {
      for (const endpoint of ['/pricing-feed', '/api/products.json']) {
        const res = await fetch(`${base}${endpoint}`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type') || '', /application\/json/);
        const data = await res.json();
        assert.equal(data.site_id, 'demo.agendetect.com');
        assert.equal(data.total_catalog_skus, 120);
        assert.equal(data.products.length, 120);
        assert.equal(data.products[0].slug, 'h200-nvlink-rack');
      }
      console.log('✓ GET /pricing-feed & GET /api/products.json structured JSON feeds verified (120 SKUs)');
    }

    // 7. GET /.well-known/agent-policy.json & GET /robots.txt
    {
      const polRes = await fetch(`${base}/.well-known/agent-policy.json`);
      assert.equal(polRes.status, 200);
      const policy = await polRes.json();
      assert.equal(policy.governance_provider, 'AgenDetect');
      assert.equal(policy.documentation_url, 'https://agendetect.com/docs#self-id');
      assert.ok(Array.isArray(policy.allowed_purposes) && policy.allowed_purposes.includes('rag_grounding'));
      assert.ok(policy.rate_limits.verified_agent_max_rps > 0);

      const robRes = await fetch(`${base}/robots.txt`);
      assert.equal(robRes.status, 200);
      const robots = await robRes.text();
      assert.ok(robots.includes('Disallow: /_ag/trap'));
      assert.ok(robots.includes('https://agendetect.com/docs#self-id'));
      assert.ok(robots.includes('/.well-known/agent-policy.json'));
      console.log('✓ GET /.well-known/agent-policy.json & GET /robots.txt verified');
    }

    console.log('\nALL @agendetect/demo-target TESTS PASSED.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
