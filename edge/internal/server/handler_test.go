package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agendetect/edge/internal/config"
	"agendetect/edge/internal/detector"
	"agendetect/edge/internal/events"
	"agendetect/edge/internal/model"
	"agendetect/edge/internal/selfid"
	"agendetect/edge/internal/store"
)

func setupTestEdgeServer(t *testing.T) (*Handler, *store.MemoryStore, *events.Pipeline, *atomic.Int32, *atomic.Value) {
	t.Helper()
	var upstreamHits atomic.Int32
	var lastLiteMode atomic.Value
	lastLiteMode.Store("")

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		lastLiteMode.Store(r.Header.Get("X-AgenDetect-Mode"))

		if r.URL.Path == "/already-injected" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<!doctype html><html><head><script src="/_ag/agent-guard.js" async></script></head><body>OK</body></html>`))
			return
		}
		if r.URL.Path == "/api/data" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"items":[1,2,3]}`))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<!DOCTYPE html><html><head><title>Demo Target</title></head><body><h1>Hello AgenDetect</h1></body></html>`))
	}))
	t.Cleanup(upstream.Close)

	pubPath := filepath.Join("..", "..", "..", "shared", "agent-keys.public.json")
	cfg := config.Config{
		Port:            "0",
		UpstreamURL:     upstream.URL,
		AgentKeysPath:   pubPath,
		SDKBundlePath:   filepath.Join(t.TempDir(), "nonexistent-agent-guard.js"),
		SimulatorSecret: "sim_secret_test",
		DefaultSiteID:   "demo.agendetect.com",
		ClearanceSecret: "clearance_secret_test",
	}

	mem := store.NewMemoryStore()
	ver := selfid.NewVerifier(pubPath, mem)
	eng := detector.NewEngine(cfg, mem, ver)
	pipe := events.NewPipeline(mem, 1024, 2)
	t.Cleanup(pipe.Close)

	h, err := NewHandler(cfg, mem, ver, eng, pipe)
	if err != nil {
		t.Fatalf("NewHandler failed: %v", err)
	}
	return h, mem, pipe, &upstreamHits, &lastLiteMode
}

func TestEdgeEndpoints_HealthSDKTelemetryInspect(t *testing.T) {
	h, mem, pipe, _, _ := setupTestEdgeServer(t)

	// 1. GET /_ag/health
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/_ag/health", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Fatalf("health check failed: code=%d body=%s", rec.Code, rec.Body.String())
	}

	// 2. GET /_ag/agent-guard.js & /_ag/agendetect.js fallback beacon with CORS *
	for _, p := range []string{"/_ag/agent-guard.js", "/_ag/agendetect.js"} {
		jsRec := httptest.NewRecorder()
		h.ServeHTTP(jsRec, httptest.NewRequest(http.MethodGet, p, nil))
		if jsRec.Code != http.StatusOK {
			t.Fatalf("%s returned %d", p, jsRec.Code)
		}
		if jsRec.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("missing CORS * on %s", p)
		}
		if !strings.Contains(jsRec.Body.String(), "/_ag/telemetry") {
			t.Fatalf("expected telemetry beacon JS on %s", p)
		}
	}

	// 3. OPTIONS + POST /_ag/telemetry
	optRec := httptest.NewRecorder()
	h.ServeHTTP(optRec, httptest.NewRequest(http.MethodOptions, "/_ag/telemetry", nil))
	if optRec.Code != http.StatusNoContent || optRec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("telemetry preflight failed: %d", optRec.Code)
	}

	beaconJSON := `{
		"site_id": "demo.agendetect.com",
		"session_id": "ses_live_user_42",
		"device_fp": "dev_mac_m3_42",
		"ts": 1798183800123,
		"path": "/articles/agentic-web",
		"signals": {
			"pointer_entropy": 3.45,
			"pointer_events": 30,
			"scroll_entropy": 1.88,
			"scroll_events": 10,
			"webdriver": false,
			"cdp_artifacts": false,
			"software_gl": false,
			"languages_count": 2,
			"screen_match": true,
			"dom_hydration_ms": 48
		}
	}`
	telReq := httptest.NewRequest(http.MethodPost, "/_ag/telemetry", strings.NewReader(beaconJSON))
	telReq.Header.Set("Content-Type", "application/json")
	telRec := httptest.NewRecorder()
	h.ServeHTTP(telRec, telReq)
	if telRec.Code != http.StatusAccepted {
		t.Fatalf("expected 202 Accepted from telemetry, got %d: %s", telRec.Code, telRec.Body.String())
	}

	// 4. GET /api/v1/inspect with ses_live_user_42 reflects cached beacon pointer_entropy!
	inspReq := httptest.NewRequest(http.MethodGet, "/api/v1/inspect", nil)
	inspReq.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36")
	inspReq.Header.Set("Sec-Fetch-Mode", "cors")
	inspReq.Header.Set("Sec-CH-UA", `"Chromium";v="126"`)
	inspReq.Header.Set("Accept-Language", "en-US")
	inspReq.AddCookie(&http.Cookie{Name: "_ag_sid", Value: "ses_live_user_42"})

	inspRec := httptest.NewRecorder()
	h.ServeHTTP(inspRec, inspReq)
	if inspRec.Code != http.StatusOK {
		t.Fatalf("inspect failed: %d", inspRec.Code)
	}
	var d model.Decision
	if err := json.Unmarshal(inspRec.Body.Bytes(), &d); err != nil {
		t.Fatalf("unmarshal inspect JSON: %v", err)
	}
	if d.Classification != model.ClassHuman || d.Signals.PointerEntropy != 3.45 || d.DeviceFP != "dev_mac_m3_42" {
		t.Fatalf("expected inspect to correlate session beacon & device_fp, got %+v", d)
	}

	// 5. POST /api/v1/evaluate with sidecar JSON payload
	evalBody := `{"method":"GET","path":"/pricing","ip":"198.51.100.88","ua":"python-requests/2.31.0"}`
	evalReq := httptest.NewRequest(http.MethodPost, "/api/v1/evaluate", bytes.NewBufferString(evalBody))
	evalRec := httptest.NewRecorder()
	h.ServeHTTP(evalRec, evalReq)
	var ed model.Decision
	_ = json.Unmarshal(evalRec.Body.Bytes(), &ed)
	if ed.IP != "198.51.100.88" || ed.Classification != model.ClassUnverifiedAgent {
		t.Fatalf("sidecar evaluate unexpected output: %+v", ed)
	}

	pipe.Close()
	if len(mem.SnapshotEvents()) < 3 {
		t.Fatalf("expected async pipeline to record telemetry, inspect, and evaluate events; got %d", len(mem.SnapshotEvents()))
	}
}

func TestProxyHTMLInjection_ServeLite_Trap_Challenge_AndShadowMode(t *testing.T) {
	h, mem, _, upstreamHits, lastLiteMode := setupTestEdgeServer(t)
	ctx := context.Background()

	// 1. Clean human request -> Reverse proxy injects <script src="/_ag/agent-guard.js" async></script> with exact Content-Length
	req := httptest.NewRequest(http.MethodGet, "/catalog", nil)
	req.RemoteAddr = "203.0.113.10:5555"
	req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36")
	req.Header.Set("Sec-Fetch-Mode", "navigate")
	req.Header.Set("Sec-CH-UA", `"Chromium";v="126"`)
	req.Header.Set("Accept-Language", "en-US")

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	body, _ := io.ReadAll(rec.Result().Body)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from proxy, got %d", rec.Code)
	}
	if !strings.Contains(string(body), `<script src="/_ag/agent-guard.js" async></script></head>`) {
		t.Fatalf("expected agent-guard.js injected before </head>, got: %s", string(body))
	}
	cl, _ := strconv.Atoi(rec.Header().Get("Content-Length"))
	if cl != len(body) {
		t.Fatalf("Content-Length mismatch: header=%d actual=%d", cl, len(body))
	}

	// Verify no duplicate injection when upstream already has agent-guard.js
	dupReq := req.Clone(ctx)
	dupReq.URL.Path = "/already-injected"
	dupRec := httptest.NewRecorder()
	h.ServeHTTP(dupRec, dupReq)
	if strings.Count(dupRec.Body.String(), "agent-guard.js") != 1 {
		t.Fatalf("expected exactly 1 agent-guard.js tag, got: %s", dupRec.Body.String())
	}

	// 2. SERVE_LITE action sets X-AgenDetect-Mode: lite on upstream request
	pol := model.DefaultPolicy()
	pol.ActionMatrix = map[string]string{model.ClassUnverifiedAgent: model.ActionServeLite}
	_ = mem.SetPolicy(ctx, pol)

	liteReq := httptest.NewRequest(http.MethodGet, "/articles/1", nil)
	liteReq.RemoteAddr = "198.51.100.44:1234"
	liteReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36") // missing Sec-Fetch -> 0.66 unverified_agent
	liteRec := httptest.NewRecorder()
	h.ServeHTTP(liteRec, liteReq)
	if liteRec.Header().Get("X-AgenDetect-Action") != model.ActionServeLite || lastLiteMode.Load() != "lite" {
		t.Fatalf("expected SERVE_LITE + upstream X-AgenDetect-Mode=lite, got header=%s upstream=%v",
			liteRec.Header().Get("X-AgenDetect-Action"), lastLiteMode.Load())
	}

	// 3. CHALLENGE handshake flow (no CAPTCHA, sets HMAC _ag_clearance cookie, reloads into ALLOW!)
	pol.ActionMatrix = map[string]string{model.ClassUnverifiedAgent: model.ActionChallenge}
	_ = mem.SetPolicy(ctx, pol)

	chalReq := httptest.NewRequest(http.MethodGet, "/dashboard-preview", nil)
	chalReq.RemoteAddr = "198.51.100.55:2345"
	chalReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36")
	chalRec := httptest.NewRecorder()
	h.ServeHTTP(chalRec, chalReq)

	chalHTML := chalRec.Body.String()
	if chalRec.Header().Get("X-AgenDetect-Action") != model.ActionChallenge || !strings.Contains(chalHTML, "_ag_clearance=") {
		t.Fatalf("expected CHALLENGE handshake HTML, got action=%s", chalRec.Header().Get("X-AgenDetect-Action"))
	}
	sid := chalRec.Header().Get("X-AgenDetect-Session")
	reTok := regexp.MustCompile(`var token = "([^"]+)";`)
	m := reTok.FindStringSubmatch(chalHTML)
	if len(m) != 2 {
		t.Fatalf("failed to extract HMAC clearance token from challenge HTML")
	}

	// Reset ActionMatrix to default thresholds and replay with _ag_sid + _ag_clearance cookie -> ALLOW!
	_ = mem.SetPolicy(ctx, model.DefaultPolicy())
	reloadReq := chalReq.Clone(ctx)
	reloadReq.AddCookie(&http.Cookie{Name: "_ag_sid", Value: sid})
	reloadReq.AddCookie(&http.Cookie{Name: "_ag_clearance", Value: m[1]})
	reloadRec := httptest.NewRecorder()
	h.ServeHTTP(reloadRec, reloadReq)
	if reloadRec.Header().Get("X-AgenDetect-Action") != model.ActionAllow || !strings.Contains(reloadRec.Body.String(), "Hello AgenDetect") {
		t.Fatalf("expected request with valid _ag_clearance to ALLOW and proxy upstream, got action=%s", reloadRec.Header().Get("X-AgenDetect-Action"))
	}

	// 4. Honeypot GET /_ag/trap immediately marks IP & session 0.95 -> subsequent request gets 403 BLOCK!
	trapReq := httptest.NewRequest(http.MethodGet, "/_ag/trap", nil)
	trapReq.RemoteAddr = "192.0.2.99:9999"
	trapReq.Header.Set("Accept", "application/json")
	trapRec := httptest.NewRecorder()
	h.ServeHTTP(trapRec, trapReq)
	if trapRec.Code != http.StatusForbidden || trapRec.Header().Get("X-AgenDetect-Score") != "0.95" {
		t.Fatalf("expected 403 score 0.95 on /_ag/trap, got code=%d score=%s", trapRec.Code, trapRec.Header().Get("X-AgenDetect-Score"))
	}

	beforeHits := upstreamHits.Load()
	blockedReq := httptest.NewRequest(http.MethodGet, "/catalog", nil)
	blockedReq.RemoteAddr = "192.0.2.99:10000"
	blockedRec := httptest.NewRecorder()
	h.ServeHTTP(blockedRec, blockedReq)
	if blockedRec.Code != http.StatusForbidden || upstreamHits.Load() != beforeHits {
		t.Fatalf("expected trapped IP to be 403 BLOCKED without hitting upstream, got code=%d", blockedRec.Code)
	}

	// 5. Shadow Mode: enforced_action = ALLOW (proxied 200 OK!) while recording intended_action = BLOCK!
	shadowPol := model.DefaultPolicy()
	shadowPol.ShadowMode = true
	_ = mem.SetPolicy(ctx, shadowPol)

	shadowReq := httptest.NewRequest(http.MethodGet, "/catalog", nil)
	shadowReq.RemoteAddr = "192.0.2.99:10001" // trapped IP (0.95 -> intended BLOCK)
	shadowRec := httptest.NewRecorder()
	h.ServeHTTP(shadowRec, shadowReq)
	if shadowRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK in shadow mode, got %d", shadowRec.Code)
	}
	if shadowRec.Header().Get("X-AgenDetect-Action") != model.ActionAllow ||
		shadowRec.Header().Get("X-AgenDetect-Intended-Action") != model.ActionBlock ||
		shadowRec.Header().Get("X-AgenDetect-Shadow") != "true" {
		t.Fatalf("unexpected shadow mode headers: %+v", shadowRec.Header())
	}
}

func TestHardThrottle429OnHighRPS(t *testing.T) {
	h, mem, _, _, _ := setupTestEdgeServer(t)
	pol := model.DefaultPolicy()
	pol.TarpitMs = 0
	_ = mem.SetPolicy(context.Background(), pol)

	// Send > 250 requests in 10s window (> 25 RPS) from curl UA -> triggers 429 Too Many Requests with Retry-After: 5 & Link header
	var lastRec *httptest.ResponseRecorder
	for i := 0; i < 260; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/data", nil)
		req.RemoteAddr = "198.51.100.250:4000"
		req.Header.Set("User-Agent", "curl/8.7.1")
		lastRec = httptest.NewRecorder()
		h.ServeHTTP(lastRec, req)
	}
	if lastRec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 Too Many Requests when 10s RPS > 25, got %d", lastRec.Code)
	}
	if lastRec.Header().Get("Retry-After") != "5" || !strings.Contains(lastRec.Header().Get("Link"), `rel="agent-policy"`) {
		t.Fatalf("missing Retry-After or agent-policy Link header on 429: %+v", lastRec.Header())
	}

	// Ensure unused time import isn't needed or verify latency header exists
	if _, err := time.ParseDuration(lastRec.Header().Get("X-AgenDetect-Latency-Us") + "us"); err != nil {
		t.Fatalf("invalid X-AgenDetect-Latency-Us header: %v", err)
	}
}
