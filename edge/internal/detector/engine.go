package detector

import (
	"context"
	"math"
	"net/http"
	"strings"
	"time"

	"agendetect/edge/internal/config"
	"agendetect/edge/internal/model"
	"agendetect/edge/internal/selfid"
	"agendetect/edge/internal/store"
)

// Engine performs <5ms Tier 1 Fast Edge request classification and governance decisioning.
type Engine struct {
	cfg      config.Config
	store    store.Store
	verifier *selfid.Verifier
}

// NewEngine wires config, store, and Ed25519 self-ID verifier.
func NewEngine(cfg config.Config, st store.Store, verifier *selfid.Verifier) *Engine {
	return &Engine{
		cfg:      cfg,
		store:    st,
		verifier: verifier,
	}
}

// Evaluate classifies an incoming HTTP request and computes its governance action.
func (e *Engine) Evaluate(ctx context.Context, r *http.Request) (model.Decision, RequestMeta) {
	start := time.Now()
	meta := ExtractRequestMeta(r, e.cfg.SimulatorSecret, e.cfg.DefaultSiteID)
	reqID := FastID("req_")
	policy := e.store.GetPolicy(ctx)

	// Step 1: Self-Identification Verifier (RFC 9421 / Ed25519)
	sidRes := e.verifier.Verify(ctx, r, start)
	agentID := ""
	if sidRes.Verified && sidRes.Agent != nil {
		agentID = sidRes.Agent.AgentID
	}

	// Step 2: Single-roundtrip Volumetric + Cadence + Hot-Cache read
	hot, _ := e.store.EvaluateHotPath(ctx, store.HotPathInput{
		Now:       start,
		IP:        meta.IP,
		SessionID: meta.SessionID,
		JA4:       meta.JA4,
		DeviceFP:  meta.DeviceFP,
		AgentID:   agentID,
		Path:      cleanPath(r),
	})
	if meta.DeviceFP == "" && hot.EffectiveDeviceFP != "" {
		meta.DeviceFP = hot.EffectiveDeviceFP
	}

	ipRPS10s := round2(hot.IPCount10s / 10.0)
	ipRPS60s := round2(hot.IPCount60s / 60.0)
	sesRPS10s := round2(hot.SessionCount10s / 10.0)
	maxRPS10s := math.Max(ipRPS10s, sesRPS10s)

	signals := model.SignalBreakdown{
		RPS10s:         ipRPS10s,
		RPS60s:         ipRPS60s,
		SessionRPS10s:  sesRPS10s,
		AgentRPS:       round2(hot.AgentRPS1s),
		DistinctPaths:  hot.DistinctPaths,
		IntervalCV:     round2(hot.IntervalCV),
		Metronomic:     hot.Metronomic,
		HotCacheSource: "none",
	}

	// Attach cached beacon telemetry signals if present on session or device.
	beacon := pickBeaconSignals(hot.RiskSession, hot.RiskDevice)
	if beacon.HasBeacon {
		signals.PointerEntropy = round2(beacon.PointerEntropy)
		signals.ScrollEntropy = round2(beacon.ScrollEntropy)
		signals.Webdriver = beacon.Webdriver
		signals.SoftwareGL = beacon.SoftwareGL
	}

	// Branch A: Forged / Invalid Agent-Identity or Agent-Signature
	if sidRes.Present && !sidRes.Verified {
		reasons := []string{"invalid_agent_signature"}
		if sidRes.SecondaryReason != "" {
			reasons = append(reasons, sidRes.SecondaryReason)
		}
		signals.HeaderConsistency = 0.10
		intended := mapAction(model.ClassUnverifiedAgent, 0.91, "", true, false, maxRPS10s > 25.0, policy)
		enforced := intended
		if policy.ShadowMode {
			enforced = model.ActionAllow
		}
		return model.Decision{
			RequestID:      reqID,
			SessionID:      meta.SessionID,
			SiteID:         meta.SiteID,
			IP:             meta.IP,
			ASN:            meta.ASN,
			ASNOrg:         meta.ASNOrg,
			JA4:            meta.JA4,
			DeviceFP:       meta.DeviceFP,
			Classification: model.ClassUnverifiedAgent,
			RiskScore:      0.91,
			Confidence:     0.97,
			Action:         enforced,
			IntendedAction: intended,
			ShadowMode:     policy.ShadowMode,
			LatencyUs:      maxInt64(1, time.Since(start).Microseconds()),
			TarpitMs:       clampTarpit(policy.TarpitMs),
			ExceedsHard429: maxRPS10s > 25.0,
			VerifiedAgent:  nil,
			Reasons:        reasons,
			Signals:        signals,
		}, meta
	}

	// Branch B: Cryptographically Verified Self-Identified Agent
	if sidRes.Present && sidRes.Verified && sidRes.Agent != nil {
		signals.HeaderConsistency = 1.0
		// Check if human_feedback explicitly overrode this agent in ag:risk:agent:<id>
		if hot.RiskAgent.Present && hot.RiskAgent.Source == "human_feedback" && model.IsValidAction(hot.RiskAgent.RuleAction) {
			signals.HotCacheSource = "agent"
			intended := hot.RiskAgent.RuleAction
			enforced := intended
			if policy.ShadowMode {
				enforced = model.ActionAllow
			}
			return model.Decision{
				RequestID:      reqID,
				SessionID:      meta.SessionID,
				SiteID:         meta.SiteID,
				IP:             meta.IP,
				ASN:            meta.ASN,
				ASNOrg:         meta.ASNOrg,
				JA4:            meta.JA4,
				DeviceFP:       meta.DeviceFP,
				Classification: model.ClassVerifiedAgent,
				RiskScore:      round2(hot.RiskAgent.Score),
				Confidence:     0.99,
				Action:         enforced,
				IntendedAction: intended,
				ShadowMode:     policy.ShadowMode,
				LatencyUs:      maxInt64(1, time.Since(start).Microseconds()),
				TarpitMs:       clampTarpit(policy.TarpitMs),
				ExceedsHard429: maxRPS10s > 25.0,
				VerifiedAgent:  sidRes.Agent,
				Reasons:        []string{"valid_ed25519_agent_signature", "human_feedback_override"},
				Signals:        signals,
			}, meta
		}

		reasons := []string{"valid_ed25519_agent_signature"}
		intended := model.ActionAllow
		if act, ok := policy.ActionMatrix[model.ClassVerifiedAgent]; ok && model.IsValidAction(act) {
			intended = act
		}
		hard429 := false
		if hot.AgentRPS1s > sidRes.Agent.MaxRPS {
			intended = model.ActionThrottle
			reasons = append(reasons, "exceeded_declared_max_rps")
			hard429 = hot.AgentRPS1s > (sidRes.Agent.MaxRPS*2.0) || maxRPS10s > 25.0
		} else {
			reasons = append(reasons, "within_declared_max_rps")
		}
		enforced := intended
		if policy.ShadowMode {
			enforced = model.ActionAllow
		}
		return model.Decision{
			RequestID:      reqID,
			SessionID:      meta.SessionID,
			SiteID:         meta.SiteID,
			IP:             meta.IP,
			ASN:            meta.ASN,
			ASNOrg:         meta.ASNOrg,
			JA4:            meta.JA4,
			DeviceFP:       meta.DeviceFP,
			Classification: model.ClassVerifiedAgent,
			RiskScore:      0.04,
			Confidence:     0.99,
			Action:         enforced,
			IntendedAction: intended,
			ShadowMode:     policy.ShadowMode,
			LatencyUs:      maxInt64(1, time.Since(start).Microseconds()),
			TarpitMs:       clampTarpit(policy.TarpitMs),
			ExceedsHard429: hard429,
			VerifiedAgent:  sidRes.Agent,
			Reasons:        reasons,
			Signals:        signals,
		}, meta
	}

	// Branch C: Browser Heuristics + Volumetric + Beacon + Tier 2/3 Hot-Cache
	uaRes := analyzeUAAndHeaders(r)
	signals.HeaderConsistency = uaRes.consistency
	score := uaRes.score
	reasons := make([]string, 0, 6)
	reasons = append(reasons, uaRes.reasons...)

	// Volumetric & cadence behavioral signals
	volumetricCap := policy.BlockThreshold - 0.03
	if volumetricCap < policy.ThrottleThreshold {
		volumetricCap = policy.ThrottleThreshold
	}
	hadVolumetricBoost := false
	if maxRPS10s > 25.0 {
		score += 0.52
		hadVolumetricBoost = true
		reasons = append(reasons, "extreme_volumetric_rps")
	} else if maxRPS10s > 10.0 {
		score += 0.22
		hadVolumetricBoost = true
		reasons = append(reasons, "high_volumetric_rps")
	} else if maxRPS10s > 4.0 {
		score += 0.12
		hadVolumetricBoost = true
		reasons = append(reasons, "elevated_request_rate")
	}

	if hot.SessionCount60s > 100 {
		score += 0.10
		hadVolumetricBoost = true
		reasons = append(reasons, "sustained_high_60s_volume")
	}

	if hot.Metronomic {
		score += 0.16
		reasons = append(reasons, "metronomic_low_jitter_cadence")
	}

	if hot.DistinctPaths >= 12 && hot.SessionCount60s >= 12 {
		score += 0.12
		reasons = append(reasons, "rapid_distinct_path_sweep")
	}

	if !uaRes.isCLI && isHostingASNOrg(meta.ASNOrg) {
		score += 0.08
		reasons = append(reasons, "datacenter_asn_browser_ua")
	}

	// Keep pure volumetric surges in the THROTTLE/429 band rather than 403 BLOCK
	// unless beacon/trap/graph/LLM signals independently justify BLOCK.
	if hadVolumetricBoost && uaRes.score < policy.BlockThreshold && score > volumetricCap {
		score = volumetricCap
	}

	// Incorporate cached Telemetry Beacon signals
	if beacon.HasBeacon {
		signals.HotCacheSource = "session"
		if beacon.Webdriver {
			score = math.Max(score+0.35, 0.86)
			reasons = append(reasons, "navigator_webdriver_detected")
		}
		if beacon.CDPArtifacts {
			score = math.Max(score+0.30, 0.84)
			reasons = append(reasons, "cdp_automation_artifacts")
		}
		if beacon.SoftwareGL {
			score += 0.20
			reasons = append(reasons, "software_webgl_renderer")
		}
		if !beacon.Webdriver && !beacon.CDPArtifacts && beacon.PointerEntropy >= 1.5 {
			score -= 0.14
			reasons = append(reasons, "high_pointer_entropy_beacon")
		} else if beacon.PointerEntropy > 0 && beacon.PointerEntropy < 0.45 {
			score += 0.18
			reasons = append(reasons, "synthetic_low_pointer_entropy")
		}
	}

	// Incorporate Tier 1 edge traps (e.g., honeypot /_ag/trap)
	trapHit := false
	if hot.RiskSession.Present && hot.RiskSession.Source == "edge" && hot.RiskSession.Reason == "honeypot_trap_hit" {
		if hot.RiskSession.Score > score {
			score = hot.RiskSession.Score
		}
		signals.HotCacheSource = "session"
		reasons = appendUnique(reasons, "honeypot_trap_hit")
		trapHit = true
	}
	if hot.RiskIP.Present && hot.RiskIP.Source == "edge" && hot.RiskIP.Score > score {
		score = hot.RiskIP.Score
		signals.HotCacheSource = "ip"
		if hot.RiskIP.Reason != "" {
			reasons = appendUnique(reasons, hot.RiskIP.Reason)
		}
		if hot.RiskIP.Reason == "honeypot_trap_hit" {
			trapHit = true
		}
	}

	// Check _ag_clearance HMAC cookie from Challenge handshake
	hasClearance := VerifyClearanceCookie(r, e.cfg.ClearanceSecret, meta.SessionID, start)
	if hasClearance && !trapHit && !beacon.Webdriver && !beacon.CDPArtifacts {
		reasons = appendUnique(reasons, "valid_clearance_cookie")
		if score < policy.BlockThreshold {
			score = math.Min(score, 0.24)
		}
	}

	score = clampScore(score)
	classification := model.ClassHuman
	if score >= 0.45 || uaRes.isBot || (uaRes.spoofedBrowser && !hasClearance) {
		classification = model.ClassUnverifiedAgent
	}

	// Step 3: Authoritative Tier 2 (Graph) / Tier 3 (LLM) / Human Feedback Override
	ruleAction := ""
	if winner, kind, ok := selectAuthoritativeOverride(hot); ok {
		score = clampScore(winner.Score)
		if model.IsValidClass(winner.Classification) {
			classification = winner.Classification
		} else if score >= 0.45 {
			classification = model.ClassUnverifiedAgent
		} else {
			classification = model.ClassHuman
		}
		signals.HotCacheSource = kind
		if winner.ClusterID != "" {
			signals.ClusterID = winner.ClusterID
		}
		if model.IsValidAction(winner.RuleAction) {
			ruleAction = winner.RuleAction
		}
		reasons = appendUnique(reasons, "tier_override:"+winner.Source)
		if winner.Reason != "" {
			reasons = appendUnique(reasons, winner.Reason)
		}
	}

	score = round2(score)
	confidence := computeConfidence(score, beacon.HasBeacon, signals.HotCacheSource)

	exceedsHard429 := maxRPS10s > 25.0
	intended := mapAction(classification, score, ruleAction, uaRes.isCLI, hasClearance, exceedsHard429, policy)
	enforced := intended
	if policy.ShadowMode {
		enforced = model.ActionAllow
	}

	if len(reasons) == 0 {
		reasons = []string{"baseline_traffic"}
	}

	return model.Decision{
		RequestID:      reqID,
		SessionID:      meta.SessionID,
		SiteID:         meta.SiteID,
		IP:             meta.IP,
		ASN:            meta.ASN,
		ASNOrg:         meta.ASNOrg,
		JA4:            meta.JA4,
		DeviceFP:       meta.DeviceFP,
		Classification: classification,
		RiskScore:      score,
		Confidence:     confidence,
		Action:         enforced,
		IntendedAction: intended,
		ShadowMode:     policy.ShadowMode,
		LatencyUs:      maxInt64(1, time.Since(start).Microseconds()),
		TarpitMs:       clampTarpit(policy.TarpitMs),
		ExceedsHard429: maxRPS10s > 25.0,
		VerifiedAgent:  nil,
		Reasons:        reasons,
		Signals:        signals,
	}, meta
}

// ScoreTelemetry evaluates a browser SDK beacon payload (CONTRACTS.md Section 3) into a RiskEntry.
func (e *Engine) ScoreTelemetry(p model.TelemetryPayload) (model.RiskEntry, []string) {
	s := p.Signals
	score := 0.14
	reasons := make([]string, 0, 5)

	if s.Webdriver {
		score = math.Max(score+0.74, 0.89)
		reasons = append(reasons, "navigator_webdriver_detected")
	}
	if s.CDPArtifacts {
		score = math.Max(score+0.70, 0.86)
		reasons = append(reasons, "cdp_automation_artifacts")
	}
	if s.HeadlessUA {
		score = math.Max(score+0.64, 0.82)
		reasons = append(reasons, "headless_ua_beacon")
	}
	if s.SoftwareGL || isSoftwareWebGL(s.WebGLRenderer) {
		score += 0.24
		reasons = append(reasons, "software_webgl_renderer")
	}
	if s.LanguagesCount == 0 {
		score += 0.12
		reasons = append(reasons, "zero_navigator_languages")
	}
	if !s.ScreenMatch && s.DOMHydrationMs > 0 {
		score += 0.10
		reasons = append(reasons, "viewport_screen_mismatch")
	}

	// Evaluate human vs synthetic pointer/scroll entropy
	if s.PointerEvents >= 8 && s.PointerEntropy < 0.45 {
		score += 0.28
		reasons = append(reasons, "synthetic_linear_pointer_entropy")
	} else if s.PointerEvents == 0 && s.ScrollEvents == 0 {
		score += 0.12
		reasons = append(reasons, "zero_interaction_events")
	} else if s.PointerEntropy >= 1.5 && s.PointerEvents >= 5 && !s.Webdriver && !s.CDPArtifacts && !s.HeadlessUA {
		score -= 0.08
		reasons = append(reasons, "high_pointer_entropy_beacon")
	}

	if s.ScrollEntropy >= 1.0 && s.ScrollEvents >= 3 && !s.Webdriver && !s.CDPArtifacts {
		score -= 0.03
		reasons = appendUnique(reasons, "natural_scroll_entropy")
	}

	score = round2(clampScore(score))
	class := model.ClassHuman
	if score >= 0.45 {
		class = model.ClassUnverifiedAgent
	}
	if len(reasons) == 0 {
		reasons = append(reasons, "clean_browser_telemetry")
	}

	entry := model.RiskEntry{
		Present:        true,
		Score:          score,
		Classification: class,
		Source:         "edge",
		Reason:         reasons[0],
		UpdatedAt:      time.Now().UnixMilli(),
		HasBeacon:      true,
		PointerEntropy: s.PointerEntropy,
		ScrollEntropy:  s.ScrollEntropy,
		Webdriver:      s.Webdriver || s.HeadlessUA,
		CDPArtifacts:   s.CDPArtifacts,
		SoftwareGL:     s.SoftwareGL || isSoftwareWebGL(s.WebGLRenderer),
		DeviceFP:       p.DeviceFP,
	}
	return entry, reasons
}

type uaAnalysis struct {
	score          float64
	consistency    float64
	isBot          bool
	isCLI          bool
	spoofedBrowser bool
	reasons        []string
}

func analyzeUAAndHeaders(r *http.Request) uaAnalysis {
	ua := strings.TrimSpace(r.UserAgent())
	if ua == "" {
		return uaAnalysis{
			score:       0.78,
			consistency: 0.10,
			isBot:       true,
			isCLI:       true,
			reasons:     []string{"missing_user_agent"},
		}
	}

	uaLower := strings.ToLower(ua)

	// 1. Headless browser automation signatures (0.82 - 0.85)
	headlessTokens := []string{
		"headlesschrome", "phantomjs", "playwright", "puppeteer", "selenium", "cypress/", "splash/",
	}
	for _, tok := range headlessTokens {
		if strings.Contains(uaLower, tok) {
			return uaAnalysis{
				score:       0.84,
				consistency: 0.20,
				isBot:       true,
				isCLI:       false,
				reasons:     []string{"headless_browser_ua"},
			}
		}
	}

	// 2. CLI / HTTP client libraries & scraping frameworks (0.74 - 0.82)
	cliTokens := []string{
		"curl/", "python-requests", "python-httpx", "httpx/", "go-http-client",
		"scrapy", "wget/", "aiohttp", "python-urllib", "urllib3", "okhttp",
		"axios/", "node-fetch", "undici", "libwww-perl", "java/", "colly", "mechanize",
	}
	for _, tok := range cliTokens {
		if strings.Contains(uaLower, tok) || uaLower == strings.TrimSuffix(tok, "/") {
			return uaAnalysis{
				score:       0.79,
				consistency: 0.25,
				isBot:       true,
				isCLI:       true,
				reasons:     []string{"automated_cli_user_agent"},
			}
		}
	}

	// 3. Unsigned AI crawler UAs omitting Agent-Identity signature (0.74)
	aiCrawlerTokens := []string{
		"gptbot", "claudebot", "perplexitybot", "ccbot", "bytespider",
		"amazonbot", "anthropic-ai", "cohere-ai", "omgilibot", "chatgpt-user",
	}
	for _, tok := range aiCrawlerTokens {
		if strings.Contains(uaLower, tok) {
			return uaAnalysis{
				score:       0.74,
				consistency: 0.35,
				isBot:       true,
				isCLI:       true,
				reasons:     []string{"unsigned_ai_crawler_ua"},
			}
		}
	}

	// 4. Claimed Desktop / Mobile Browser UAs -> Verify modern Sec-Fetch / Sec-CH-UA / Accept-Language coherence
	isBrowserClaim := strings.Contains(uaLower, "mozilla/5.0") &&
		(strings.Contains(uaLower, "chrome/") ||
			strings.Contains(uaLower, "safari/") ||
			strings.Contains(uaLower, "firefox/") ||
			strings.Contains(uaLower, "edg/"))

	if isBrowserClaim {
		hasSecFetch := r.Header.Get("Sec-Fetch-Mode") != "" || r.Header.Get("Sec-Fetch-Site") != ""
		hasSecCHUA := r.Header.Get("Sec-CH-UA") != ""
		hasAcceptLang := r.Header.Get("Accept-Language") != ""
		isChromium := strings.Contains(uaLower, "chrome/") || strings.Contains(uaLower, "chromium/") || strings.Contains(uaLower, "edg/")
		isDesktop := !strings.Contains(uaLower, "mobile") && !strings.Contains(uaLower, "android") && !strings.Contains(uaLower, "iphone")

		if isChromium {
			// Real Chromium desktop browsers always attach Sec-Fetch-Mode, Sec-CH-UA, and Accept-Language.
			if hasSecFetch && (hasSecCHUA || !isDesktop) && hasAcceptLang {
				return uaAnalysis{
					score:       0.12,
					consistency: 0.96,
					reasons:     []string{"coherent_browser_sec_headers"},
				}
			}

			// Spoofed Chromium UA omitting browser headers -> calibrated to 0.58 - 0.72 (ideal ambiguous band!)
			score := 0.44
			consistency := 0.85
			reasons := []string{"spoofed_browser_header_mismatch"}
			if !hasSecFetch {
				score += 0.14
				consistency -= 0.32
				reasons = append(reasons, "missing_sec_fetch_mode")
			}
			if !hasSecCHUA {
				score += 0.08
				consistency -= 0.20
				reasons = append(reasons, "missing_sec_ch_ua")
			}
			if !hasAcceptLang {
				score += 0.06
				consistency -= 0.18
				reasons = append(reasons, "missing_accept_language")
			}
			if score < 0.58 {
				score = 0.58
			}
			return uaAnalysis{
				score:          score,
				consistency:    math.Max(0.15, round2(consistency)),
				isBot:          true,
				spoofedBrowser: true,
				reasons:        reasons,
			}
		}

		// Firefox / Safari claims (real Safari/Firefox send Sec-Fetch-Mode and Accept-Language, no Sec-CH-UA)
		if hasSecFetch && hasAcceptLang {
			return uaAnalysis{
				score:       0.12,
				consistency: 0.94,
				reasons:     []string{"coherent_browser_sec_headers"},
			}
		}
		score := 0.50
		consistency := 0.80
		reasons := []string{"spoofed_browser_header_mismatch"}
		if !hasSecFetch {
			score += 0.10
			consistency -= 0.30
			reasons = append(reasons, "missing_sec_fetch_mode")
		}
		if !hasAcceptLang {
			score += 0.10
			consistency -= 0.25
			reasons = append(reasons, "missing_accept_language")
		}
		if score < 0.58 {
			score = 0.58
		}
		return uaAnalysis{
			score:          score,
			consistency:    math.Max(0.15, round2(consistency)),
			isBot:          true,
			spoofedBrowser: true,
			reasons:        reasons,
		}
	}

	// 5. Generic non-browser UA without cryptographic self-identification
	return uaAnalysis{
		score:          0.60,
		consistency:    0.40,
		isBot:          true,
		isCLI:          true,
		spoofedBrowser: false,
		reasons:        []string{"unverified_non_browser_ua"},
	}
}

func selectAuthoritativeOverride(hot store.HotPathResult) (model.RiskEntry, string, bool) {
	type candidate struct {
		entry model.RiskEntry
		kind  string
	}
	candidates := []candidate{
		{hot.RiskSession, "session"},
		{hot.RiskDevice, "device"},
		{hot.RiskIP, "ip"},
		{hot.RiskJA4, "ja4"},
	}

	// 1. Human feedback has highest priority (most specific entity wins, even for whitelisting low scores).
	for _, c := range candidates {
		if c.entry.Present && c.entry.Source == "human_feedback" {
			return c.entry, c.kind, true
		}
	}

	// 2. Among Tier 3 ("llm") and Tier 2 ("graph") writebacks:
	// Prefer highest-risk cluster/verdict, breaking ties toward session-level LLM adjudication.
	var best model.RiskEntry
	var bestKind string
	found := false
	for _, c := range candidates {
		if !c.entry.Present {
			continue
		}
		if c.entry.Source != "llm" && c.entry.Source != "graph" {
			continue
		}
		if !found || c.entry.Score > best.Score || (c.entry.Source == "llm" && c.kind == "session" && c.entry.Score >= best.Score-0.10) {
			best = c.entry
			bestKind = c.kind
			found = true
		}
	}
	return best, bestKind, found
}

func mapAction(classification string, score float64, ruleAction string, isCLI, hasClearance, exceedsHard429 bool, policy model.Policy) string {
	if model.IsValidAction(ruleAction) {
		return ruleAction
	}

	// Critical risk >= block_threshold always blocks unless overridden by explicit ruleAction.
	if score >= policy.BlockThreshold {
		return model.ActionBlock
	}

	// Volumetric surge (> 25 RPS over 10s) below block_threshold maps to THROTTLE (which serves 429 Too Many Requests).
	if exceedsHard429 && score >= policy.ThrottleThreshold {
		return model.ActionThrottle
	}

	// Explicit policy action_matrix override for non-human classifications.
	if classification != model.ClassHuman {
		if override, ok := policy.ActionMatrix[classification]; ok && model.IsValidAction(override) {
			return override
		}
	} else if override, ok := policy.ActionMatrix[model.ClassHuman]; ok && model.IsValidAction(override) && override != model.ActionAllow {
		return override
	}

	if classification == model.ClassScraperSwarm {
		return model.ActionBlock
	}

	// Score between throttle_threshold and block_threshold:
	// Challenge browser-like UAs lacking clearance in the upper band; throttle CLI clients or moderate scores.
	if score >= policy.ThrottleThreshold {
		challengeCutoff := (policy.ThrottleThreshold + policy.BlockThreshold) / 2.0
		if !isCLI && !hasClearance && score >= challengeCutoff {
			return model.ActionChallenge
		}
		return model.ActionThrottle
	}

	// Ambiguous middle band (e.g. 0.40 - 0.62): serve lightweight/markdown content while Tier 3 adjudicates.
	if score >= policy.AmbiguousLow && classification != model.ClassHuman {
		return model.ActionServeLite
	}

	return model.ActionAllow
}

func pickBeaconSignals(ses, dev model.RiskEntry) model.RiskEntry {
	if ses.Present && ses.HasBeacon {
		return ses
	}
	if dev.Present && dev.HasBeacon {
		return dev
	}
	return model.RiskEntry{}
}

func computeConfidence(score float64, hasBeacon bool, cacheSource string) float64 {
	if cacheSource != "none" && cacheSource != "" {
		return 0.94
	}
	// Distance from 0.52 center of ambiguity increases confidence.
	dist := math.Abs(score - 0.52)
	conf := 0.58 + dist*0.82
	if hasBeacon {
		conf += 0.08
	}
	if conf > 0.98 {
		conf = 0.98
	}
	if conf < 0.51 {
		conf = 0.51
	}
	return round2(conf)
}

func isHostingASNOrg(org string) bool {
	if org == "" {
		return false
	}
	l := strings.ToLower(org)
	tokens := []string{
		"amazon", "aws", "google cloud", "digitalocean", "hetzner", "ovh",
		"linode", "akamai connected", "choopa", "vultr", "leaseweb", "azure",
		"microsoft", "datacamp", "m247", "contabo", "scaleway",
	}
	for _, t := range tokens {
		if strings.Contains(l, t) {
			return true
		}
	}
	return false
}

func isSoftwareWebGL(renderer string) bool {
	if renderer == "" {
		return false
	}
	l := strings.ToLower(renderer)
	return strings.Contains(l, "swiftshader") ||
		strings.Contains(l, "llvmpipe") ||
		strings.Contains(l, "software") ||
		strings.Contains(l, "mesa offscreen")
}

func cleanPath(r *http.Request) string {
	if r == nil || r.URL == nil || r.URL.Path == "" {
		return "/"
	}
	return r.URL.Path
}

func clampScore(s float64) float64 {
	if s < 0.02 {
		return 0.02
	}
	if s > 0.99 {
		return 0.99
	}
	return s
}

func clampTarpit(ms int) int {
	if ms < 0 {
		return 0
	}
	if ms > 1500 {
		return 1500
	}
	return ms
}

func round2(f float64) float64 {
	return math.Round(f*100) / 100
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

func appendUnique(slice []string, item string) []string {
	if item == "" {
		return slice
	}
	for _, existing := range slice {
		if existing == item {
			return slice
		}
	}
	return append(slice, item)
}
