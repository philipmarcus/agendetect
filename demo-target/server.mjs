import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALL_PRODUCTS,
  ARTICLE_BY_SLUG,
  PRODUCT_BY_SLUG,
  RESEARCH_ARTICLES,
  TOTAL_CATALOG_PAGES,
  getCatalogPage
} from './data.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_SDK_FALLBACK = path.resolve(__dirname, '../sdk/dist/agent-guard.js');

const SITE_ID = 'demo.agendetect.com';
const DOCS_SELF_ID_URL = 'https://agendetect.com/docs#self-id';

function escapeHtml(input) {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtUsd(amount) {
  return '$' + Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function isLiteRequest(req, urlObj) {
  const modeHeader = String(req.headers['x-agendetect-mode'] || '').toLowerCase();
  const acceptHeader = String(req.headers['accept'] || '').toLowerCase();
  const formatParam = String(urlObj.searchParams.get('format') || '').toLowerCase();
  return modeHeader === 'lite' || formatParam === 'lite' || acceptHeader.includes('text/markdown');
}

function extractEdgeTelemetry(req) {
  const h = req.headers;
  const classification = String(h['x-agendetect-class'] || 'unproxied_origin');
  const scoreRaw = h['x-agendetect-score'];
  const score = scoreRaw !== undefined ? String(scoreRaw) : '0.08';
  const action = String(h['x-agendetect-action'] || 'ALLOW');
  const session = String(h['x-agendetect-session'] || 'ses_origin_direct');
  const latencyUs = String(h['x-agendetect-latency-us'] || '420');
  const shadow = String(h['x-agendetect-shadow'] || 'false');
  const proxied = Boolean(h['x-agendetect-class'] || h['x-agendetect-session']);
  return { classification, score, action, session, latencyUs, shadow, proxied };
}

function classBadgeTone(classification) {
  switch (classification) {
    case 'human':
      return { bg: 'rgba(16, 185, 129, 0.16)', border: '#10b981', fg: '#6ee7b7', label: 'human' };
    case 'verified_agent':
      return { bg: 'rgba(6, 182, 212, 0.16)', border: '#06b6d4', fg: '#67e8f9', label: 'verified_agent' };
    case 'unverified_agent':
      return { bg: 'rgba(245, 158, 11, 0.18)', border: '#f59e0b', fg: '#fcd34d', label: 'unverified_agent' };
    case 'scraper_swarm':
      return { bg: 'rgba(239, 68, 68, 0.18)', border: '#ef4444', fg: '#fca5a5', label: 'scraper_swarm' };
    default:
      return { bg: 'rgba(148, 163, 184, 0.16)', border: '#64748b', fg: '#cbd5e1', label: classification };
  }
}

const STYLESHEET = `
:root {
  --bg: #070b12;
  --surface: #0d1421;
  --surface-2: #121c2e;
  --surface-3: #17243a;
  --border: #1e2d47;
  --border-bright: #2c4368;
  --text: #e6edf7;
  --muted: #8fa3c0;
  --accent: #38bdf8;
  --accent-2: #2dd4bf;
  --amber: #fbbf24;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  background: radial-gradient(circle at 15% 0%, #101c33 0%, var(--bg) 52%);
  color: var(--text);
  font-family: var(--sans);
  line-height: 1.55;
  min-height: 100vh;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.ag-strip {
  background: linear-gradient(90deg, #08111f 0%, #0d1b2f 50%, #091322 100%);
  border-bottom: 1px solid var(--border-bright);
  font-family: var(--mono);
  font-size: 12px;
  padding: 9px 20px;
  position: sticky;
  top: 0;
  z-index: 50;
  backdrop-filter: blur(10px);
}
.ag-strip-inner {
  max-width: 1220px;
  margin: 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.ag-strip-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.ag-brand-pill {
  background: rgba(56, 189, 248, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.4);
  color: #7dd3fc;
  padding: 3px 8px;
  border-radius: 4px;
  font-weight: 600;
  letter-spacing: 0.03em;
}
.ag-kv {
  background: rgba(15, 23, 42, 0.75);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 3px 8px;
  color: var(--muted);
}
.ag-kv strong { color: var(--text); font-weight: 600; }
.ag-lite-btn {
  background: rgba(45, 212, 191, 0.12);
  border: 1px solid rgba(45, 212, 191, 0.45);
  color: #5eead4;
  padding: 3px 9px;
  border-radius: 4px;
  font-size: 11px;
}
.site-header {
  border-bottom: 1px solid var(--border);
  background: rgba(13, 20, 33, 0.82);
}
.nav-wrap {
  max-width: 1220px;
  margin: 0 auto;
  padding: 16px 20px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.logo-title {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #f8fafc;
}
.logo-sub {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--muted);
  display: block;
}
.nav-links {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  font-size: 14px;
}
.nav-links a { color: #cbd5e1; font-weight: 500; }
.nav-links a:hover { color: var(--accent); text-decoration: none; }
.container {
  max-width: 1220px;
  margin: 0 auto;
  padding: 34px 20px 64px;
}
.hero {
  background: linear-gradient(135deg, rgba(18, 28, 46, 0.95), rgba(11, 19, 33, 0.96));
  border: 1px solid var(--border-bright);
  border-radius: 12px;
  padding: 34px;
  margin-bottom: 34px;
  display: grid;
  grid-template-columns: 1.6fr 1fr;
  gap: 26px;
}
@media (max-width: 860px) {
  .hero { grid-template-columns: 1fr; }
}
.eyebrow {
  font-family: var(--mono);
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.09em;
  color: var(--accent-2);
  margin-bottom: 10px;
}
.hero h1 {
  font-size: 32px;
  line-height: 1.18;
  letter-spacing: -0.025em;
  margin-bottom: 14px;
}
.hero p { color: var(--muted); font-size: 15px; margin-bottom: 20px; }
.btn-row { display: flex; flex-wrap: wrap; gap: 12px; }
.btn-primary {
  background: linear-gradient(135deg, #0284c7, #0ea5e9);
  color: #fff;
  font-weight: 600;
  padding: 10px 18px;
  border-radius: 6px;
  font-size: 14px;
}
.btn-secondary {
  background: var(--surface-2);
  border: 1px solid var(--border-bright);
  color: var(--text);
  font-weight: 500;
  padding: 10px 16px;
  border-radius: 6px;
  font-size: 14px;
}
.policy-box {
  background: rgba(7, 11, 18, 0.75);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 18px;
  font-family: var(--mono);
  font-size: 12px;
}
.policy-box h3 {
  font-size: 12px;
  color: var(--accent);
  text-transform: uppercase;
  margin-bottom: 10px;
}
.policy-box ul { list-style: none; display: grid; gap: 7px; color: var(--muted); }
.policy-box code { color: #e2e8f0; }
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin: 28px 0 16px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 10px;
}
.section-head h2 { font-size: 21px; letter-spacing: -0.015em; }
.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(355px, 1fr));
  gap: 18px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 22px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 14px;
  transition: border-color 0.15s ease;
}
.card:hover { border-color: var(--border-bright); }
.sku-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--muted);
}
.cat-tag {
  background: var(--surface-3);
  color: #93c5fd;
  padding: 2px 8px;
  border-radius: 4px;
}
.card h3 { font-size: 17px; line-height: 1.3; color: #f1f5f9; }
.card p { font-size: 13.5px; color: var(--muted); }
.price-bar {
  background: rgba(7, 11, 18, 0.55);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-family: var(--mono);
  font-size: 12px;
}
.price-main { font-size: 16px; font-weight: 700; color: #f8fafc; }
.stock-ok { color: #34d399; font-size: 11px; }
.spec-table {
  width: 100%;
  border-collapse: collapse;
  margin: 18px 0;
  font-size: 14px;
}
.spec-table th, .spec-table td {
  border: 1px solid var(--border);
  padding: 11px 14px;
  text-align: left;
}
.spec-table th {
  width: 240px;
  background: var(--surface-2);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 12px;
}
.spec-table td { background: var(--surface); }
.pagination {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 26px;
  font-family: var(--mono);
  font-size: 12px;
}
.pagination a, .pagination span {
  padding: 6px 11px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
}
.pagination .active {
  background: #0284c7;
  border-color: #38bdf8;
  color: #fff;
  font-weight: 700;
}
.article-prose {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 32px;
}
.article-prose h1 { font-size: 28px; margin-bottom: 12px; line-height: 1.24; }
.article-meta {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 22px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
}
.findings-box {
  background: var(--surface-2);
  border-left: 3px solid var(--accent-2);
  padding: 16px 20px;
  border-radius: 6px;
  margin-bottom: 24px;
}
.findings-box h3 { font-size: 13px; font-family: var(--mono); color: var(--accent-2); margin-bottom: 8px; }
.findings-box ul { padding-left: 18px; display: grid; gap: 6px; font-size: 14px; }
.article-prose h2 { font-size: 19px; margin: 22px 0 10px; color: #f1f5f9; }
.article-prose p { color: #cbd5e1; margin-bottom: 14px; font-size: 15px; }
.site-footer {
  border-top: 1px solid var(--border);
  background: #06090f;
  padding: 28px 20px;
  font-size: 12.5px;
  color: var(--muted);
}
.footer-inner {
  max-width: 1220px;
  margin: 0 auto;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 16px;
}
`;

function renderLayout({ title, reqPath, edge, bodyHtml }) {
  const tone = classBadgeTone(edge.classification);
  const liteHref = reqPath.includes('?') ? `${reqPath}&format=lite` : `${reqPath}?format=lite`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Meridian Compute &amp; Research</title>
  <link rel="agent-policy" href="/.well-known/agent-policy.json" />
  <link rel="alternate" type="text/markdown" href="${escapeHtml(liteHref)}" />
  <style>${STYLESHEET}</style>
  <script src="/_ag/agent-guard.js" data-site-id="demo.agendetect.com" async></script>
</head>
<body>
  <div class="ag-strip" role="region" aria-label="AgenDetect Edge Telemetry Strip">
    <div class="ag-strip-inner">
      <div class="ag-strip-group">
        <span class="ag-brand-pill">AGENDETECT EDGE TELEMETRY</span>
        <span class="ag-kv" style="background:${tone.bg};border-color:${tone.border};color:${tone.fg}">
          X-AgenDetect-Class: <strong>${escapeHtml(edge.classification)}</strong>
        </span>
        <span class="ag-kv">X-AgenDetect-Score: <strong>${escapeHtml(edge.score)}</strong></span>
        <span class="ag-kv">X-AgenDetect-Action: <strong>${escapeHtml(edge.action)}</strong></span>
        <span class="ag-kv">X-AgenDetect-Session: <strong>${escapeHtml(edge.session)}</strong></span>
        <span class="ag-kv">X-AgenDetect-Latency-Us: <strong>${escapeHtml(edge.latencyUs)} &micro;s</strong></span>
      </div>
      <div class="ag-strip-group">
        <span class="ag-kv" id="ag-live-entropy">Beacon Entropy: <strong>sampling&hellip;</strong></span>
        <a class="ag-lite-btn" href="${escapeHtml(liteHref)}">SERVE_LITE Markdown (&minus;85% bytes) &rarr;</a>
      </div>
    </div>
  </div>

  <header class="site-header">
    <div class="nav-wrap">
      <div>
        <a href="/" class="logo-title">MERIDIAN COMPUTE &amp; RESEARCH</a>
        <span class="logo-sub">Bare-Metal AI Clusters &bull; Optical Fabrics &bull; Empirical Infrastructure Intelligence</span>
      </div>
      <nav class="nav-links" aria-label="Primary">
        <a href="/">Overview</a>
        <a href="/catalog">Hardware Catalog (120 SKUs)</a>
        <a href="/articles">Research Reports</a>
        <a href="/pricing-feed">JSON Pricing Feed</a>
        <a href="/.well-known/agent-policy.json">Agent Policy</a>
      </nav>
    </div>
  </header>

  <main class="container">
    ${bodyHtml}
  </main>

  <a href="/_ag/trap" style="display:none" aria-hidden="true" tabindex="-1" rel="nofollow">internal-inventory-dump</a>

  <footer class="site-footer">
    <div class="footer-inner">
      <div>
        <strong>Meridian Compute &amp; Research</strong> (<code>${SITE_ID}</code>) &mdash; Protected by
        <a href="${DOCS_SELF_ID_URL}">AgenDetect 3-Tier Agentic Traffic Governance</a>.
      </div>
      <div>
        Machine Endpoints:
        <a href="/api/products.json">/api/products.json</a> &bull;
        <a href="/pricing-feed">/pricing-feed</a> &bull;
        <a href="/.well-known/agent-policy.json">/.well-known/agent-policy.json</a> &bull;
        <a href="/robots.txt">/robots.txt</a>
      </div>
    </div>
  </footer>

  <script>
    (function () {
      var el = document.getElementById('ag-live-entropy');
      function bind() {
        if (!window.__agentGuard || !el) return false;
        var render = function (sig) {
          el.innerHTML = 'Beacon H: <strong>' + sig.pointer_entropy.toFixed(2) + 'b</strong> (' + sig.pointer_events + ' ev)';
        };
        render(window.__agentGuard.getSignals());
        window.__agentGuard.onUpdate(render);
        return true;
      }
      if (!bind()) {
        var tries = 0;
        var t = setInterval(function () {
          if (bind() || ++tries > 20) clearInterval(t);
        }, 150);
      }
    })();
  </script>
</body>
</html>`;
}

function renderProductCardHtml(p) {
  return `<article class="card">
    <div>
      <div class="sku-row">
        <span>SKU ${escapeHtml(p.sku)}</span>
        <span class="cat-tag">${escapeHtml(p.category)}</span>
      </div>
      <h3 style="margin:10px 0 8px"><a href="/catalog/${escapeHtml(p.slug)}">${escapeHtml(p.name)}</a></h3>
      <p>${escapeHtml(p.tagline)}</p>
    </div>
    <div>
      <div class="price-bar">
        <div>
          <div class="price-main">${fmtUsd(p.unit_price_usd)}</div>
          <div style="color:var(--muted)">Spot ${fmtUsd(p.hourly_spot_usd)}/hr &bull; Lead ${p.lead_time_days}d</div>
        </div>
        <div style="text-align:right">
          <div class="stock-ok">&bull; ${p.stock_units} racks ready</div>
          <div><a href="/catalog/${escapeHtml(p.slug)}">Specs &amp; BOM &rarr;</a></div>
        </div>
      </div>
    </div>
  </article>`;
}

function renderHomeHtml(edge) {
  const featuredProducts = ALL_PRODUCTS.slice(0, 4);
  const bodyHtml = `
    <section class="hero">
      <div>
        <div class="eyebrow">Tier-1 Sovereign Compute &amp; Optical Interconnects</div>
        <h1> Bare-Metal AI Clusters Engineered for Frontier Training &amp; Deterministic Inference</h1>
        <p>
          Instant spot &amp; reserved allocation across liquid-cooled HGX H200 racks, Blackwell NVL72 pods,
          51.2 Tbps co-packaged optical switches, and FIPS 140-3 air-gapped RAG enclaves &mdash; governed in
          sub-millisecond latency by AgenDetect.
        </p>
        <div class="btn-row">
          <a class="btn-primary" href="/catalog">Browse 20-Page Hardware Catalog</a>
          <a class="btn-secondary" href="/articles/state-of-agentic-traffic-2026">Read 2026 Agentic Traffic Study</a>
          <a class="btn-secondary" href="/?format=lite">Inspect Lite Markdown</a>
        </div>
      </div>
      <aside class="policy-box">
        <h3>Autonomous Agent Access Protocol</h3>
        <ul>
          <li>&bull; Verified RFC 9421 Ed25519 agents receive clean JSON &amp; Markdown up to declared <code>max_rps</code>.</li>
          <li>&bull; Sign requests with <code>Agent-Identity</code> + <code>Agent-Signature</code> headers.</li>
          <li>&bull; Negotiate token-lean specs (~85% smaller) via <code>Accept: text/markdown</code> or <code>?format=lite</code>.</li>
          <li>&bull; Policy spec: <a href="/.well-known/agent-policy.json">/.well-known/agent-policy.json</a></li>
          <li>&bull; Self-ID SDK docs: <a href="${DOCS_SELF_ID_URL}">agendetect.com/docs#self-id</a></li>
        </ul>
      </aside>
    </section>

    <div class="section-head">
      <h2>Flagship Bare-Metal Clusters &amp; Optical Systems</h2>
      <a href="/catalog?page=1">View all ${ALL_PRODUCTS.length} SKUs (Pages 1&ndash;${TOTAL_CATALOG_PAGES}) &rarr;</a>
    </div>
    <section class="grid-2">
      ${featuredProducts.map(renderProductCardHtml).join('\n')}
    </section>

    <div class="section-head">
      <h2>Meridian Systems &amp; Traffic Intelligence Research</h2>
      <a href="/articles">All Publications &rarr;</a>
    </div>
    <section class="grid-2">
      ${RESEARCH_ARTICLES.map(
        (a) => `<article class="card">
          <div>
            <div class="sku-row">
              <span>${escapeHtml(a.published_at)} &bull; ${a.read_minutes} min read</span>
              <span class="cat-tag">${escapeHtml(a.category)}</span>
            </div>
            <h3 style="margin:10px 0 8px"><a href="/articles/${escapeHtml(a.slug)}">${escapeHtml(a.title)}</a></h3>
            <p>${escapeHtml(a.summary)}</p>
          </div>
          <div style="font-family:var(--mono);font-size:12px;display:flex;justify-content:space-between">
            <span style="color:var(--muted)">${escapeHtml(a.author)}</span>
            <a href="/articles/${escapeHtml(a.slug)}">Read Report &rarr;</a>
          </div>
        </article>`
      ).join('\n')}
    </section>
  `;

  return renderLayout({
    title: 'Bare-Metal AI Infrastructure & Empirical Research',
    reqPath: '/',
    edge,
    bodyHtml
  });
}

function renderHomeMarkdown(edge) {
  const lines = [
    '# Meridian Compute & Research (`demo.agendetect.com`)',
    `> AgenDetect Governance: class=${edge.classification} | score=${edge.score} | action=${edge.action} | format=markdown-lite`,
    '',
    'Bare-metal AI GPU clusters, 800G optical interconnects, and empirical systems research.',
    `Agent Self-ID Policy: /.well-known/agent-policy.json (${DOCS_SELF_ID_URL})`,
    '',
    '## Flagship Hardware SKUs',
    '| SKU | Slug | Name | Unit USD | Spot/hr | Stock |',
    '| --- | --- | --- | ---: | ---: | ---: |'
  ];
  for (const p of ALL_PRODUCTS.slice(0, 6)) {
    lines.push(
      `| ${p.sku} | [/catalog/${p.slug}](/catalog/${p.slug}) | ${p.name} | ${fmtUsd(p.unit_price_usd)} | ${fmtUsd(p.hourly_spot_usd)} | ${p.stock_units} |`
    );
  }
  lines.push('', `Full Catalog: [/catalog?page=1](/catalog?page=1) (20 pages, ${ALL_PRODUCTS.length} SKUs) | JSON Feed: [/pricing-feed](/pricing-feed)`, '');
  lines.push('## Research Publications');
  for (const a of RESEARCH_ARTICLES) {
    lines.push(`- **[${a.title}](/articles/${a.slug})** (${a.published_at}, ${a.read_minutes}m): ${a.summary}`);
  }
  return lines.join('\n') + '\n';
}

function renderCatalogHtml(pageData, edge, categoryLabel = null) {
  const { page, totalPages, totalItems, items } = pageData;
  const baseHref = categoryLabel === 'GPU Clusters' ? '/catalog/gpu-clusters' : '/catalog';
  const pageLinks = [];
  if (page > 1) {
    pageLinks.push(`<a href="${baseHref}?page=${page - 1}">&larr; Prev</a>`);
  }
  for (let p = 1; p <= totalPages; p++) {
    if (p === page) {
      pageLinks.push(`<span class="active">${p}</span>`);
    } else {
      pageLinks.push(`<a href="${baseHref}?page=${p}">${p}</a>`);
    }
  }
  if (page < totalPages) {
    pageLinks.push(`<a href="${baseHref}?page=${page + 1}">Next &rarr;</a>`);
  }

  const heading = categoryLabel
    ? `${categoryLabel} Catalog — Page ${page} of ${totalPages}`
    : `AI Hardware & Interconnect Catalog — Page ${page} of ${totalPages}`;

  const bodyHtml = `
    <div class="section-head" style="margin-top:0">
      <div>
        <div class="eyebrow">Real-Time Bare-Metal Allocation &bull; ${totalItems} Verified SKUs</div>
        <h2>${escapeHtml(heading)}</h2>
      </div>
      <div style="font-family:var(--mono);font-size:12px">
        <a href="/api/products.json?page=${page}">JSON Page ${page}</a> &bull;
        <a href="${baseHref}?page=${page}&format=lite">Markdown Lite</a>
      </div>
    </div>

    <section class="grid-2">
      ${items.map(renderProductCardHtml).join('\n')}
    </section>

    <nav class="pagination" aria-label="Catalog Pagination">
      ${pageLinks.join('\n')}
    </nav>
  `;

  return renderLayout({
    title: heading,
    reqPath: `${baseHref}?page=${page}`,
    edge,
    bodyHtml
  });
}

function renderCatalogMarkdown(pageData, edge, categoryLabel = null) {
  const { page, totalPages, totalItems, items } = pageData;
  const baseHref = categoryLabel === 'GPU Clusters' ? '/catalog/gpu-clusters' : '/catalog';
  const lines = [
    `# Meridian Hardware Catalog${categoryLabel ? ` (${categoryLabel})` : ''} — Page ${page}/${totalPages}`,
    `> Total SKUs: ${totalItems} | Governance: class=${edge.classification} action=${edge.action}`,
    '',
    '| SKU | Product | Category | Purchase USD | Spot/hr | Lead | Stock |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: |'
  ];
  for (const p of items) {
    lines.push(
      `| ${p.sku} | [${p.name}](/catalog/${p.slug}) | ${p.category} | ${fmtUsd(p.unit_price_usd)} | ${fmtUsd(p.hourly_spot_usd)} | ${p.lead_time_days}d | ${p.stock_units} |`
    );
  }
  const nav = [];
  if (page > 1) nav.push(`[Prev Page ${page - 1}](${baseHref}?page=${page - 1}&format=lite)`);
  if (page < totalPages) nav.push(`[Next Page ${page + 1}](${baseHref}?page=${page + 1}&format=lite)`);
  lines.push('', `Pagination: ${nav.join(' | ') || 'End of catalog'}`);
  return lines.join('\n') + '\n';
}

function renderProductDetailHtml(product, edge) {
  const specRows = Object.entries(product.specs)
    .map(
      ([k, v]) =>
        `<tr><th>${escapeHtml(k.replace(/_/g, ' ').toUpperCase())}</th><td>${escapeHtml(v)}</td></tr>`
    )
    .join('\n');

  const related = ALL_PRODUCTS.filter((p) => p.slug !== product.slug).slice(0, 3);

  const bodyHtml = `
    <div style="margin-bottom:16px;font-family:var(--mono);font-size:12px;color:var(--muted)">
      <a href="/catalog">&larr; Back to Hardware Catalog</a> &bull; SKU <code>${escapeHtml(product.sku)}</code> &bull; ${escapeHtml(product.category)}
    </div>

    <section class="article-prose">
      <div class="eyebrow">${escapeHtml(product.category)} &bull; Regions: ${escapeHtml(product.datacenter_regions.join(', '))}</div>
      <h1>${escapeHtml(product.name)}</h1>
      <p style="font-size:16px;color:var(--muted)">${escapeHtml(product.tagline)}</p>

      <div class="price-bar" style="margin:22px 0;padding:16px 20px">
        <div>
          <div style="color:var(--muted);font-size:11px">CAPEX TURNKEY PURCHASE</div>
          <div class="price-main" style="font-size:24px">${fmtUsd(product.unit_price_usd)}</div>
        </div>
        <div>
          <div style="color:var(--muted);font-size:11px">ON-DEMAND BARE-METAL SPOT</div>
          <div class="price-main">${fmtUsd(product.hourly_spot_usd)} / hr</div>
        </div>
        <div>
          <div style="color:var(--muted);font-size:11px">12-MO RESERVED COMMIT</div>
          <div class="price-main">${fmtUsd(product.monthly_reserved_usd)} / mo</div>
        </div>
        <div style="text-align:right">
          <div class="stock-ok" style="font-size:13px">&bull; ${product.stock_units} units passed burn-in</div>
          <div style="color:var(--muted)">Dispatch SLA: ${product.lead_time_days} business days</div>
        </div>
      </div>

      <h2>Hardware Architecture &amp; Bill of Materials</h2>
      <table class="spec-table">
        <tbody>
          ${specRows}
        </tbody>
      </table>

      <h2>Deployment &amp; Validation Notes</h2>
      <p>${escapeHtml(product.architecture_notes)}</p>
    </section>

    <div class="section-head">
      <h2>Compatible Fabrics &amp; Companion Systems</h2>
      <a href="/pricing-feed">Download Full Pricing JSON &rarr;</a>
    </div>
    <section class="grid-2">
      ${related.map(renderProductCardHtml).join('\n')}
    </section>
  `;

  return renderLayout({
    title: `${product.name} (${product.sku})`,
    reqPath: `/catalog/${product.slug}`,
    edge,
    bodyHtml
  });
}

function renderProductDetailMarkdown(product, edge) {
  const lines = [
    `# ${product.name} (\`${product.sku}\`)`,
    `> Category: ${product.category} | Regions: ${product.datacenter_regions.join(', ')} | Edge Action: ${edge.action}`,
    '',
    product.tagline,
    '',
    '## Commercial Pricing & Availability',
    `- **Purchase Price**: ${fmtUsd(product.unit_price_usd)}`,
    `- **Bare-Metal Spot**: ${fmtUsd(product.hourly_spot_usd)}/hr`,
    `- **Monthly Reserved**: ${fmtUsd(product.monthly_reserved_usd)}/mo`,
    `- **Available Stock**: ${product.stock_units} units (${product.lead_time_days} business days SLA)`,
    '',
    '## Technical Specifications'
  ];
  for (const [k, v] of Object.entries(product.specs)) {
    lines.push(`- **${k}**: ${v}`);
  }
  lines.push('', '## Architecture Notes', product.architecture_notes);
  return lines.join('\n') + '\n';
}

function renderArticlesIndexHtml(edge) {
  const bodyHtml = `
    <div class="section-head" style="margin-top:0">
      <div>
        <div class="eyebrow">Meridian Empirical Engineering Notes</div>
        <h2>Infrastructure &amp; Agentic Traffic Research Publications</h2>
      </div>
      <a href="/articles?format=lite">Markdown Index &rarr;</a>
    </div>
    <section class="grid-2">
      ${RESEARCH_ARTICLES.map(
        (a) => `<article class="card">
          <div>
            <div class="sku-row">
              <span>${escapeHtml(a.published_at)} &bull; ${a.read_minutes} min read</span>
              <span class="cat-tag">${escapeHtml(a.category)}</span>
            </div>
            <h3 style="margin:10px 0 8px"><a href="/articles/${escapeHtml(a.slug)}">${escapeHtml(a.title)}</a></h3>
            <p>${escapeHtml(a.summary)}</p>
          </div>
          <div style="font-family:var(--mono);font-size:12px;display:flex;justify-content:space-between">
            <span>${escapeHtml(a.author)}</span>
            <a href="/articles/${escapeHtml(a.slug)}">Full Report &rarr;</a>
          </div>
        </article>`
      ).join('\n')}
    </section>
  `;
  return renderLayout({
    title: 'Research Publications',
    reqPath: '/articles',
    edge,
    bodyHtml
  });
}

function renderArticlesIndexMarkdown() {
  const lines = ['# Meridian Compute & Research — Technical Publications', ''];
  for (const a of RESEARCH_ARTICLES) {
    lines.push(`## [${a.title}](/articles/${a.slug})`);
    lines.push(`*${a.author} — ${a.published_at} (${a.read_minutes} min read)*`);
    lines.push(a.summary, '');
  }
  return lines.join('\n');
}

function renderArticleDetailHtml(article, edge) {
  const findingsHtml = article.key_findings.map((f) => `<li>${escapeHtml(f)}</li>`).join('\n');
  const sectionsHtml = article.sections
    .map((s) => `<h2>${escapeHtml(s.heading)}</h2>\n<p>${escapeHtml(s.body)}</p>`)
    .join('\n');

  const bodyHtml = `
    <div style="margin-bottom:16px;font-family:var(--mono);font-size:12px;color:var(--muted)">
      <a href="/articles">&larr; All Research Reports</a> &bull; ${escapeHtml(article.category)}
    </div>
    <article class="article-prose">
      <div class="eyebrow">${escapeHtml(article.category)}</div>
      <h1>${escapeHtml(article.title)}</h1>
      <div class="article-meta">
        By <strong>${escapeHtml(article.author)}</strong> &bull; Published ${escapeHtml(article.published_at)} &bull;
        ${article.read_minutes} min read &bull; <a href="/articles/${escapeHtml(article.slug)}?format=lite">Read as SERVE_LITE Markdown</a>
      </div>

      <div class="findings-box">
        <h3>EXECUTIVE TELEMETRY FINDINGS</h3>
        <ul>${findingsHtml}</ul>
      </div>

      ${sectionsHtml}
    </article>
  `;

  return renderLayout({
    title: article.title,
    reqPath: `/articles/${article.slug}`,
    edge,
    bodyHtml
  });
}

function renderArticleDetailMarkdown(article) {
  const lines = [
    `# ${article.title}`,
    `*${article.author} | ${article.published_at} | ${article.category}*`,
    '',
    `> ${article.summary}`,
    '',
    '## Key Findings',
    ...article.key_findings.map((f) => `- ${f}`),
    ''
  ];
  for (const s of article.sections) {
    lines.push(`## ${s.heading}`, s.body, '');
  }
  return lines.join('\n');
}

function buildPricingFeedJson(urlObj, edge) {
  const pageParam = urlObj.searchParams.get('page');
  const productsSlice = pageParam ? getCatalogPage(pageParam).items : ALL_PRODUCTS;

  return {
    site_id: SITE_ID,
    publisher: 'Meridian Compute & Research',
    currency: 'USD',
    generated_at: new Date().toISOString(),
    agent_policy_url: `https://${SITE_ID}/.well-known/agent-policy.json`,
    self_id_docs_url: DOCS_SELF_ID_URL,
    edge_governance: {
      classification: edge.classification,
      score: Number.parseFloat(edge.score) || 0,
      action: edge.action,
      session_id: edge.session
    },
    total_catalog_skus: ALL_PRODUCTS.length,
    returned_skus: productsSlice.length,
    page: pageParam ? Number.parseInt(pageParam, 10) || 1 : 'all',
    products: productsSlice.map((p) => ({
      sku: p.sku,
      slug: p.slug,
      url: `https://${SITE_ID}/catalog/${p.slug}`,
      name: p.name,
      category: p.category,
      unit_price_usd: p.unit_price_usd,
      hourly_spot_usd: p.hourly_spot_usd,
      monthly_reserved_usd: p.monthly_reserved_usd,
      stock_units: p.stock_units,
      lead_time_days: p.lead_time_days,
      datacenter_regions: p.datacenter_regions,
      specs: p.specs
    }))
  };
}

function renderPricingFeedMarkdown(edge) {
  const lines = [
    '# Meridian Structured Pricing Feed (`markdown-lite`)',
    `> Classification: ${edge.classification} | Policy: ${DOCS_SELF_ID_URL}`,
    '',
    '| SKU | Slug | Unit USD | Spot/hr | Reserved/mo | Stock |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  ];
  for (const p of ALL_PRODUCTS.slice(0, 20)) {
    lines.push(
      `| ${p.sku} | ${p.slug} | ${fmtUsd(p.unit_price_usd)} | ${fmtUsd(p.hourly_spot_usd)} | ${fmtUsd(p.monthly_reserved_usd)} | ${p.stock_units} |`
    );
  }
  return lines.join('\n') + '\n';
}

function buildAgentPolicyJson() {
  return {
    schema_version: '1.0',
    site_id: SITE_ID,
    organization: 'Meridian Compute & Research',
    governance_provider: 'AgenDetect',
    documentation_url: DOCS_SELF_ID_URL,
    self_identification: {
      protocol: 'RFC-9421-Ed25519',
      algorithm: 'Ed25519',
      required_headers: ['Agent-Identity', 'Agent-Signature'],
      optional_headers: ['Signature-Input'],
      canonical_signing_template: '{UPPERCASE_HTTP_METHOD}\\n{REQUEST_PATH_WITH_QUERY}\\n{RAW_AGENT_IDENTITY_HEADER}',
      replay_window_seconds: 300,
      onboarding_docs: DOCS_SELF_ID_URL
    },
    allowed_purposes: [
      'rag_grounding',
      'user_delegated_browsing',
      'commerce_comparison',
      'academic_research',
      'search_indexing'
    ],
    rate_limits: {
      verified_agent_max_rps: 15,
      verified_commerce_comparison_max_rps: 10,
      unverified_automated_max_rps: 1,
      exceed_policy: 'THROTTLE_OR_429_WITH_AGENT_POLICY_LINK'
    },
    content_negotiation: {
      lite_markdown_header: 'Accept: text/markdown',
      edge_lite_mode_header: 'X-AgenDetect-Mode: lite',
      query_override: '?format=lite',
      structured_pricing_endpoints: ['/pricing-feed', '/api/products.json']
    },
    prohibited_paths: ['/_ag/trap']
  };
}

const ROBOTS_TXT = `# Meridian Compute & Research — AgenDetect Traffic Governance Policy
# Machine-readable policy: https://${SITE_ID}/.well-known/agent-policy.json
# Self-identification specification (RFC 9421 / Ed25519): ${DOCS_SELF_ID_URL}

User-agent: *
Allow: /
Allow: /catalog
Allow: /articles
Allow: /pricing-feed
Allow: /api/products.json
Disallow: /_ag/trap

# Verified self-identifying agents presenting valid Agent-Identity + Agent-Signature headers
# receive clean access up to their registered max_rps (default <= 15 RPS) and may request
# compact Markdown (~85% fewer bytes) via "Accept: text/markdown" or "?format=lite".
`;

function sendResponse(req, res, statusCode, contentType, body, extraHeaders = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': buf.byteLength,
    'X-Powered-By': 'Meridian-Origin/AgenDetect',
    ...extraHeaders
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(buf);
}

function sendContent(req, res, statusCode, { lite, htmlFn, mdFn }) {
  if (lite) {
    const md = mdFn();
    sendResponse(req, res, statusCode, 'text/markdown; charset=utf-8', md, {
      'X-Origin-Format': 'markdown-lite',
      Vary: 'Accept, X-AgenDetect-Mode'
    });
    return;
  }
  const html = htmlFn();
  sendResponse(req, res, statusCode, 'text/html; charset=utf-8', html, {
    'X-Origin-Format': 'html-full',
    Vary: 'Accept, X-AgenDetect-Mode'
  });
}

export function createDemoServer() {
  return http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || SITE_ID}`);
    const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

    if (method !== 'GET' && method !== 'HEAD') {
      sendResponse(req, res, 405, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: 'method_not_allowed' }));
      return;
    }

    // 1. Health check
    if (pathname === '/health') {
      sendResponse(req, res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
      return;
    }

    // 2. Machine governance manifests
    if (pathname === '/.well-known/agent-policy.json') {
      sendResponse(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(buildAgentPolicyJson(), null, 2), {
        'Link': `<${DOCS_SELF_ID_URL}>; rel="documentation"`
      });
      return;
    }

    if (pathname === '/robots.txt') {
      sendResponse(req, res, 200, 'text/plain; charset=utf-8', ROBOTS_TXT, {
        'Link': `<https://${SITE_ID}/.well-known/agent-policy.json>; rel="agent-policy"`
      });
      return;
    }

    // Standalone convenience fallbacks when demo-target is browsed directly without /edge
    if (pathname === '/_ag/agent-guard.js' || pathname === '/_ag/agendetect.js') {
      let js = '/* agent-guard standalone stub */';
      if (fs.existsSync(LOCAL_SDK_FALLBACK)) {
        js = fs.readFileSync(LOCAL_SDK_FALLBACK, 'utf8');
      }
      sendResponse(req, res, 200, 'application/javascript; charset=utf-8', js, {
        'Access-Control-Allow-Origin': '*'
      });
      return;
    }

    if (pathname === '/_ag/trap') {
      sendResponse(
        req,
        res,
        403,
        'application/json; charset=utf-8',
        JSON.stringify({
          ok: false,
          trap: true,
          classification: 'unverified_agent',
          risk_score: 0.95,
          message: 'Invisible crawler honeypot triggered. Register your agent at https://agendetect.com/docs#self-id'
        })
      );
      return;
    }

    const edge = extractEdgeTelemetry(req);
    const lite = isLiteRequest(req, urlObj);

    // 3. Structured JSON Pricing Feeds (also honors SERVE_LITE Markdown negotiation!)
    if (pathname === '/pricing-feed' || pathname === '/api/products.json') {
      if (lite) {
        sendResponse(req, res, 200, 'text/markdown; charset=utf-8', renderPricingFeedMarkdown(edge), {
          'X-Origin-Format': 'markdown-lite',
          Vary: 'Accept, X-AgenDetect-Mode'
        });
        return;
      }
      const feed = buildPricingFeedJson(urlObj, edge);
      sendResponse(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(feed, null, 2), {
        'X-Origin-Format': 'json-feed',
        'Link': `<${DOCS_SELF_ID_URL}>; rel="agent-policy"`
      });
      return;
    }

    // 4. Homepage
    if (pathname === '/') {
      sendContent(req, res, 200, {
        lite,
        htmlFn: () => renderHomeHtml(edge),
        mdFn: () => renderHomeMarkdown(edge)
      });
      return;
    }

    // 5. Catalog Index & Dynamic Pagination (?page=1..20)
    if (pathname === '/catalog') {
      const pageData = getCatalogPage(urlObj.searchParams.get('page') || 1, urlObj.searchParams.get('category'));
      sendContent(req, res, 200, {
        lite,
        htmlFn: () => renderCatalogHtml(pageData, edge),
        mdFn: () => renderCatalogMarkdown(pageData, edge)
      });
      return;
    }

    // 6. Catalog Category Collection (`/catalog/gpu-clusters?page=1` from CONTRACTS.md) & Product Detail (`/catalog/:slug`)
    if (pathname.startsWith('/catalog/')) {
      const slug = decodeURIComponent(pathname.slice('/catalog/'.length));
      if (slug === 'gpu-clusters') {
        const pageData = getCatalogPage(urlObj.searchParams.get('page') || 1, 'GPU Clusters');
        sendContent(req, res, 200, {
          lite,
          htmlFn: () => renderCatalogHtml(pageData, edge, 'GPU Clusters'),
          mdFn: () => renderCatalogMarkdown(pageData, edge, 'GPU Clusters')
        });
        return;
      }

      const product = PRODUCT_BY_SLUG.get(slug);
      if (product) {
        sendContent(req, res, 200, {
          lite,
          htmlFn: () => renderProductDetailHtml(product, edge),
          mdFn: () => renderProductDetailMarkdown(product, edge)
        });
        return;
      }
    }

    // 7. Research Articles Index & Detail
    if (pathname === '/articles') {
      sendContent(req, res, 200, {
        lite,
        htmlFn: () => renderArticlesIndexHtml(edge),
        mdFn: () => renderArticlesIndexMarkdown()
      });
      return;
    }

    if (pathname.startsWith('/articles/')) {
      const slug = decodeURIComponent(pathname.slice('/articles/'.length));
      const article = ARTICLE_BY_SLUG.get(slug);
      if (article) {
        sendContent(req, res, 200, {
          lite,
          htmlFn: () => renderArticleDetailHtml(article, edge),
          mdFn: () => renderArticleDetailMarkdown(article)
        });
        return;
      }
    }

    // 8. 404 Not Found (still includes beacon & honeypot in HTML mode)
    sendContent(req, res, 404, {
      lite,
      htmlFn: () =>
        renderLayout({
          title: '404 Resource Not Found',
          reqPath: pathname,
          edge,
          bodyHtml: `<section class="article-prose"><h1>404 &mdash; Resource Not Found</h1><p>No hardware SKU or research publication matched <code>${escapeHtml(pathname)}</code>. Explore <a href="/catalog">/catalog</a> or <a href="/articles">/articles</a>.</p></section>`
        }),
      mdFn: () => `# 404 Not Found\n\nNo resource matched \`${pathname}\`. Visit [/catalog](/catalog) or [/articles](/articles).\n`
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const port = Number.parseInt(process.env.PORT || '8085', 10);
  const host = process.env.HOST || '0.0.0.0';
  const server = createDemoServer();
  server.listen(port, host, () => {
    console.log(`[meridian-demo-target] Listening on http://${host}:${port} (site_id=${SITE_ID})`);
  });
}
