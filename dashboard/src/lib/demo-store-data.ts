export interface DemoProduct {
  sku: string;
  slug: string;
  name: string;
  category: string;
  tagline: string;
  unit_price_usd: number;
  hourly_spot_usd: number;
  monthly_reserved_usd: number;
  stock_units: number;
  lead_time_days: number;
  datacenter_regions: string[];
  featured: boolean;
  specs: {
    accelerators: string;
    memory_bandwidth: string;
    nvlink_fabric: string;
    host_cpu: string;
    east_west_nic: string;
    local_nvme: string;
    thermal_envelope: string;
  };
  architecture_notes: string;
}

export interface DemoArticle {
  slug: string;
  title: string;
  author: string;
  published_at: string;
  read_minutes: number;
  category: string;
  summary: string;
  key_findings: string[];
}

export const DEMO_CATALOG_PRODUCTS: DemoProduct[] = [
  {
    sku: 'MRD-1001',
    slug: 'h200-nvlink-rack',
    name: 'Meridian HGX H200 8-GPU NVLink Rack',
    category: 'GPU Clusters',
    tagline:
      'Turnkey 8x H200 SXM5 rack node with 1,128 GB HBM3e & non-blocking 3.2 Tbps InfiniBand NDR.',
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
      east_west_nic: '8x ConnectX-7 400Gb/s NDR InfiniBand + 2x BlueField-3 DPU',
      local_nvme: '61.4 TB PCIe Gen5 U.3 NVMe RAID-0 Scratch Array (54 GB/s read)',
      thermal_envelope: '10.2 kW peak — Rear-Door Heat Exchanger or Cold-Plate Ready',
    },
    architecture_notes:
      'Engineered for 70B–405B parameter frontier model pre-training and high-concurrency FP8 KV-cache inference. Pre-validated with NCCL 2.23 sharp collectives and sub-2.1us all-reduce latency.',
  },
  {
    sku: 'MRD-1002',
    slug: 'rtx-edge-inference-pod',
    name: 'Meridian RTX PRO 6000 Edge Inference Pod',
    category: 'Edge Inference',
    tagline:
      'Whisper-quiet 4x 96GB ECC workstation/branch pod delivering 384 GB VRAM on standard 240V power.',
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
      thermal_envelope: '2.4 kW acoustic-damped 4U/Tower hybrid (< 44 dBA closed loop)',
    },
    architecture_notes:
      'Purpose-built for hospital, financial trading floor, and regional PoP deployments requiring on-premise low-jitter vLLM / TensorRT-LLM serving without chilled water loops.',
  },
  {
    sku: 'MRD-1003',
    slug: 'optical-interconnect-switch',
    name: 'PhotonFabric 800G Co-Packaged Optical Switch',
    category: 'Optical Networking',
    tagline:
      '51.2 Tbps 64-port 800G OSFP AI fabric switch with silicon photonics & 310 ns cut-through latency.',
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
      host_cpu: 'SONiC-Meridian NOS on 8-core x86 control plane + 64 GB ECC',
      east_west_nic: 'Hardware-accelerated Congestion Notification (DCQCN) & Packet Spraying',
      local_nvme: 'Dual 480 GB M.2 Enterprise telemetry ring buffer for microburst capture',
      thermal_envelope: '980 W typical (43% lower optical SerDes power vs pluggable DR8)',
    },
    architecture_notes:
      'Eliminates tail-latency stalls in 1,024+ GPU training fabrics via per-packet adaptive load balancing and hot-swappable external laser modules (ELSFP).',
  },
  {
    sku: 'MRD-1004',
    slug: 'sovereign-rag-appliance',
    name: 'VaultCore Sovereign Air-Gapped RAG Appliance',
    category: 'Sovereign Appliances',
    tagline:
      'FIPS 140-3 Level 3 attested RAG & vector enclave with dual H200 NVL and 122 TB self-encrypting NVMe.',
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
      local_nvme: '122.8 TB FIPS 140-3 Self-Encrypting Gen5 NVMe (instant crypto-erase)',
      thermal_envelope: '3.1 kW redundant Titanium 80+ hot-swap PSUs in 2U tamper-evident chassis',
    },
    architecture_notes:
      'Designed for regulated legal, defense, biotech, and central banking corpora where zero outbound telemetry is permitted.',
  },
  {
    sku: 'MRD-1005',
    slug: 'b200-nvl72-superpod-slice',
    name: 'Meridian GB200 NVL72 Quarter-Rack Compute Slice',
    category: 'GPU Clusters',
    tagline:
      '18x Blackwell B200 GPUs + 9x Grace CPUs unified over 5th-Gen NVLink liquid-cooled manifold.',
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
      thermal_envelope: '33 kW Direct-to-Chip 40C warm-water manifold with dripless QDs',
    },
    architecture_notes:
      'Delivers up to 360 PFLOPS dense FP4 inference throughput for trillion-parameter mixture-of-experts (MoE) reasoning workloads.',
  },
  {
    sku: 'MRD-1006',
    slug: 'mi325x-open-compute-node',
    name: 'Meridian Instinct MI325X 8-OAM Open Compute Node',
    category: 'GPU Clusters',
    tagline:
      '2,048 GB ultra-dense HBM3e memory pool in an OCP ORv3 6OU chassis for massive context windows.',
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
      thermal_envelope: '9.8 kW 48V DC OCP Open Rack v3 busbar or 277V AC shelf option',
    },
    architecture_notes:
      'Hosts unquantized FP16 405B+ models and 1M-token KV-caches inside a single node without multi-node pipeline parallelism bubble overhead.',
  },
];

export const DEMO_RESEARCH_ARTICLES: DemoArticle[] = [
  {
    slug: 'state-of-agentic-traffic-2026',
    title:
      'The State of Agentic Web Traffic in 2026: Empirical Telemetry Across 1.4B Infrastructure Requests',
    author: 'Meridian Systems Telemetry Group',
    published_at: '2026-11-18',
    read_minutes: 9,
    category: 'Traffic Intelligence',
    summary:
      'Non-human requests now account for 61.4% of Meridian catalog and pricing egress — yet 24% of that volume originates from legitimate autonomous procurement and RAG grounding agents that binary WAF rules misclassify.',
    key_findings: [
      '61.4% of HTTP requests to high-value B2B hardware catalogs originate from automated runtimes: verified RAG/procurement agents (24.1%), stealth headless scripts (18.7%), and rotating-IP proxy swarms (18.6%).',
      'Binary CAPTCHA challenges destroy 99.8% of legitimate user-delegated agent conversions while failing to stop residential proxy swarms.',
      'Serving structured Markdown via X-AgenDetect-Mode: lite reduces origin bandwidth by 85.7% and cuts median agent task completion from 11.4 requests to 2.1 requests.',
    ],
  },
  {
    slug: 'rfc-9421-self-identifying-agents',
    title:
      'Implementing RFC 9421 Ed25519 HTTP Message Signatures for Self-Identifying AI Agents',
    author: 'Elena Vance, Principal Protocol Architect',
    published_at: '2026-12-04',
    read_minutes: 7,
    category: 'Protocol Specification',
    summary:
      'A practical guide to replacing spoofable User-Agent strings with sub-100-microsecond Ed25519 cryptographic Agent-Identity and Agent-Signature headers.',
    key_findings: [
      'User-Agent allowlists and reverse-DNS lookups fail when agents execute inside ephemeral serverless sandboxes.',
      'Ed25519 signature verification over METHOD + PATH_WITH_QUERY + AGENT_IDENTITY executes in microseconds with zero network round-trips.',
      'Binding a 300-second Unix timestamp and random nonce inside the signed envelope prevents replay attacks across harvested logs.',
    ],
  },
  {
    slug: 'detecting-headless-swarms',
    title:
      'Graph-Based Detection of Distributed Headless Browser Swarms via JA4 & Pointer Shannon Entropy',
    author: 'Dr. Marcus Chen & Priya Nair',
    published_at: '2026-12-15',
    read_minutes: 11,
    category: 'Detection Engineering',
    summary:
      'How passive kinematic Shannon entropy in a < 6 KB browser beacon separates natural human motor arcs (2.2–4.4 bits) from scripted Playwright/CDP interpolation (< 0.5 bits).',
    key_findings: [
      'Human neuromuscular pointer trajectories yield 2.2 to 4.4 bits of joint angle-velocity Shannon entropy within 15 events.',
      'Containerized headless fleets expose Google SwiftShader / llvmpipe software WebGL hashes invariant across IP rotations.',
      'Ambiguous middle-band sessions (0.40–0.75) route asynchronously to an off-critical-path RTX GPU LLM adjudicator.',
    ],
  },
  {
    slug: 'agentic-web',
    title:
      'Designing Origin Architectures for the Dual-Audience Web: Humans and Autonomous Agents',
    author: 'Meridian Research Editorial Board',
    published_at: '2026-10-29',
    read_minutes: 6,
    category: 'Architecture',
    summary:
      'Reference patterns for publishing simultaneous high-craft human interfaces and machine-governed Markdown/JSON representations from a single origin.',
    key_findings: [
      'Publishing /.well-known/agent-policy.json gives compliant AI operators an explicit contract for allowed purposes, rate limits, and preferred machine endpoints.',
      'Invisible rel="nofollow" honeypot links (/_ag/trap) provide a zero-false-positive tripwire against indiscriminate DOM link harvesters.',
      'Echoing X-AgenDetect-* governance headers into the origin telemetry strip enables transparent real-time debugging.',
    ],
  },
];
