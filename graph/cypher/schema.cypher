// AgenDetect Tier 2 Knowledge Graph Schema (Memgraph)
// Exact label-property indexes for all 8 node labels in ARCHITECTURE.md & CONTRACTS.md

CREATE INDEX ON :Session(id);
CREATE INDEX ON :IP(addr);
CREATE INDEX ON :ASN(number);
CREATE INDEX ON :JA4Fingerprint(hash);
CREATE INDEX ON :DeviceFingerprint(hash);
CREATE INDEX ON :AgentIdentity(id);
CREATE INDEX ON :Endpoint(path);
CREATE INDEX ON :Verdict(label);
