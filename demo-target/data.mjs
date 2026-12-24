/**
 * Meridian Compute & Research — Deterministic Product Catalog (120 SKUs across 20 pages)
 * and Technical Research Publications dataset.
 */

export const TOTAL_CATALOG_PAGES = 20;
export const PAGE_SIZE = 6;

const FLAGSHIP_PRODUCTS = [
  {
    sku: 'MRD-1001',
    slug: 'h200-nvlink-rack',
    name: 'Meridian HGX H200 8-GPU NVLink Rack',
    category: 'GPU Clusters',
    tagline: 'Turnkey 8x H200 SXM5 rack node with 1,128 GB HBM3e & non-blocking 3.2 Tbps InfiniBand NDR.',
    unit_price_usd: 318400,
    hourly_spot_usd: 28.8,
    monthly_reserved_usd: 15900,
    stock_units: 14,
    lead_time_days: 5,
    datacenter_regions: ['us-east-va2', 'us-west-or1', 'eu-north-fi1'],
    featured: true,
    specs: {
      accelerators: '8x NVIDIA H200 SXM5 (141 GB HBM3e each, 1,128 GB total)',
      memory_bandwidth: '4.8 TB/s per GPU (38.4 TB/s aggregate HBM3e)',
      nvlink_fabric: '900 GB/s bidirectional 4th-Gen NVLink + NVSwitch',
      host_cpu: '2x Intel Xeon Platinum 8592+ (128 cores) + 2 TB DDR5-5600 ECC',
      east_west_nic: '8x ConnectX-7 400Gb/s NDR InfiniBand / RoCEv2 + 2x BlueField-3 DPU',
      local_nvme: '61.4 TB PCIe Gen5 U.3 NVMe RAID-0 Scratch Array (54 GB/s read)',
      thermal_envelope: '10.2 kW peak — Rear-Door Heat Exchanger or Cold-Plate Ready'
    },
    architecture_notes:
      'Engineered for 70B–405B parameter frontier model pre-training and high-concurrency FP8 KV-cache inference. Pre-validated with NCCL 2.23 sharp collectives, sub-2.1us all-reduce latency, and hardware telemetry BMC out-of-band attestation.'
  },
  {
    sku: 'MRD-1002',
    slug: 'rtx-edge-inference-pod',
    name: 'Meridian RTX PRO 6000 Edge Inference Pod',
    category: 'Edge Inference',
    tagline: 'Whisper-quiet 4x 96GB ECC workstation/branch pod delivering 384 GB VRAM on standard 240V power.',
    unit_price_usd: 64900,
    hourly_spot_usd: 6.4,
    monthly_reserved_usd: 3480,
    stock_units: 31,
    lead_time_days: 3,
    datacenter_regions: ['us-east-va2', 'us-central-tx1', 'eu-central-de1'],
    featured: true,
    specs: {
      accelerators: '4x RTX PRO 6000 Server Edition (96 GB GDDR7 ECC each, 384 GB total)',
      memory_bandwidth: '1.79 TB/s per GPU with hardware MIG 4-slice partitioning',
      nvlink_fabric: 'PCIe Gen5 x16 full-duplex P2P switch fabric (128 GB/s per slot)',
      host_cpu: 'AMD EPYC 9554P 64-Core + 768 GB DDR5-4800 ECC',
      east_west_nic: '2x 200GbE QSFP112 RoCEv2 + Dual 10GBASE-T Management',
      local_nvme: '30.7 TB Enterprise Gen5 NVMe (4x 7.68 TB Micron 9550 PRO)',
      thermal_envelope: '2.4 kW acoustic-damped 4U/Tower hybrid (< 44 dBA closed loop)'
    },
    architecture_notes:
      'Purpose-built for hospital, financial trading floor, and regional PoP deployments requiring on-premise low-jitter vLLM / TensorRT-LLM serving without dedicated datacenter chilled water loops.'
  },
  {
    sku: 'MRD-1003',
    slug: 'optical-interconnect-switch',
    name: 'PhotonFabric 800G Co-Packaged Optical Switch',
    category: 'Optical Networking',
    tagline: '51.2 Tbps 64-port 800G OSFP AI fabric switch with silicon photonics & 310 ns cut-through latency.',
    unit_price_usd: 49200,
    hourly_spot_usd: 3.9,
    monthly_reserved_usd: 2150,
    stock_units: 22,
    lead_time_days: 7,
    datacenter_regions: ['us-east-va2', 'us-west-or1', 'ap-northeast-jp1'],
    featured: true,
    specs: {
      accelerators: '51.2 Tbps Monolithic Programmable Packet ASIC + Co-Packaged Optics',
      memory_bandwidth: '332 MB fully shared dynamic packet buffer with adaptive RoCEv2 ECN',
      nvlink_fabric: '64x 800GbE OSFP (or 128x 400GbE breakout) lossless RDMA transport',
      host_cpu: 'SONiC-Meridian NOS on 8-core x86 control plane + 64 GB ECC + Dual NVMe',
      east_west_nic: 'Hardware-accelerated Congestion Notification (DCQCN) & Packet Spraying',
      local_nvme: 'Dual 480 GB M.2 Enterprise telemetry ring buffer for microburst capture',
      thermal_envelope: '980 W typical (43% lower optical SerDes power vs pluggable DR8)'
    },
    architecture_notes:
      'Eliminates tail-latency stalls in 1,024+ GPU training fabrics via per-packet adaptive load balancing, hardware telemetry histograms, and hot-swappable external laser modules (ELSFP).'
  },
  {
    sku: 'MRD-1004',
    slug: 'sovereign-rag-appliance',
    name: 'VaultCore Sovereign Air-Gapped RAG Appliance',
    category: 'Sovereign Appliances',
    tagline: 'FIPS 140-3 Level 3 attested RAG & vector enclave with dual H200 NVL and 122 TB self-encrypting NVMe.',
    unit_price_usd: 142000,
    hourly_spot_usd: 12.6,
    monthly_reserved_usd: 6890,
    stock_units: 9,
    lead_time_days: 10,
    datacenter_regions: ['us-gov-va1', 'eu-sovereign-ch1'],
    featured: true,
    specs: {
      accelerators: '2x NVIDIA H200 NVL (282 GB HBM3e confidential compute TEE enabled)',
      memory_bandwidth: '9.6 TB/s combined HBM3e with encrypted PCIe TDISP DMA',
      nvlink_fabric: '2-way NVLink Bridge (900 GB/s) + Hardware HSM Root-of-Trust',
      host_cpu: '2x AMD EPYC 9474F (96 cores, SEV-SNP confidential VM isolation) + 1.5 TB ECC',
      east_west_nic: '4x 100GbE MACsec line-rate encrypted SFP56/QSFP28',
      local_nvme: '122.8 TB FIPS 140-3 Self-Encrypting Gen5 NVMe (hardware instant crypto-erase)',
      thermal_envelope: '3.1 kW redundant Titanium 80+ hot-swap PSUs in 2U tamper-evident chassis'
    },
    architecture_notes:
      'Designed for regulated legal, defense, biotech, and central banking corpora where zero outbound telemetry is permitted. Ships with signed reproducible air-gapped firmware and hardware-enforced tenant key isolation.'
  },
  {
    sku: 'MRD-1005',
    slug: 'b200-nvl72-superpod-slice',
    name: 'Meridian GB200 NVL72 Quarter-Rack Compute Slice',
    category: 'GPU Clusters',
    tagline: '18x Blackwell B200 GPUs + 9x Grace CPUs unified over 5th-Gen NVLink liquid-cooled manifold.',
    unit_price_usd: 895000,
    hourly_spot_usd: 74.5,
    monthly_reserved_usd: 41200,
    stock_units: 4,
    lead_time_days: 21,
    datacenter_regions: ['us-west-or1', 'eu-north-fi1'],
    featured: false,
    specs: {
      accelerators: '18x Blackwell B200 (3,456 GB HBM3e) + 9x 72-core Grace ARMv9 CPUs',
      memory_bandwidth: '144 TB/s aggregate HBM3e + NVLink-C2C coherent CPU-GPU memory',
      nvlink_fabric: '1.8 TB/s per GPU 5th-Gen NVLink monolithic backplane',
      host_cpu: '648 Grace Neoverse V2 cores with 4.3 TB LPDDR5X ECC coherent memory',
      east_west_nic: '18x ConnectX-8 800Gb/s SuperNICs + BlueField-3 storage fabric',
      local_nvme: '122.8 TB Gen5 E1.S ruler NVMe cache tier',
      thermal_envelope: '33 kW Direct-to-Chip 40C warm-water manifold with blind-mate dripless QDs'
    },
    architecture_notes:
      'Delivers up to 360 PFLOPS dense FP4 inference throughput for trillion-parameter mixture-of-experts (MoE) reasoning workloads with single-domain all-to-all token dispatch.'
  },
  {
    sku: 'MRD-1006',
    slug: 'mi325x-open-compute-node',
    name: 'Meridian Instinct MI325X 8-OAM Open Compute Node',
    category: 'GPU Clusters',
    tagline: '2,048 GB ultra-dense HBM3e memory pool in an OCP ORv3 6OU chassis for massive context windows.',
    unit_price_usd: 264000,
    hourly_spot_usd: 22.1,
    monthly_reserved_usd: 12400,
    stock_units: 18,
    lead_time_days: 6,
    datacenter_regions: ['us-east-va2', 'us-central-tx1', 'eu-north-fi1'],
    featured: false,
    specs: {
      accelerators: '8x AMD Instinct MI325X OAM (256 GB HBM3e each — 2.0 TB single-node VRAM)',
      memory_bandwidth: '6.0 TB/s per accelerator (48 TB/s aggregate HBM3e bandwidth)',
      nvlink_fabric: '896 GB/s xGMI Infinity Fabric full-mesh OAM baseboard',
      host_cpu: '2x AMD EPYC 9654 (192 cores) + 2.25 TB DDR5-5600 ECC',
      east_west_nic: '8x Pollara 400GbE Ultra Ethernet / RoCEv2 RDMA NICs',
      local_nvme: '61.4 TB PCIe Gen5 U.3 NVMe Scratch Pool',
      thermal_envelope: '9.8 kW 48V DC OCP Open Rack v3 busbar or 277V AC shelf option'
    },
    architecture_notes:
      'Hosts unquantized FP16 405B+ models and 1M-token KV-caches inside a single node without multi-node pipeline parallelism bubble overhead.'
  }
];

const SYNTH_TEMPLATES = [
  {
    prefix: 'hgx-compute-sled',
    titleBase: 'Meridian HGX Dense Compute Sled',
    category: 'GPU Clusters',
    basePrice: 198000,
    priceStep: 14500,
    hourlyBase: 17.5,
    accel: '8x Tensor Core SXM Module (960 GB HBM3)',
    bw: '3.9 TB/s per accelerator',
    fabric: '900 GB/s NVSwitch Mesh',
    thermal: '8.6 kW Hybrid Cold-Plate 4U'
  },
  {
    prefix: 'edge-vllm-microcluster',
    titleBase: 'Meridian Edge vLLM Micro-Cluster',
    category: 'Edge Inference',
    basePrice: 44800,
    priceStep: 3200,
    hourlyBase: 4.4,
    accel: '4x Low-Power Inference Cards (192 GB GDDR6X/7 ECC)',
    bw: '1.2 TB/s per card',
    fabric: 'PCIe Gen5 x16 Non-Blocking Switch',
    thermal: '1.8 kW Short-Depth 450mm Telco Chassis'
  },
  {
    prefix: 'osfp-spine-director',
    titleBase: 'PhotonFabric Lossless RoCEv2 Spine Switch',
    category: 'Optical Networking',
    basePrice: 36500,
    priceStep: 2400,
    hourlyBase: 2.9,
    accel: '25.6 Tbps Programmable RDMA Switching Silicon',
    bw: '180 MB Deep Shared Packet Buffer',
    fabric: '32x 800GbE / 64x 400GbE Zero-Touch ZTP',
    thermal: '640 W Front-to-Back Hot-Swap Airflow'
  },
  {
    prefix: 'airgap-enclave-vault',
    titleBase: 'VaultCore Confidential AI Enclave Server',
    category: 'Sovereign Appliances',
    basePrice: 118000,
    priceStep: 7800,
    hourlyBase: 10.2,
    accel: '2x TEE-Attested HBM3 Accelerators (282 GB VRAM)',
    bw: '4.8 TB/s Confidential DMA',
    fabric: 'Hardware PKCS#11 HSM + SEV-SNP Attestation',
    thermal: '2.7 kW Tamper-Evident 2U Chassis'
  },
  {
    prefix: 'nvme-rdma-jbof',
    titleBase: 'FlashFabric Gen5 GPUDirect Storage JBOF',
    category: 'NVMe Storage Fabrics',
    basePrice: 79400,
    priceStep: 5100,
    hourlyBase: 6.8,
    accel: '24x E3.S PCIe Gen5 NVMe (368.6 TB Raw Checkpoint Pool)',
    bw: '240 GB/s Sustained GPUDirect Storage Read',
    fabric: '4x 400GbE NVMe-oF / RDMA Target Offload',
    thermal: '1.9 kW 2U High-Density Storage Shelf'
  },
  {
    prefix: 'cdu-liquid-manifold',
    titleBase: 'HydroLoop In-Row Coolant Distribution Unit',
    category: 'Liquid Cooling & Power',
    basePrice: 52000,
    priceStep: 3600,
    hourlyBase: 3.5,
    accel: '450 kW Liquid-to-Liquid Stainless Heat Exchanger',
    bw: '380 L/min Dual-Redundant VFD Pump Loop',
    fabric: 'Modbus-TCP + Redfish Leak & Delta-T Telemetry',
    thermal: '1.4 kW Dual-Feed 480V Facility Integration'
  }
];

const REGION_POOLS = [
  ['us-east-va2', 'us-west-or1'],
  ['us-central-tx1', 'eu-north-fi1'],
  ['us-east-va2', 'eu-central-de1', 'ap-northeast-jp1'],
  ['us-west-or1', 'eu-sovereign-ch1']
];

function buildFullCatalog() {
  const items = [...FLAGSHIP_PRODUCTS];
  const totalItems = TOTAL_CATALOG_PAGES * PAGE_SIZE; // 120 items

  for (let idx = items.length; idx < totalItems; idx++) {
    const skuNum = 1001 + idx;
    const tpl = SYNTH_TEMPLATES[idx % SYNTH_TEMPLATES.length];
    const genRev = Math.floor(idx / SYNTH_TEMPLATES.length) + 1;
    const unitPrice = tpl.basePrice + (genRev % 7) * tpl.priceStep;
    const hourlySpot = Math.round((tpl.hourlyBase + (genRev % 7) * 1.15) * 100) / 100;
    const monthlyReserved = Math.round(unitPrice * 0.051);
    const stockUnits = ((idx * 7 + 5) % 29) + 1;
    const leadDays = ((idx * 3) % 14) + 3;
    const slug = `${tpl.prefix}-g${genRev}-${skuNum.toString().toLowerCase()}`;

    items.push({
      sku: `MRD-${skuNum}`,
      slug,
      name: `${tpl.titleBase} Gen-${genRev} (${skuNum})`,
      category: tpl.category,
      tagline: `${tpl.category} configuration Rev.${genRev} — ${tpl.accel} with ${tpl.fabric}.`,
      unit_price_usd: unitPrice,
      hourly_spot_usd: hourlySpot,
      monthly_reserved_usd: monthlyReserved,
      stock_units: stockUnits,
      lead_time_days: leadDays,
      datacenter_regions: REGION_POOLS[idx % REGION_POOLS.length],
      featured: false,
      specs: {
        accelerators: tpl.accel,
        memory_bandwidth: tpl.bw,
        nvlink_fabric: tpl.fabric,
        host_cpu: `2x Server Class 64-Core EPYC/Xeon + ${512 + (genRev % 4) * 256} GB DDR5 ECC`,
        east_west_nic: '4x 400GbE QSFP112 RoCEv2 + Out-of-Band Redfish BMC',
        local_nvme: `${15.36 * ((genRev % 4) + 1)} TB PCIe Gen5 Enterprise NVMe`,
        thermal_envelope: tpl.thermal
      },
      architecture_notes: `Factory burn-in validated for 72 hours under synthetic LINPACK & NCCL all-reduce load. Ships with Meridian rack-elevation CAD package and cryptographic BOM attestation.`
    });
  }

  return items;
}

export const ALL_PRODUCTS = buildFullCatalog();
export const PRODUCT_BY_SLUG = new Map(ALL_PRODUCTS.map((p) => [p.slug, p]));

export function getCatalogPage(pageParam = 1, categoryFilter = null) {
  const filtered = categoryFilter
    ? ALL_PRODUCTS.filter((p) => p.category.toLowerCase().includes(categoryFilter.toLowerCase()))
    : ALL_PRODUCTS;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const parsed = Number.parseInt(String(pageParam || '1'), 10);
  const page = Number.isFinite(parsed) ? Math.min(Math.max(1, parsed), totalPages) : 1;
  const start = (page - 1) * PAGE_SIZE;
  return {
    page,
    totalPages,
    totalItems: filtered.length,
    items: filtered.slice(start, start + PAGE_SIZE)
  };
}

export const RESEARCH_ARTICLES = [
  {
    slug: 'state-of-agentic-traffic-2026',
    title: 'The State of Agentic Web Traffic in 2026: Empirical Telemetry Across 1.4B Infrastructure Requests',
    author: 'Meridian Systems Telemetry Group',
    published_at: '2026-11-18',
    read_minutes: 9,
    category: 'Traffic Intelligence',
    summary:
      'Non-human requests now account for 61.4% of Meridian catalog and pricing egress — yet 24% of that volume originates from legitimate autonomous procurement and RAG grounding agents that binary WAF rules misclassify.',
    key_findings: [
      '61.4% of HTTP requests to high-value B2B hardware catalogs originate from automated runtimes, split across verified RAG/procurement agents (24.1%), stealth single-node headless scripts (18.7%), and rotating-IP residential proxy swarms (18.6%).',
      'Binary CAPTCHA challenges destroy 99.8% of legitimate user-delegated agent conversions while failing to stop residential proxy swarms that outsource challenge tokens.',
      'Serving structured Markdown via X-AgenDetect-Mode: lite reduces origin bandwidth by 85.7% and cuts median agent task completion from 11.4 requests to 2.1 requests.'
    ],
    sections: [
      {
        heading: '1. Why Binary Bot Blocking Breaks Agentic Commerce',
        body: 'Enterprise buyers increasingly delegate SKU comparison, lead-time verification, and BOM validation to autonomous research agents. Legacy WAF appliances treat every non-browser TLS fingerprint as adversarial, forcing legitimate AI operators into an arms race of residential proxy rotation and spoofed Chrome User-Agent strings. Governance requires separating honest, cryptographically attributable agents from dishonest scrapers.'
      },
      {
        heading: '2. Multi-Tier Attribution: Edge Heuristics + Knowledge Graph Fan-Out',
        body: 'Single-request heuristics catch naive curl loops, but distributed swarms rotate across thousands of residential IPs at < 0.2 RPS per IP. By resolving Sessions, IPs, ASNs, JA4 TLS fingerprints, and WebGL/Canvas DeviceFingerprints into a live property graph, fan-out queries surface coordinated clusters within seconds when 15+ distinct IPs share a single SwiftShader DeviceFingerprint and zero-entropy traversal cadence.'
      },
      {
        heading: '3. Economic Impact of SERVE_LITE Content Negotiation',
        body: 'Full HTML storefronts carry navigation chrome, CSS layout scaffolding, and hydration payloads averaging 16–45 KB per page. When Tier 1 Edge identifies an unverified low-risk agent or content-negotiated RAG client and injects X-AgenDetect-Mode: lite, Meridian responds with a 2.1 KB canonical Markdown spec sheet — cutting egress costs by 86% while improving downstream LLM token efficiency by 7.4x.'
      }
    ]
  },
  {
    slug: 'rfc-9421-self-identifying-agents',
    title: 'Implementing RFC 9421 Ed25519 HTTP Message Signatures for Self-Identifying AI Agents',
    author: 'Elena Vance, Principal Protocol Architect',
    published_at: '2026-12-04',
    read_minutes: 7,
    category: 'Protocol Specification',
    summary:
      'A practical guide to replacing spoofable User-Agent strings with sub-100-microsecond Ed25519 cryptographic Agent-Identity and Agent-Signature headers.',
    key_findings: [
      'User-Agent allowlists and reverse-DNS lookups add tens of milliseconds of tail latency or fail completely when agents execute inside ephemeral serverless sandboxes.',
      'Ed25519 signature verification over METHOD + PATH_WITH_QUERY + AGENT_IDENTITY executes in under 85 microseconds at the edge with zero network round-trips.',
      'Binding a 300-second Unix timestamp and random nonce inside the signed Agent-Identity payload prevents replay attacks across harvested logs.'
    ],
    sections: [
      {
        heading: '1. Threat Model of IP & User-Agent Allowlisting',
        body: 'Historically, search crawlers authenticated via reverse DNS (PTR) checks. Modern AI agents run on shared cloud egress NATs or user-delegated microVMs where static IP allowlisting is operationally impossible. Any scraper can set User-Agent: PerplexityBot/2.0; cryptographic keys bind identity to the operator regardless of source IP.'
      },
      {
        heading: '2. Canonical Signing Input Construction',
        body: 'Under the AgenDetect Self-Identification Protocol, an agent constructs a compact JSON identity envelope declaring agent_id, operator, agent_name, purpose, max_rps, ts, and nonce, encodes it as unpadded Base64URL in Agent-Identity, and signs UPPERCASE_METHOD + "\\n" + PATH_WITH_QUERY + "\\n" + RAW_AGENT_IDENTITY using its 32-byte Ed25519 private seed.'
      },
      {
        heading: '3. Predictable Rate Budgets & Purpose Governance',
        body: 'Once verified at Tier 1 Edge against /.well-known/agent-policy.json and the public key registry, honest agents receive deterministic token-bucket rate limits up to their declared max_rps, clean structured JSON/Markdown feeds, and exemption from browser telemetry challenges.'
      }
    ]
  },
  {
    slug: 'detecting-headless-swarms',
    title: 'Graph-Based Detection of Distributed Headless Browser Swarms via JA4 & Pointer Shannon Entropy',
    author: 'Dr. Marcus Chen & Priya Nair',
    published_at: '2026-12-15',
    read_minutes: 11,
    category: 'Detection Engineering',
    summary:
      'How passive kinematic Shannon entropy in a < 4 KB browser beacon separates natural human motor arcs (2.0–4.5 bits) from scripted Playwright/CDP interpolation (< 0.5 bits).',
    key_findings: [
      'Human neuromuscular pointer trajectories exhibit log-normal velocity profiles and continuous micro-curvature yielding 2.2 to 4.4 bits of joint angle-velocity Shannon entropy within 15 events.',
      'Stealth headless patches mask navigator.webdriver, but software rasterizers (SwiftShader / llvmpipe), zero outerWidth dimensions, and constant-delta scroll loops remain invariant across IP rotations.',
      'Combining Tier 1 beacon signals with Tier 2 Memgraph shared-fingerprint community scoring achieves 99.4% precision on low-and-slow scraper swarms.'
    ],
    sections: [
      {
        heading: '1. Kinematic Shannon Entropy Without Privacy Invasion',
        body: 'Rather than recording raw screen coordinates or keystrokes, the AgenDetect beacon quantizes consecutive pointer turning-angle deltas (dTheta) and speed buckets (px/ms) into a compact ring buffer in browser memory. Computing H = -sum(p_i * log2(p_i)) yields a single scalar bit score: linear bot teleports collapse into one or two bins (H < 0.5 bits), whereas natural human cursor arcs populate 10–24 joint states (H > 2.2 bits).'
      },
      {
        heading: '2. Unmasking Patched Headless Containers',
        body: 'Containerized Chromium fleets running in cloud CPUs lack hardware GPU drivers, falling back to Google SwiftShader or Mesa llvmpipe on UNMASKED_RENDERER_WEBGL. Even when stealth plugins delete navigator.webdriver, discrepancies between screen dimensions, zeroed outerWidth, CDP cdc_ runtime globals, and deterministic 48-bit canvas/WebGL hardware hashes expose shared container templates.'
      },
      {
        heading: '3. Tier 3 Async LLM Adjudication for the Ambiguous Band',
        body: 'Sessions scoring between 0.40 and 0.75 (for example, a keyboard-only power user on Linux or an unfamiliar accessibility tool) are never reflexively blocked. Instead, Tier 1 allows or serves lite content while queuing the session neighborhood for asynchronous Tier 3 LLM semantic path analysis — preventing false positives while continuously writing high-confidence rules back to the Redis hot cache.'
      }
    ]
  },
  {
    slug: 'agentic-web',
    title: 'Designing Origin Architectures for the Dual-Audience Web: Humans and Autonomous Agents',
    author: 'Meridian Research Editorial Board',
    published_at: '2026-10-29',
    read_minutes: 6,
    category: 'Architecture',
    summary:
      'Reference patterns for publishing simultaneous high-craft human interfaces and machine-governed Markdown/JSON representations from a single origin.',
    key_findings: [
      'Publishing /.well-known/agent-policy.json gives compliant AI operators an explicit contract for allowed purposes, rate limits, and preferred machine endpoints.',
      'Invisible rel="nofollow" honeypot links (/_ag/trap) provide a zero-false-positive tripwire against indiscriminate DOM link harvesters that ignore robots.txt.',
      'Echoing X-AgenDetect-* governance headers into the origin telemetry strip enables transparent real-time debugging of edge classification and latency.'
    ],
    sections: [
      {
        heading: '1. The Dual-Representation Pattern',
        body: 'Every resource on demo.agendetect.com renders two synchronized views from the same canonical data model: a rich HTML experience for interactive browsers and a compact Markdown representation triggered by X-AgenDetect-Mode: lite, ?format=lite, or Accept: text/markdown.'
      },
      {
        heading: '2. Deterministic Crawler Tripwires',
        body: 'Human visitors never render or tab-focus display:none aria-hidden trap anchors, and standards-compliant crawlers respect robots.txt Disallow: /_ag/trap and rel="nofollow". Only unverified scrapers blindly harvesting every href in raw HTML trigger the honeypot, immediately elevating their IP and session risk score to 0.95 in the edge hot cache.'
      }
    ]
  }
];

export const ARTICLE_BY_SLUG = new Map(RESEARCH_ARTICLES.map((a) => [a.slug, a]));
