package detector

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"agendetect/edge/internal/config"
	"agendetect/edge/internal/model"
	"agendetect/edge/internal/selfid"
	"agendetect/edge/internal/store"
)

func newTestEngine(t testing.TB) (*Engine, *store.MemoryStore) {
	t.Helper()
	pubPath := filepath.Join("..", "..", "..", "shared", "agent-keys.public.json")
	cfg := config.Config{
		Port:            "8080",
		AgentKeysPath:   pubPath,
		SimulatorSecret: "test_sim_secret_123",
		DefaultSiteID:   "demo.agendetect.com",
		ClearanceSecret: "test_clearance_hmac_secret",
	}
	mem := store.NewMemoryStore()
	ver := selfid.NewVerifier(pubPath, mem)
	return NewEngine(cfg, mem, ver), mem
}

func loadPerplexityFixture(t testing.TB) (agentID string, priv ed25519.PrivateKey) {
	t.Helper()
	fixPath := filepath.Join("..", "..", "..", "shared", "agent-keys.demo-fixtures.json")
	raw, err := os.ReadFile(fixPath)
	if err != nil {
		t.Fatalf("read fixtures: %v", err)
	}
	var parsed struct {
		Keys []struct {
			AgentID        string `json:"agent_id"`
			PrivateSeedHex string `json:"private_seed_hex"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || len(parsed.Keys) == 0 {
		t.Fatalf("parse fixtures: %v", err)
	}
	seed, _ := hex.DecodeString(parsed.Keys[0].PrivateSeedHex)
	return parsed.Keys[0].AgentID, ed25519.NewKeyFromSeed(seed)
}

func attachValidAgentHeaders(r *http.Request, agentID string, priv ed25519.PrivateKey, maxRPS float64) {
	claims := model.AgentIdentityClaims{
		AgentID:   agentID,
		Operator:  "Perplexity AI",
		AgentName: "PerplexityBot-Verified/2.0",
		Purpose:   "rag_grounding",
		MaxRPS:    maxRPS,
		TS:        time.Now().Unix(),
		Nonce:     "bench_nonce_01",
	}
	b, _ := json.Marshal(claims)
	idHdr := base64.RawURLEncoding.EncodeToString(b)
	sig := ed25519.Sign(priv, selfid.BuildSigningInput(r.Method, selfid.RequestPathWithQuery(r), idHdr))
	r.Header.Set("Agent-Identity", idHdr)
	r.Header.Set("Agent-Signature", base64.RawURLEncoding.EncodeToString(sig))
}

func TestEngine_VerifiedAgentAndMaxRPSThrottle(t *testing.T) {
	eng, _ := newTestEngine(t)
	agentID, priv := loadPerplexityFixture(t)
	ctx := context.Background()

	// Declared max_rps = 2 -> first 2 requests ALLOW, 3rd request within 1s -> THROTTLE
	for i := 1; i <= 3; i++ {
		req := httptest.NewRequest(http.MethodGet, "/catalog/gpu-clusters?page=1", nil)
		attachValidAgentHeaders(req, agentID, priv, 2)
		d, _ := eng.Evaluate(ctx, req)

		if d.Classification != model.ClassVerifiedAgent {
			t.Fatalf("req %d: expected verified_agent, got %s", i, d.Classification)
		}
		if d.RiskScore != 0.04 {
			t.Fatalf("req %d: expected risk_score 0.04, got %.2f", i, d.RiskScore)
		}
		if i <= 2 && d.Action != model.ActionAllow {
			t.Fatalf("req %d: expected ALLOW within max_rps, got %s", i, d.Action)
		}
		if i == 3 && d.Action != model.ActionThrottle {
			t.Fatalf("req 3: expected THROTTLE when exceeding max_rps=2, got %s (rps=%.2f)", d.Action, d.Signals.AgentRPS)
		}
	}
}

func TestEngine_ForgedSignatureClassifiedHighRisk(t *testing.T) {
	eng, _ := newTestEngine(t)
	req := httptest.NewRequest(http.MethodGet, "/pricing", nil)
	_, wrongPriv, _ := ed25519.GenerateKey(nil)
	attachValidAgentHeaders(req, "ag_perplexity_verified", wrongPriv, 15)

	d, _ := eng.Evaluate(context.Background(), req)
	if d.Classification != model.ClassUnverifiedAgent {
		t.Fatalf("expected unverified_agent, got %s", d.Classification)
	}
	if d.RiskScore != 0.91 {
		t.Fatalf("expected risk_score 0.91, got %.2f", d.RiskScore)
	}
	if !slices.Contains(d.Reasons, "invalid_agent_signature") {
		t.Fatalf("expected reason invalid_agent_signature, got %v", d.Reasons)
	}
	if d.Action != model.ActionBlock {
		t.Fatalf("expected BLOCK for 0.91 >= 0.88, got %s", d.Action)
	}
}

func TestEngine_SpoofedDesktopChromeAndHumanBrowser(t *testing.T) {
	eng, _ := newTestEngine(t)
	ctx := context.Background()

	// 1. Genuine Chrome desktop request with coherent Sec-Fetch + Sec-CH-UA + Accept-Language
	humanReq := httptest.NewRequest(http.MethodGet, "/articles/agentic-web", nil)
	humanReq.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
	humanReq.Header.Set("Sec-Fetch-Mode", "navigate")
	humanReq.Header.Set("Sec-Fetch-Site", "none")
	humanReq.Header.Set("Sec-CH-UA", `"Chromium";v="126", "Google Chrome";v="126"`)
	humanReq.Header.Set("Accept-Language", "en-US,en;q=0.9")

	hd, _ := eng.Evaluate(ctx, humanReq)
	if hd.Classification != model.ClassHuman || hd.Action != model.ActionAllow || hd.RiskScore > 0.25 {
		t.Fatalf("expected clean human ALLOW, got class=%s action=%s score=%.2f", hd.Classification, hd.Action, hd.RiskScore)
	}

	// 2. Spoofed Chrome UA omitting Sec-Fetch-Mode and Sec-CH-UA -> lands in 0.58-0.72 ambiguous band!
	spoofReq := httptest.NewRequest(http.MethodGet, "/articles/agentic-web", nil)
	spoofReq.RemoteAddr = "198.51.100.77:54321"
	spoofReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
	spoofReq.Header.Set("Accept", "*/*")

	sd, _ := eng.Evaluate(ctx, spoofReq)
	if sd.Classification != model.ClassUnverifiedAgent {
		t.Fatalf("expected spoofed Chrome to be unverified_agent, got %s", sd.Classification)
	}
	if sd.RiskScore < 0.58 || sd.RiskScore > 0.72 {
		t.Fatalf("expected spoofed Chrome risk score in [0.58, 0.72], got %.2f (reasons=%v)", sd.RiskScore, sd.Reasons)
	}

	// 3. CLI Bot UAs (curl, python-requests, HeadlessChrome) -> 0.72 - 0.85
	for _, ua := range []string{"curl/8.7.1", "python-requests/2.32.3", "httpx/0.27.0", "Go-http-client/2.0", "Scrapy/2.11.2", "Mozilla/5.0 HeadlessChrome/125.0"} {
		cliReq := httptest.NewRequest(http.MethodGet, "/products", nil)
		cliReq.RemoteAddr = "203.0.113.9:12345"
		cliReq.Header.Set("User-Agent", ua)
		cd, _ := eng.Evaluate(ctx, cliReq)
		if cd.Classification != model.ClassUnverifiedAgent || cd.RiskScore < 0.72 || cd.RiskScore > 0.88 {
			t.Fatalf("UA %q: expected unverified_agent in [0.72, 0.88], got class=%s score=%.2f", ua, cd.Classification, cd.RiskScore)
		}
	}
}

func TestEngine_TelemetryEntropyAndTier23Overrides(t *testing.T) {
	eng, mem := newTestEngine(t)
	ctx := context.Background()

	// 1. High-entropy human telemetry lowers risk
	humanBeacon := model.TelemetryPayload{
		SiteID:    "demo.agendetect.com",
		SessionID: "ses_human_01",
		DeviceFP:  "dev_apple_m3_01",
		Signals: model.TelemetrySignals{
			PointerEntropy: 3.41,
			PointerEvents:  28,
			ScrollEntropy:  1.92,
			ScrollEvents:   9,
			Webdriver:      false,
			WebGLRenderer:  "ANGLE (Apple, Apple M3, OpenGL 4.1)",
			LanguagesCount: 2,
			ScreenMatch:    true,
			DOMHydrationMs: 55,
		},
	}
	hRisk, _ := eng.ScoreTelemetry(humanBeacon)
	if hRisk.Classification != model.ClassHuman || hRisk.Score > 0.15 {
		t.Fatalf("expected human telemetry low score, got class=%s score=%.2f", hRisk.Classification, hRisk.Score)
	}

	// 2. Automated Webdriver + SwiftShader software GL telemetry spikes risk >= 0.89
	botBeacon := model.TelemetryPayload{
		SiteID:    "demo.agendetect.com",
		SessionID: "ses_headless_99",
		DeviceFP:  "dev_swiftshader_99",
		Signals: model.TelemetrySignals{
			PointerEntropy: 0.12,
			PointerEvents:  14,
			Webdriver:      true,
			CDPArtifacts:   true,
			WebGLRenderer:  "Google SwiftShader",
			SoftwareGL:     true,
		},
	}
	bRisk, _ := eng.ScoreTelemetry(botBeacon)
	if bRisk.Classification != model.ClassUnverifiedAgent || bRisk.Score < 0.88 {
		t.Fatalf("expected headless telemetry score >= 0.88, got class=%s score=%.2f", bRisk.Classification, bRisk.Score)
	}
	_ = mem.UpdateTelemetryRisk(ctx, botBeacon.SessionID, botBeacon.DeviceFP, bRisk, 30*time.Minute)

	// Subsequent seemingly-normal browser request with ses_headless_99 gets BLOCKED due to beacon!
	req := httptest.NewRequest(http.MethodGet, "/checkout", nil)
	req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36")
	req.Header.Set("Sec-Fetch-Mode", "navigate")
	req.Header.Set("Sec-CH-UA", `"Chromium";v="126"`)
	req.Header.Set("Accept-Language", "en-US")
	req.AddCookie(&http.Cookie{Name: "_ag_sid", Value: "ses_headless_99"})

	d, _ := eng.Evaluate(ctx, req)
	if d.Action != model.ActionBlock || !d.Signals.Webdriver {
		t.Fatalf("expected cached webdriver beacon to trigger BLOCK, got action=%s score=%.2f", d.Action, d.RiskScore)
	}

	// 3. Tier 2 Graph writeback on JA4 ("scraper_swarm") overrides brand-new clean IP & session
	swarmJA4 := "ja4_h2_t13_swarm777"
	_ = mem.SetRisk(ctx, "ja4", swarmJA4, model.RiskEntry{
		Score:          0.93,
		Classification: model.ClassScraperSwarm,
		Source:         "graph",
		Reason:         "shared_ja4_across_24_rotating_ips",
		ClusterID:      "clu_ja4_swarm777",
	}, 30*time.Minute)

	swarmReq := httptest.NewRequest(http.MethodGet, "/catalog/item-9", nil)
	swarmReq.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36")
	swarmReq.Header.Set("Sec-Fetch-Mode", "navigate")
	swarmReq.Header.Set("Sec-CH-UA", `"Chromium";v="126"`)
	swarmReq.Header.Set("Accept-Language", "en-US")
	swarmReq.Header.Set("X-Simulator-Secret", "test_sim_secret_123")
	swarmReq.Header.Set("X-Simulated-IP", "198.51.100.201")
	swarmReq.Header.Set("X-Simulated-JA4", swarmJA4)

	sd, _ := eng.Evaluate(ctx, swarmReq)
	if sd.Classification != model.ClassScraperSwarm || sd.Action != model.ActionBlock || sd.Signals.ClusterID != "clu_ja4_swarm777" {
		t.Fatalf("expected graph scraper_swarm BLOCK override, got %+v", sd)
	}
}

func TestJA4DeterminismAndSimulatorAuthBoundary(t *testing.T) {
	r1 := httptest.NewRequest(http.MethodGet, "/a", nil)
	r1.ProtoMajor = 2
	r1.Header.Set("User-Agent", "Chrome/126")
	r1.Header.Set("Accept-Language", "en-US")
	r1.Header.Set("Accept-Encoding", "gzip, deflate, br")
	r1.Header.Set("Cookie", "_ag_sid=ses_random_1")

	r2 := httptest.NewRequest(http.MethodGet, "/b", nil)
	r2.ProtoMajor = 2
	r2.Header.Set("Accept-Encoding", "gzip, deflate, br")
	r2.Header.Set("Cookie", "_ag_sid=ses_different_999")
	r2.Header.Set("Accept-Language", "en-US")
	r2.Header.Set("User-Agent", "Chrome/126")

	ja4A := ComputeJA4(r1)
	ja4B := ComputeJA4(r2)
	if ja4A != ja4B {
		t.Fatalf("expected deterministic JA4 across requests, got %s vs %s", ja4A, ja4B)
	}

	// Untrusted request without valid X-Simulator-Secret MUST NOT spoof IP or JA4
	untrusted := httptest.NewRequest(http.MethodGet, "/", nil)
	untrusted.RemoteAddr = "203.0.113.55:4444"
	untrusted.Header.Set("X-Simulator-Secret", "wrong_secret")
	untrusted.Header.Set("X-Simulated-IP", "1.2.3.4")
	untrusted.Header.Set("X-Simulated-JA4", "ja4_spoofed")
	meta := ExtractRequestMeta(untrusted, "real_secret", "demo.agendetect.com")
	if meta.IP == "1.2.3.4" || meta.JA4 == "ja4_spoofed" {
		t.Fatalf("security failure: honored X-Simulated-* with invalid secret: %+v", meta)
	}
}

func BenchmarkEngineEvaluateHuman(b *testing.B) {
	eng, _ := newTestEngine(b)
	ctx := context.Background()

	const poolSize = 16384
	reqs := make([]*http.Request, poolSize)
	for i := 0; i < poolSize; i++ {
		req := httptest.NewRequest(http.MethodGet, "/articles/agentic-web", nil)
		req.Header.Set("X-Simulator-Secret", "test_sim_secret_123")
		req.Header.Set("X-Simulated-IP", "203.0.113."+hex.EncodeToString([]byte{byte(i), byte(i >> 8)}))
		req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
		req.Header.Set("Sec-Fetch-Mode", "navigate")
		req.Header.Set("Sec-CH-UA", `"Chromium";v="126", "Google Chrome";v="126"`)
		req.Header.Set("Accept-Language", "en-US,en;q=0.9")
		req.Header.Set("Accept-Encoding", "gzip, deflate, br")
		req.AddCookie(&http.Cookie{Name: "_ag_sid", Value: "ses_bench_" + hex.EncodeToString([]byte{byte(i), byte(i >> 8)})})
		reqs[i] = req
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d, _ := eng.Evaluate(ctx, reqs[i&(poolSize-1)])
		if d.Classification != model.ClassHuman {
			b.Fatalf("unexpected classification: %s", d.Classification)
		}
	}
}

func BenchmarkEngineEvaluateVerifiedAgent(b *testing.B) {
	eng, _ := newTestEngine(b)
	agentID, priv := loadPerplexityFixture(b)
	ctx := context.Background()

	req := httptest.NewRequest(http.MethodGet, "/catalog/gpu-clusters?page=1", nil)
	req.RemoteAddr = "198.51.100.12:40000"
	attachValidAgentHeaders(req, agentID, priv, 10000000)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d, _ := eng.Evaluate(ctx, req)
		if d.Classification != model.ClassVerifiedAgent {
			b.Fatalf("unexpected class: %s", d.Classification)
		}
	}
}
