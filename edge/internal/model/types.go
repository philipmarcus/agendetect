package model

// Traffic classifications per shared/CONTRACTS.md Section 1.
const (
	ClassHuman           = "human"
	ClassVerifiedAgent   = "verified_agent"
	ClassUnverifiedAgent = "unverified_agent"
	ClassScraperSwarm    = "scraper_swarm"
)

// Governance actions per shared/CONTRACTS.md Section 1.
const (
	ActionAllow     = "ALLOW"
	ActionServeLite = "SERVE_LITE"
	ActionThrottle  = "THROTTLE"
	ActionChallenge = "CHALLENGE"
	ActionBlock     = "BLOCK"
)

// IsValidAction checks whether a string is one of the 5 canonical governance actions.
func IsValidAction(a string) bool {
	switch a {
	case ActionAllow, ActionServeLite, ActionThrottle, ActionChallenge, ActionBlock:
		return true
	default:
		return false
	}
}

// IsValidClass checks whether a string is one of the 4 canonical classifications.
func IsValidClass(c string) bool {
	switch c {
	case ClassHuman, ClassVerifiedAgent, ClassUnverifiedAgent, ClassScraperSwarm:
		return true
	default:
		return false
	}
}

// Policy represents ag:config:policy in Redis.
type Policy struct {
	ShadowMode        bool              `json:"shadow_mode"`
	AmbiguousLow      float64           `json:"ambiguous_low"`
	AmbiguousHigh     float64           `json:"ambiguous_high"`
	ThrottleThreshold float64           `json:"throttle_threshold"`
	BlockThreshold    float64           `json:"block_threshold"`
	TarpitMs          int               `json:"tarpit_ms"`
	ActionMatrix      map[string]string `json:"action_matrix,omitempty"`
}

// DefaultPolicy returns the canonical default policy from CONTRACTS.md Section 5.
func DefaultPolicy() Policy {
	return Policy{
		ShadowMode:        false,
		AmbiguousLow:      0.40,
		AmbiguousHigh:     0.75,
		ThrottleThreshold: 0.62,
		BlockThreshold:    0.88,
		TarpitMs:          350,
		ActionMatrix:      map[string]string{},
	}
}

// RiskEntry represents a cached entity risk record in ag:risk:{ip,ja4,device,session,agent}:<id>.
type RiskEntry struct {
	Present        bool    `json:"present"`
	Score          float64 `json:"score"`
	Classification string  `json:"classification"`
	Source         string  `json:"source"`
	Reason         string  `json:"reason"`
	ClusterID      string  `json:"cluster_id,omitempty"`
	RuleAction     string  `json:"rule_action,omitempty"`
	UpdatedAt      int64   `json:"updated_at"`

	// Optional cached browser telemetry fields (stored on session/device risk hashes).
	HasBeacon      bool    `json:"has_beacon,omitempty"`
	PointerEntropy float64 `json:"pointer_entropy,omitempty"`
	ScrollEntropy  float64 `json:"scroll_entropy,omitempty"`
	Webdriver      bool    `json:"webdriver,omitempty"`
	CDPArtifacts   bool    `json:"cdp_artifacts,omitempty"`
	SoftwareGL     bool    `json:"software_gl,omitempty"`
	DeviceFP       string  `json:"device_fp,omitempty"`
}

// AgentKeyRecord represents an Ed25519 agent registry entry from agent-keys.public.json or ag:registry:agents.
type AgentKeyRecord struct {
	AgentID         string `json:"agent_id"`
	Operator        string `json:"operator"`
	AgentName       string `json:"agent_name"`
	Purpose         string `json:"purpose"`
	MaxRPS          int    `json:"max_rps"`
	Contact         string `json:"contact,omitempty"`
	Alg             string `json:"alg,omitempty"`
	PublicKeyHex    string `json:"public_key_hex"`
	PublicKeyB64URL string `json:"public_key_b64url,omitempty"`
}

// AgentKeysFile matches shared/agent-keys.public.json.
type AgentKeysFile struct {
	Keys []AgentKeyRecord `json:"keys"`
}

// AgentIdentityClaims matches the Base64URL-encoded JSON in the Agent-Identity HTTP header.
type AgentIdentityClaims struct {
	AgentID   string  `json:"agent_id"`
	Operator  string  `json:"operator"`
	AgentName string  `json:"agent_name"`
	Purpose   string  `json:"purpose"`
	MaxRPS    float64 `json:"max_rps"`
	TS        int64   `json:"ts"`
	Nonce     string  `json:"nonce"`
}

// VerifiedAgentInfo is exposed in /api/v1/inspect & /api/v1/evaluate responses.
type VerifiedAgentInfo struct {
	AgentID   string  `json:"agent_id"`
	Operator  string  `json:"operator"`
	AgentName string  `json:"agent_name"`
	Purpose   string  `json:"purpose"`
	MaxRPS    float64 `json:"max_rps"`
}

// TelemetrySignals matches CONTRACTS.md Section 3 signals object.
type TelemetrySignals struct {
	PointerEntropy  float64 `json:"pointer_entropy"`
	PointerEvents   int     `json:"pointer_events"`
	ScrollEntropy   float64 `json:"scroll_entropy"`
	ScrollEvents    int     `json:"scroll_events"`
	KeypressCadence bool    `json:"keypress_cadence"`
	Webdriver       bool    `json:"webdriver"`
	CDPArtifacts    bool    `json:"cdp_artifacts"`
	HeadlessUA      bool    `json:"headless_ua"`
	WebGLRenderer   string  `json:"webgl_renderer"`
	SoftwareGL      bool    `json:"software_gl"`
	LanguagesCount  int     `json:"languages_count"`
	PluginsCount    int     `json:"plugins_count"`
	HWConcurrency   int     `json:"hw_concurrency"`
	ScreenMatch     bool    `json:"screen_match"`
	DOMHydrationMs  int     `json:"dom_hydration_ms"`
}

// TelemetryPayload matches POST /_ag/telemetry JSON body from CONTRACTS.md Section 3.
type TelemetryPayload struct {
	SiteID    string           `json:"site_id"`
	SessionID string           `json:"session_id"`
	DeviceFP  string           `json:"device_fp"`
	TS        int64            `json:"ts"`
	Path      string           `json:"path"`
	Signals   TelemetrySignals `json:"signals"`
	SelfID    any              `json:"self_id"`
}

// SignalBreakdown holds structured diagnostic signals returned by inspect/evaluate.
type SignalBreakdown struct {
	RPS10s            float64 `json:"rps_10s"`
	RPS60s            float64 `json:"rps_60s"`
	SessionRPS10s     float64 `json:"session_rps_10s"`
	AgentRPS          float64 `json:"agent_rps,omitempty"`
	DistinctPaths     int     `json:"distinct_paths"`
	IntervalCV        float64 `json:"interval_cv,omitempty"`
	Metronomic        bool    `json:"metronomic,omitempty"`
	HeaderConsistency float64 `json:"header_consistency"`
	PointerEntropy    float64 `json:"pointer_entropy"`
	ScrollEntropy     float64 `json:"scroll_entropy,omitempty"`
	Webdriver         bool    `json:"webdriver"`
	SoftwareGL        bool    `json:"software_gl,omitempty"`
	HotCacheSource    string  `json:"hot_cache_source"`
	ClusterID         string  `json:"cluster_id,omitempty"`
}

// Decision is the complete output of Tier 1 Fast Edge evaluation.
type Decision struct {
	RequestID      string             `json:"request_id"`
	SessionID      string             `json:"session_id"`
	SiteID         string             `json:"-"`
	IP             string             `json:"ip"`
	ASN            string             `json:"asn,omitempty"`
	ASNOrg         string             `json:"asn_org,omitempty"`
	JA4            string             `json:"ja4"`
	DeviceFP       string             `json:"device_fp"`
	Classification string             `json:"classification"`
	RiskScore      float64            `json:"risk_score"`
	Confidence     float64            `json:"confidence"`
	Action         string             `json:"action"`
	IntendedAction string             `json:"intended_action"`
	ShadowMode     bool               `json:"shadow_mode"`
	LatencyUs      int64              `json:"latency_us"`
	TarpitMs       int                `json:"-"`
	ExceedsHard429 bool               `json:"-"`
	VerifiedAgent  *VerifiedAgentInfo `json:"verified_agent"`
	Reasons        []string           `json:"reasons"`
	Signals        SignalBreakdown    `json:"signals"`
}

// EdgeEvent represents an event emitted asynchronously to Redis Streams, stats hashes, recent lists, and Pub/Sub.
type EdgeEvent struct {
	EventID        string   `json:"event_id"`
	RequestID      string   `json:"request_id"`
	TsMs           int64    `json:"ts_ms"`
	EventType      string   `json:"event_type"` // "http" | "telemetry"
	SiteID         string   `json:"site_id"`
	SessionID      string   `json:"session_id"`
	IP             string   `json:"ip"`
	ASN            string   `json:"asn"`
	ASNOrg         string   `json:"asn_org"`
	JA4            string   `json:"ja4"`
	DeviceFP       string   `json:"device_fp"`
	AgentID        string   `json:"agent_id"`
	AgentOperator  string   `json:"agent_operator"`
	AgentPurpose   string   `json:"agent_purpose"`
	AgentVerified  bool     `json:"agent_verified"`
	Method         string   `json:"method"`
	Path           string   `json:"path"`
	Status         int      `json:"status"`
	EdgeLatencyUs  int64    `json:"edge_latency_us"`
	LatencyUs      int64    `json:"latency_us"`
	RiskScore      float64  `json:"risk_score"`
	Classification string   `json:"classification"`
	Action         string   `json:"action"`
	IntendedAction string   `json:"intended_action"`
	ShadowMode     bool     `json:"shadow_mode"`
	UA             string   `json:"ua"`
	PointerEntropy float64  `json:"pointer_entropy"`
	ScrollEntropy  float64  `json:"scroll_entropy"`
	Webdriver      bool     `json:"webdriver"`
	SoftwareGL     bool     `json:"software_gl"`
	Reasons        []string `json:"reasons"`
	HotCacheSource string   `json:"hot_cache_source,omitempty"`
	AmbiguousLow   float64  `json:"-"`
	AmbiguousHigh  float64  `json:"-"`
}
