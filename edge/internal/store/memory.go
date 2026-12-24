package store

import (
	"context"
	"sync"
	"time"

	"agendetect/edge/internal/model"
)

type slidingBucket struct {
	currBucket int64
	currCount  int64
	prevBucket int64
	prevCount  int64
}

func (b *slidingBucket) increment(nowMs, windowMs int64) float64 {
	bucket := nowMs / windowMs
	if bucket != b.currBucket {
		if bucket == b.currBucket+1 {
			b.prevBucket = b.currBucket
			b.prevCount = b.currCount
		} else {
			b.prevBucket = bucket - 1
			b.prevCount = 0
		}
		b.currBucket = bucket
		b.currCount = 0
	}
	b.currCount++
	elapsed := float64(nowMs%windowMs) / float64(windowMs)
	var prev int64
	if b.prevBucket == bucket-1 {
		prev = b.prevCount
	}
	return float64(b.currCount) + float64(prev)*(1.0-elapsed)
}

type expiringRisk struct {
	entry     model.RiskEntry
	expiresAt int64
}

// MemoryStore is an ultra-low-latency thread-safe in-memory implementation of Store.
// Used automatically when Redis is unreachable and for deterministic unit tests/benchmarks.
type MemoryStore struct {
	mu sync.RWMutex

	policy model.Policy

	cnt10IP  map[string]*slidingBucket
	cnt60IP  map[string]*slidingBucket
	cnt10Ses map[string]*slidingBucket
	cnt60Ses map[string]*slidingBucket
	cnt1Ag   map[string]*slidingBucket

	timings map[string][]int64
	paths   map[string]map[string]struct{}

	risks    map[string]expiringRisk
	agents   map[string]model.AgentKeyRecord
	events   []model.EdgeEvent
	totals   map[string]int64
	opCounter uint64
}

// NewMemoryStore creates an initialized in-memory store.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		policy:   model.DefaultPolicy(),
		cnt10IP:  make(map[string]*slidingBucket, 256),
		cnt60IP:  make(map[string]*slidingBucket, 256),
		cnt10Ses: make(map[string]*slidingBucket, 256),
		cnt60Ses: make(map[string]*slidingBucket, 256),
		cnt1Ag:   make(map[string]*slidingBucket, 32),
		timings:  make(map[string][]int64, 256),
		paths:    make(map[string]map[string]struct{}, 256),
		risks:    make(map[string]expiringRisk, 256),
		agents:   make(map[string]model.AgentKeyRecord, 16),
		events:   make([]model.EdgeEvent, 0, 256),
		totals:   make(map[string]int64, 16),
	}
}

func (m *MemoryStore) Mode() string { return "memory" }

func (m *MemoryStore) Healthy(_ context.Context) bool { return true }

func (m *MemoryStore) GetPolicy(_ context.Context) model.Policy {
	m.mu.RLock()
	p := m.policy
	m.mu.RUnlock()
	return p
}

func (m *MemoryStore) SetPolicy(_ context.Context, p model.Policy) error {
	m.mu.Lock()
	m.policy = p
	m.mu.Unlock()
	return nil
}

func (m *MemoryStore) EvaluateHotPath(_ context.Context, in HotPathInput) (HotPathResult, error) {
	nowMs := in.Now.UnixMilli()
	var res HotPathResult

	m.mu.Lock()
	m.opCounter++
	if m.opCounter%16384 == 0 {
		m.evictExpiredLocked(nowMs)
	}

	res.IPCount10s = incrBucketMap(m.cnt10IP, in.IP, nowMs, 10000)
	res.IPCount60s = incrBucketMap(m.cnt60IP, in.IP, nowMs, 60000)
	res.SessionCount10s = incrBucketMap(m.cnt10Ses, in.SessionID, nowMs, 10000)
	res.SessionCount60s = incrBucketMap(m.cnt60Ses, in.SessionID, nowMs, 60000)
	if in.AgentID != "" {
		res.AgentRPS1s = incrBucketMap(m.cnt1Ag, in.AgentID, nowMs, 1000)
	}

	ts := append(m.timings[in.SessionID], nowMs)
	if len(ts) > 8 {
		ts = ts[len(ts)-8:]
	}
	// Copy slice header cleanly to keep capacity bounded at 8
	if cap(ts) > 16 {
		cp := make([]int64, len(ts), 8)
		copy(cp, ts)
		ts = cp
	}
	m.timings[in.SessionID] = ts

	pset, ok := m.paths[in.SessionID]
	if !ok {
		pset = make(map[string]struct{}, 8)
		m.paths[in.SessionID] = pset
	}
	if len(pset) < 200 {
		pset[in.Path] = struct{}{}
	}
	res.DistinctPaths = len(pset)

	res.RiskIP = m.getRiskLocked("ip:"+in.IP, nowMs)
	res.RiskJA4 = m.getRiskLocked("ja4:"+in.JA4, nowMs)
	res.RiskSession = m.getRiskLocked("session:"+in.SessionID, nowMs)

	effDev := in.DeviceFP
	if effDev == "" && res.RiskSession.Present && res.RiskSession.DeviceFP != "" {
		effDev = res.RiskSession.DeviceFP
	}
	res.EffectiveDeviceFP = effDev
	if effDev != "" {
		res.RiskDevice = m.getRiskLocked("device:"+effDev, nowMs)
	}
	if in.AgentID != "" {
		res.RiskAgent = m.getRiskLocked("agent:"+in.AgentID, nowMs)
	}

	tsCopy := make([]int64, len(ts))
	copy(tsCopy, ts)
	m.mu.Unlock()

	res.IntervalCV, res.IntervalCount, res.MeanDeltaMs, res.Metronomic = AnalyzeTimestamps(tsCopy)
	return res, nil
}

func incrBucketMap(bm map[string]*slidingBucket, key string, nowMs, winMs int64) float64 {
	if key == "" {
		return 0
	}
	b, ok := bm[key]
	if !ok {
		b = &slidingBucket{}
		bm[key] = b
	}
	return b.increment(nowMs, winMs)
}

func (m *MemoryStore) getRiskLocked(key string, nowMs int64) model.RiskEntry {
	r, ok := m.risks[key]
	if !ok {
		return model.RiskEntry{}
	}
	if r.expiresAt > 0 && nowMs > r.expiresAt {
		delete(m.risks, key)
		return model.RiskEntry{}
	}
	return r.entry
}

func (m *MemoryStore) evictExpiredLocked(nowMs int64) {
	for k, v := range m.risks {
		if v.expiresAt > 0 && nowMs > v.expiresAt {
			delete(m.risks, k)
		}
	}
	if len(m.cnt10IP) > 32768 {
		m.cnt10IP = make(map[string]*slidingBucket, 256)
		m.cnt60IP = make(map[string]*slidingBucket, 256)
		m.cnt10Ses = make(map[string]*slidingBucket, 256)
		m.cnt60Ses = make(map[string]*slidingBucket, 256)
		m.timings = make(map[string][]int64, 256)
		m.paths = make(map[string]map[string]struct{}, 256)
	}
}

func (m *MemoryStore) SetRisk(_ context.Context, kind, id string, entry model.RiskEntry, ttl time.Duration) error {
	if id == "" {
		return nil
	}
	entry.Present = true
	if entry.UpdatedAt == 0 {
		entry.UpdatedAt = time.Now().UnixMilli()
	}
	var exp int64
	if ttl > 0 {
		exp = time.Now().Add(ttl).UnixMilli()
	}
	m.mu.Lock()
	m.risks[kind+":"+id] = expiringRisk{entry: entry, expiresAt: exp}
	m.mu.Unlock()
	return nil
}

func (m *MemoryStore) UpdateTelemetryRisk(_ context.Context, sessionID, deviceFP string, entry model.RiskEntry, ttl time.Duration) error {
	nowMs := time.Now().UnixMilli()
	entry.Present = true
	entry.HasBeacon = true
	if entry.UpdatedAt == 0 {
		entry.UpdatedAt = nowMs
	}
	entry.DeviceFP = deviceFP
	var exp int64
	if ttl > 0 {
		exp = time.Now().Add(ttl).UnixMilli()
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if sessionID != "" {
		existing := m.getRiskLocked("session:"+sessionID, nowMs)
		merged := mergeBeaconWithAuthoritative(existing, entry)
		m.risks["session:"+sessionID] = expiringRisk{entry: merged, expiresAt: exp}
	}
	if deviceFP != "" {
		existing := m.getRiskLocked("device:"+deviceFP, nowMs)
		merged := mergeBeaconWithAuthoritative(existing, entry)
		m.risks["device:"+deviceFP] = expiringRisk{entry: merged, expiresAt: exp}
	}
	return nil
}

func mergeBeaconWithAuthoritative(existing, incoming model.RiskEntry) model.RiskEntry {
	if !existing.Present {
		return incoming
	}
	// Preserve higher-tier adjudications (human_feedback, llm, graph) or existing honeypot trap hits.
	if existing.Source == "human_feedback" || existing.Source == "llm" || existing.Source == "graph" ||
		(existing.Source == "edge" && existing.Reason == "honeypot_trap_hit") {
		keep := existing
		keep.HasBeacon = true
		keep.PointerEntropy = incoming.PointerEntropy
		keep.ScrollEntropy = incoming.ScrollEntropy
		keep.Webdriver = incoming.Webdriver
		keep.CDPArtifacts = incoming.CDPArtifacts
		keep.SoftwareGL = incoming.SoftwareGL
		if incoming.DeviceFP != "" {
			keep.DeviceFP = incoming.DeviceFP
		}
		return keep
	}
	return incoming
}

func (m *MemoryStore) GetRegistryAgent(_ context.Context, agentID string) (*model.AgentKeyRecord, error) {
	m.mu.RLock()
	rec, ok := m.agents[agentID]
	m.mu.RUnlock()
	if !ok {
		return nil, nil
	}
	return &rec, nil
}

func (m *MemoryStore) SetRegistryAgent(_ context.Context, rec model.AgentKeyRecord) error {
	m.mu.Lock()
	m.agents[rec.AgentID] = rec
	m.mu.Unlock()
	return nil
}

func (m *MemoryStore) EmitEvents(_ context.Context, events []model.EdgeEvent) error {
	if len(events) == 0 {
		return nil
	}
	m.mu.Lock()
	for _, ev := range events {
		m.events = append(m.events, ev)
		if len(m.events) > 200 {
			m.events = m.events[len(m.events)-200:]
		}
		if ev.EventType == "http" {
			m.totals["total_requests"]++
			m.totals["class:"+ev.Classification]++
			m.totals["action:"+ev.Action]++
			m.totals["latency_us_sum"] += ev.EdgeLatencyUs
			m.totals["latency_count"]++
		}
	}
	m.mu.Unlock()
	return nil
}

// SnapshotEvents returns a copy of recent emitted events (useful for tests).
func (m *MemoryStore) SnapshotEvents() []model.EdgeEvent {
	m.mu.RLock()
	out := make([]model.EdgeEvent, len(m.events))
	copy(out, m.events)
	m.mu.RUnlock()
	return out
}

// SnapshotTotals returns a copy of accumulated totals (useful for tests).
func (m *MemoryStore) SnapshotTotals() map[string]int64 {
	m.mu.RLock()
	out := make(map[string]int64, len(m.totals))
	for k, v := range m.totals {
		out[k] = v
	}
	m.mu.RUnlock()
	return out
}

func (m *MemoryStore) Close() error { return nil }
