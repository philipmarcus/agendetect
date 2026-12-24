package store

import (
	"context"
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"

	"agendetect/edge/internal/model"
)

// HotPathInput contains identifiers for the single-roundtrip hot-path check.
type HotPathInput struct {
	Now       time.Time
	IP        string
	SessionID string
	JA4       string
	DeviceFP  string
	AgentID   string
	Path      string
}

// HotPathResult contains all volumetric counters, cadence stats, and cached risk records.
type HotPathResult struct {
	IPCount10s      float64
	IPCount60s      float64
	SessionCount10s float64
	SessionCount60s float64
	AgentRPS1s      float64

	DistinctPaths int
	IntervalCV    float64
	IntervalCount int
	MeanDeltaMs   float64
	Metronomic    bool

	EffectiveDeviceFP string

	RiskIP      model.RiskEntry
	RiskJA4     model.RiskEntry
	RiskSession model.RiskEntry
	RiskDevice  model.RiskEntry
	RiskAgent   model.RiskEntry
}

// Store abstracts Redis and the automatic in-memory fallback engine.
type Store interface {
	Mode() string
	Healthy(ctx context.Context) bool
	GetPolicy(ctx context.Context) model.Policy
	SetPolicy(ctx context.Context, p model.Policy) error
	EvaluateHotPath(ctx context.Context, in HotPathInput) (HotPathResult, error)
	SetRisk(ctx context.Context, kind, id string, entry model.RiskEntry, ttl time.Duration) error
	UpdateTelemetryRisk(ctx context.Context, sessionID, deviceFP string, entry model.RiskEntry, ttl time.Duration) error
	GetRegistryAgent(ctx context.Context, agentID string) (*model.AgentKeyRecord, error)
	SetRegistryAgent(ctx context.Context, rec model.AgentKeyRecord) error
	EmitEvents(ctx context.Context, events []model.EdgeEvent) error
	Close() error
}

// AnalyzeTimestamps computes interval jitter (coefficient of variation = stddev / mean)
// across recent request timestamps (in ms) to flag metronomic automated scraping.
func AnalyzeTimestamps(tsList []int64) (cv float64, count int, mean float64, metronomic bool) {
	if len(tsList) < 3 {
		return 0, 0, 0, false
	}
	deltas := make([]float64, 0, len(tsList)-1)
	for i := 1; i < len(tsList); i++ {
		d := float64(tsList[i] - tsList[i-1])
		// Ignore sub-20ms concurrent asset bursts and >30s idle pauses.
		if d >= 20 && d <= 30000 {
			deltas = append(deltas, d)
		}
	}
	count = len(deltas)
	if count < 3 {
		return 0, count, 0, false
	}
	var sum float64
	for _, d := range deltas {
		sum += d
	}
	mean = sum / float64(count)
	if mean <= 0 {
		return 0, count, 0, false
	}
	var sqDiff float64
	for _, d := range deltas {
		diff := d - mean
		sqDiff += diff * diff
	}
	stddev := math.Sqrt(sqDiff / float64(count))
	cv = stddev / mean
	// Automated loops (sleep(0.5), setInterval(1000)) exhibit very low CV (< 0.10) across >= 4 intervals.
	metronomic = count >= 4 && cv < 0.10 && mean <= 15000
	return cv, count, mean, metronomic
}

// ParseTimestampsCSV parses comma-separated millisecond timestamps.
func ParseTimestampsCSV(csv string) []int64 {
	if csv == "" {
		return nil
	}
	var out [8]int64
	n := 0
	start := 0
	for i := 0; i <= len(csv); i++ {
		if i == len(csv) || csv[i] == ',' {
			if i > start && n < len(out) {
				if v, err := strconv.ParseInt(csv[start:i], 10, 64); err == nil {
					out[n] = v
					n++
				}
			}
			start = i + 1
		}
	}
	res := make([]int64, n)
	copy(res, out[:n])
	return res
}

// ParsePolicyMap converts ag:config:policy hash fields into a Policy struct.
func ParsePolicyMap(m map[string]string) model.Policy {
	p := model.DefaultPolicy()
	if len(m) == 0 {
		return p
	}
	if v, ok := m["shadow_mode"]; ok {
		p.ShadowMode = v == "true" || v == "1"
	}
	if v, ok := m["ambiguous_low"]; ok {
		if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && f <= 1 {
			p.AmbiguousLow = f
		}
	}
	if v, ok := m["ambiguous_high"]; ok {
		if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && f <= 1 {
			p.AmbiguousHigh = f
		}
	}
	if v, ok := m["throttle_threshold"]; ok {
		if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && f <= 1 {
			p.ThrottleThreshold = f
		}
	}
	if v, ok := m["block_threshold"]; ok {
		if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && f <= 1 {
			p.BlockThreshold = f
		}
	}
	if v, ok := m["tarpit_ms"]; ok {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			if n > 1500 {
				n = 1500
			}
			p.TarpitMs = n
		}
	}
	if raw, ok := m["action_matrix"]; ok && strings.TrimSpace(raw) != "" {
		var matrix map[string]string
		if err := json.Unmarshal([]byte(raw), &matrix); err == nil && matrix != nil {
			clean := make(map[string]string, len(matrix))
			for k, act := range matrix {
				upper := strings.ToUpper(strings.TrimSpace(act))
				if model.IsValidAction(upper) {
					clean[k] = upper
				}
			}
			p.ActionMatrix = clean
		}
	}
	return p
}

// ParseRiskPairs converts flat Redis HGETALL [k1, v1, k2, v2, ...] pairs into a RiskEntry.
func ParseRiskPairs(pairs []any) model.RiskEntry {
	if len(pairs) < 2 {
		return model.RiskEntry{}
	}
	e := model.RiskEntry{Present: true}
	for i := 0; i+1 < len(pairs); i += 2 {
		k, ok1 := pairs[i].(string)
		v, ok2 := pairs[i+1].(string)
		if !ok1 || !ok2 {
			continue
		}
		applyRiskField(&e, k, v)
	}
	return e
}

// ParseRiskMap converts a string map into a RiskEntry.
func ParseRiskMap(m map[string]string) model.RiskEntry {
	if len(m) == 0 {
		return model.RiskEntry{}
	}
	e := model.RiskEntry{Present: true}
	for k, v := range m {
		applyRiskField(&e, k, v)
	}
	return e
}

func applyRiskField(e *model.RiskEntry, k, v string) {
	switch k {
	case "score":
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			e.Score = f
		}
	case "classification":
		e.Classification = v
	case "source":
		e.Source = v
	case "reason":
		e.Reason = v
	case "cluster_id":
		e.ClusterID = v
	case "rule_action":
		e.RuleAction = strings.ToUpper(v)
	case "updated_at":
		if ts, err := strconv.ParseInt(v, 10, 64); err == nil {
			e.UpdatedAt = ts
		}
	case "has_beacon":
		e.HasBeacon = v == "1" || v == "true"
	case "pointer_entropy":
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			e.PointerEntropy = f
		}
	case "scroll_entropy":
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			e.ScrollEntropy = f
		}
	case "webdriver":
		e.Webdriver = v == "1" || v == "true"
	case "cdp_artifacts":
		e.CDPArtifacts = v == "1" || v == "true"
	case "software_gl":
		e.SoftwareGL = v == "1" || v == "true"
	case "device_fp":
		e.DeviceFP = v
	}
}

// RiskEntryToFields converts a RiskEntry to Redis hash field/value pairs.
func RiskEntryToFields(e model.RiskEntry) map[string]any {
	m := map[string]any{
		"score":          strconv.FormatFloat(e.Score, 'f', 4, 64),
		"classification": e.Classification,
		"source":         e.Source,
		"reason":         e.Reason,
		"updated_at":     strconv.FormatInt(e.UpdatedAt, 10),
	}
	if e.ClusterID != "" {
		m["cluster_id"] = e.ClusterID
	}
	if e.RuleAction != "" {
		m["rule_action"] = e.RuleAction
	}
	if e.HasBeacon {
		m["has_beacon"] = "1"
		m["pointer_entropy"] = strconv.FormatFloat(e.PointerEntropy, 'f', 4, 64)
		m["scroll_entropy"] = strconv.FormatFloat(e.ScrollEntropy, 'f', 4, 64)
		m["webdriver"] = boolStr01(e.Webdriver)
		m["cdp_artifacts"] = boolStr01(e.CDPArtifacts)
		m["software_gl"] = boolStr01(e.SoftwareGL)
	}
	if e.DeviceFP != "" {
		m["device_fp"] = e.DeviceFP
	}
	return m
}

func boolStr01(b bool) string {
	if b {
		return "1"
	}
	return "0"
}
