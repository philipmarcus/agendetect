package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"time"

	"agendetect/edge/internal/config"
	"agendetect/edge/internal/detector"
	"agendetect/edge/internal/events"
	"agendetect/edge/internal/model"
	"agendetect/edge/internal/selfid"
	"agendetect/edge/internal/store"
)

const riskCacheTTL = 1800 * time.Second

// Handler implements all AgenDetect Tier 1 Fast Edge endpoints and reverse-proxy governance.
type Handler struct {
	cfg       config.Config
	store     store.Store
	verifier  *selfid.Verifier
	engine    *detector.Engine
	pipeline  *events.Pipeline
	proxy     *httputil.ReverseProxy
	sdk       *sdkCache
	startedAt time.Time
}

// NewHandler constructs a complete Tier 1 Fast Edge HTTP handler.
func NewHandler(cfg config.Config, st store.Store, verifier *selfid.Verifier, engine *detector.Engine, pipeline *events.Pipeline) (*Handler, error) {
	rp, err := newUpstreamProxy(cfg.UpstreamURL)
	if err != nil {
		return nil, err
	}
	return &Handler{
		cfg:       cfg,
		store:     st,
		verifier:  verifier,
		engine:    engine,
		pipeline:  pipeline,
		proxy:     rp,
		sdk:       newSDKCache(cfg.SDKBundlePath),
		startedAt: time.Now(),
	}, nil
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	switch path {
	case "/_ag/health":
		h.handleHealth(w, r)
	case "/_ag/agent-guard.js", "/_ag/agendetect.js":
		h.handleSDKBundle(w, r)
	case "/_ag/telemetry":
		h.handleTelemetry(w, r)
	case "/_ag/trap":
		h.handleTrap(w, r)
	case "/api/v1/inspect":
		h.handleInspectOrEvaluate(w, r, false)
	case "/api/v1/evaluate":
		h.handleInspectOrEvaluate(w, r, true)
	default:
		h.handleProxyGate(w, r)
	}
}

func (h *Handler) handleHealth(w http.ResponseWriter, r *http.Request) {
	setCORSHeaders(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":                true,
		"service":           "edge",
		"store_mode":        h.store.Mode(),
		"store_healthy":     h.store.Healthy(r.Context()),
		"loaded_agent_keys": h.verifier.LoadedStaticCount(),
		"uptime_sec":        int64(time.Since(h.startedAt).Seconds()),
		"dropped_events":    h.pipeline.Dropped(),
		"ts_ms":             time.Now().UnixMilli(),
	})
}

func (h *Handler) handleSDKBundle(w http.ResponseWriter, r *http.Request) {
	setCORSHeaders(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	bundle := h.sdk.get()
	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=60")
	w.Header().Set("Content-Length", strconv.Itoa(len(bundle)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(bundle)
	}
}

func (h *Handler) handleTelemetry(w http.ResponseWriter, r *http.Request) {
	setCORSHeaders(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusMethodNotAllowed)
		_, _ = w.Write([]byte(`{"ok":false,"error":"method_not_allowed"}`))
		return
	}

	start := time.Now()
	meta := detector.ExtractRequestMeta(r, h.cfg.SimulatorSecret, h.cfg.DefaultSiteID)

	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"ok":false,"error":"read_failed"}`))
		return
	}

	var payload model.TelemetryPayload
	if err := json.Unmarshal(body, &payload); err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"ok":false,"error":"invalid_json"}`))
		return
	}

	sid := strings.TrimSpace(payload.SessionID)
	if sid == "" {
		sid = meta.SessionID
	}
	payload.SessionID = sid

	siteID := strings.TrimSpace(payload.SiteID)
	if siteID == "" {
		siteID = meta.SiteID
	}
	devFP := strings.TrimSpace(payload.DeviceFP)
	if devFP == "" {
		devFP = meta.DeviceFP
	}
	payload.DeviceFP = devFP
	reqPath := strings.TrimSpace(payload.Path)
	if reqPath == "" {
		reqPath = "/_ag/telemetry"
	}

	riskEntry, reasons := h.engine.ScoreTelemetry(payload)
	_ = h.store.UpdateTelemetryRisk(r.Context(), sid, devFP, riskEntry, riskCacheTTL)

	// Set _ag_sid cookie if missing so subsequent page navigations link to this beacon session.
	if _, err := r.Cookie("_ag_sid"); err != nil {
		setSessionCookie(w, sid)
	}
	// If beacon signals confirm genuine non-automated human interaction, also issue clearance cookie.
	if !payload.Signals.Webdriver && !payload.Signals.CDPArtifacts && !payload.Signals.HeadlessUA && riskEntry.Score < 0.45 {
		tok := detector.MintClearanceToken(h.cfg.ClearanceSecret, sid, start)
		http.SetCookie(w, &http.Cookie{
			Name:     "_ag_clearance",
			Value:    tok,
			Path:     "/",
			MaxAge:   1800,
			SameSite: http.SameSiteLaxMode,
		})
	}

	policy := h.store.GetPolicy(r.Context())
	intended := model.ActionAllow
	if riskEntry.Score >= policy.BlockThreshold {
		intended = model.ActionBlock
	} else if riskEntry.Score >= policy.ThrottleThreshold {
		intended = model.ActionThrottle
	} else if riskEntry.Score >= policy.AmbiguousLow && riskEntry.Classification != model.ClassHuman {
		intended = model.ActionServeLite
	}
	enforced := intended
	if policy.ShadowMode {
		enforced = model.ActionAllow
	}
	latUs := time.Since(start).Microseconds()
	if latUs < 1 {
		latUs = 1
	}

	evtID := detector.FastID("evt_")
	h.pipeline.Enqueue(model.EdgeEvent{
		EventID:        evtID,
		RequestID:      evtID,
		TsMs:           start.UnixMilli(),
		EventType:      "telemetry",
		SiteID:         siteID,
		SessionID:      sid,
		IP:             meta.IP,
		ASN:            meta.ASN,
		ASNOrg:         meta.ASNOrg,
		JA4:            meta.JA4,
		DeviceFP:       devFP,
		Method:         http.MethodPost,
		Path:           reqPath,
		Status:         http.StatusAccepted,
		EdgeLatencyUs:  latUs,
		LatencyUs:      latUs,
		RiskScore:      riskEntry.Score,
		Classification: riskEntry.Classification,
		Action:         enforced,
		IntendedAction: intended,
		ShadowMode:     policy.ShadowMode,
		UA:             r.UserAgent(),
		PointerEntropy: payload.Signals.PointerEntropy,
		ScrollEntropy:  payload.Signals.ScrollEntropy,
		Webdriver:      payload.Signals.Webdriver,
		SoftwareGL:     riskEntry.SoftwareGL,
		Reasons:        reasons,
		HotCacheSource: "edge",
		AmbiguousLow:   policy.AmbiguousLow,
		AmbiguousHigh:  policy.AmbiguousHigh,
	})

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":             true,
		"session_id":     sid,
		"risk_score":     riskEntry.Score,
		"classification": riskEntry.Classification,
	})
}

func (h *Handler) handleTrap(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	meta := detector.ExtractRequestMeta(r, h.cfg.SimulatorSecret, h.cfg.DefaultSiteID)
	policy := h.store.GetPolicy(r.Context())

	trapEntry := model.RiskEntry{
		Present:        true,
		Score:          0.95,
		Classification: model.ClassUnverifiedAgent,
		Source:         "edge",
		Reason:         "honeypot_trap_hit",
		RuleAction:     model.ActionBlock,
		UpdatedAt:      start.UnixMilli(),
	}
	_ = h.store.SetRisk(r.Context(), "ip", meta.IP, trapEntry, riskCacheTTL)
	_ = h.store.SetRisk(r.Context(), "session", meta.SessionID, trapEntry, riskCacheTTL)

	intended := model.ActionBlock
	enforced := intended
	if policy.ShadowMode {
		enforced = model.ActionAllow
	}
	latUs := time.Since(start).Microseconds()
	if latUs < 1 {
		latUs = 1
	}

	d := model.Decision{
		RequestID:      detector.FastID("req_"),
		SessionID:      meta.SessionID,
		SiteID:         meta.SiteID,
		IP:             meta.IP,
		ASN:            meta.ASN,
		ASNOrg:         meta.ASNOrg,
		JA4:            meta.JA4,
		DeviceFP:       meta.DeviceFP,
		Classification: model.ClassUnverifiedAgent,
		RiskScore:      0.95,
		Confidence:     0.99,
		Action:         enforced,
		IntendedAction: intended,
		ShadowMode:     policy.ShadowMode,
		LatencyUs:      latUs,
		Reasons:        []string{"honeypot_trap_hit"},
		Signals: model.SignalBreakdown{
			HotCacheSource: "ip",
		},
	}

	if meta.IsNewSession {
		setSessionCookie(w, meta.SessionID)
	}
	writeAgenDetectHeaders(w, d)

	status := http.StatusForbidden
	if enforced == model.ActionAllow {
		status = http.StatusOK
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("OK\n"))
	} else {
		serveBlockResponse(w, r, d)
	}

	h.emitHTTPDecisionEvent(r, d, status, policy)
}

type evaluateSidecarBody struct {
	Method    string            `json:"method"`
	Path      string            `json:"path"`
	IP        string            `json:"ip"`
	ASN       string            `json:"asn"`
	ASNOrg    string            `json:"asn_org"`
	JA4       string            `json:"ja4"`
	DeviceFP  string            `json:"device_fp"`
	SessionID string            `json:"session_id"`
	UA        string            `json:"ua"`
	Headers   map[string]string `json:"headers"`
}

func (h *Handler) handleInspectOrEvaluate(w http.ResponseWriter, r *http.Request, allowBodyOverlay bool) {
	setCORSHeaders(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	evalReq := r
	if allowBodyOverlay && r.Method == http.MethodPost && r.Body != nil {
		if raw, err := io.ReadAll(io.LimitReader(r.Body, 64<<10)); err == nil && len(bytes.TrimSpace(raw)) > 0 {
			var ov evaluateSidecarBody
			if json.Unmarshal(raw, &ov) == nil && ov.hasOverrides() {
				evalReq = buildOverlayRequest(r, ov, h.cfg.SimulatorSecret)
			}
		}
	}

	d, meta := h.engine.Evaluate(r.Context(), evalReq)
	policy := h.store.GetPolicy(r.Context())

	if meta.IsNewSession {
		setSessionCookie(w, d.SessionID)
	}
	writeAgenDetectHeaders(w, d)

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(d)

	h.emitHTTPDecisionEvent(evalReq, d, http.StatusOK, policy)
}

func (ov evaluateSidecarBody) hasOverrides() bool {
	return ov.Method != "" || ov.Path != "" || ov.IP != "" || ov.JA4 != "" ||
		ov.DeviceFP != "" || ov.SessionID != "" || ov.UA != "" || len(ov.Headers) > 0
}

func buildOverlayRequest(base *http.Request, ov evaluateSidecarBody, simSecret string) *http.Request {
	method := strings.ToUpper(strings.TrimSpace(ov.Method))
	if method == "" {
		method = base.Method
	}
	rawPath := strings.TrimSpace(ov.Path)
	if rawPath == "" {
		rawPath = base.URL.RequestURI()
	}
	parsedURL, err := url.ParseRequestURI(rawPath)
	if err != nil {
		parsedURL = &url.URL{Path: rawPath}
	}

	clone := base.Clone(base.Context())
	clone.Method = method
	clone.URL = parsedURL
	clone.RequestURI = parsedURL.RequestURI()

	if len(ov.Headers) > 0 {
		clone.Header = make(http.Header, len(ov.Headers)+4)
		for k, v := range ov.Headers {
			clone.Header.Set(k, v)
		}
		// Preserve simulator auth if sent on outer request
		if s := base.Header.Get("X-Simulator-Secret"); s != "" && clone.Header.Get("X-Simulator-Secret") == "" {
			clone.Header.Set("X-Simulator-Secret", s)
		}
	}
	if ov.UA != "" {
		clone.Header.Set("User-Agent", ov.UA)
	}
	if ov.SessionID != "" {
		clone.Header.Set("X-AgenDetect-Session", ov.SessionID)
	}
	if ov.IP != "" || ov.JA4 != "" || ov.DeviceFP != "" || ov.ASN != "" || ov.ASNOrg != "" {
		clone.Header.Set("X-Simulator-Secret", simSecret)
		if ov.IP != "" {
			clone.Header.Set("X-Simulated-IP", ov.IP)
		}
		if ov.ASN != "" {
			clone.Header.Set("X-Simulated-ASN", ov.ASN)
		}
		if ov.ASNOrg != "" {
			clone.Header.Set("X-Simulated-ASN-Org", ov.ASNOrg)
		}
		if ov.JA4 != "" {
			clone.Header.Set("X-Simulated-JA4", ov.JA4)
		}
		if ov.DeviceFP != "" {
			clone.Header.Set("X-Simulated-Device", ov.DeviceFP)
		}
	}
	return clone
}

func (h *Handler) handleProxyGate(w http.ResponseWriter, r *http.Request) {
	d, meta := h.engine.Evaluate(r.Context(), r)
	policy := h.store.GetPolicy(r.Context())

	if meta.IsNewSession {
		setSessionCookie(w, d.SessionID)
	}
	writeAgenDetectHeaders(w, d)

	switch d.Action {
	case model.ActionBlock:
		serveBlockResponse(w, r, d)
		h.emitHTTPDecisionEvent(r, d, http.StatusForbidden, policy)
		return

	case model.ActionChallenge:
		tok := detector.MintClearanceToken(h.cfg.ClearanceSecret, d.SessionID, time.Now())
		serveChallengeResponse(w, d, tok)
		h.emitHTTPDecisionEvent(r, d, http.StatusOK, policy)
		return

	case model.ActionThrottle:
		w.Header().Set("Link", agentPolicyLinkHeader)
		if d.ExceedsHard429 {
			serveHardThrottle429(w, r, d)
			h.emitHTTPDecisionEvent(r, d, http.StatusTooManyRequests, policy)
			return
		}
		if d.TarpitMs > 0 {
			timer := time.NewTimer(time.Duration(d.TarpitMs) * time.Millisecond)
			select {
			case <-timer.C:
			case <-r.Context().Done():
				timer.Stop()
				h.emitHTTPDecisionEvent(r, d, 499, policy)
				return
			}
		}
	}

	// Prepare upstream headers
	outReq := r.Clone(r.Context())
	outReq.Header.Set("X-AgenDetect-Session", d.SessionID)
	outReq.Header.Set("X-AgenDetect-Class", d.Classification)
	outReq.Header.Set("X-AgenDetect-Score", fmt.Sprintf("%.2f", d.RiskScore))
	outReq.Header.Set("X-AgenDetect-Action", d.Action)
	if d.Action == model.ActionServeLite {
		outReq.Header.Set("X-AgenDetect-Mode", "lite")
	} else {
		outReq.Header.Del("X-AgenDetect-Mode")
	}

	rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
	h.proxy.ServeHTTP(rec, outReq)
	h.emitHTTPDecisionEvent(r, d, rec.status, policy)
}

func (h *Handler) emitHTTPDecisionEvent(r *http.Request, d model.Decision, status int, policy model.Policy) {
	if h.pipeline == nil {
		return
	}
	var agentID, agentOp, agentPurpose string
	agentVerified := false
	if d.VerifiedAgent != nil {
		agentID = d.VerifiedAgent.AgentID
		agentOp = d.VerifiedAgent.Operator
		agentPurpose = d.VerifiedAgent.Purpose
		agentVerified = true
	}

	reqPath := "/"
	if r != nil && r.URL != nil {
		if u := r.URL.RequestURI(); u != "" {
			reqPath = u
		} else if r.URL.Path != "" {
			reqPath = r.URL.Path
		}
	}

	h.pipeline.Enqueue(model.EdgeEvent{
		EventID:        d.RequestID,
		RequestID:      d.RequestID,
		TsMs:           time.Now().UnixMilli(),
		EventType:      "http",
		SiteID:         d.SiteID,
		SessionID:      d.SessionID,
		IP:             d.IP,
		ASN:            d.ASN,
		ASNOrg:         d.ASNOrg,
		JA4:            d.JA4,
		DeviceFP:       d.DeviceFP,
		AgentID:        agentID,
		AgentOperator:  agentOp,
		AgentPurpose:   agentPurpose,
		AgentVerified:  agentVerified,
		Method:         r.Method,
		Path:           reqPath,
		Status:         status,
		EdgeLatencyUs:  d.LatencyUs,
		LatencyUs:      d.LatencyUs,
		RiskScore:      d.RiskScore,
		Classification: d.Classification,
		Action:         d.Action,
		IntendedAction: d.IntendedAction,
		ShadowMode:     d.ShadowMode,
		UA:             r.UserAgent(),
		PointerEntropy: d.Signals.PointerEntropy,
		ScrollEntropy:  d.Signals.ScrollEntropy,
		Webdriver:      d.Signals.Webdriver,
		SoftwareGL:     d.Signals.SoftwareGL,
		Reasons:        d.Reasons,
		HotCacheSource: d.Signals.HotCacheSource,
		AmbiguousLow:   policy.AmbiguousLow,
		AmbiguousHigh:  policy.AmbiguousHigh,
	})
}

func writeAgenDetectHeaders(w http.ResponseWriter, d model.Decision) {
	h := w.Header()
	h.Set("X-AgenDetect-Request-Id", d.RequestID)
	h.Set("X-AgenDetect-Session", d.SessionID)
	h.Set("X-AgenDetect-Class", d.Classification)
	h.Set("X-AgenDetect-Score", fmt.Sprintf("%.2f", d.RiskScore))
	h.Set("X-AgenDetect-Action", d.Action)
	h.Set("X-AgenDetect-Intended-Action", d.IntendedAction)
	h.Set("X-AgenDetect-Shadow", strconv.FormatBool(d.ShadowMode))
	h.Set("X-AgenDetect-Latency-Us", strconv.FormatInt(d.LatencyUs, 10))
}

func setSessionCookie(w http.ResponseWriter, sessionID string) {
	http.SetCookie(w, &http.Cookie{
		Name:     "_ag_sid",
		Value:    sessionID,
		Path:     "/",
		MaxAge:   86400,
		HttpOnly: false, // Must be readable by /_ag/agent-guard.js to correlate HTTP & beacon session_id
		SameSite: http.SameSiteLaxMode,
	})
}

func setCORSHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Content-Type, Accept, Agent-Identity, Agent-Signature, Signature, Signature-Input, X-AgenDetect-Session, X-Device-FP, X-Simulator-Secret, X-Simulated-IP, X-Simulated-ASN, X-Simulated-ASN-Org, X-Simulated-JA4, X-Simulated-Device")
	h.Set("Access-Control-Expose-Headers", "X-AgenDetect-Request-Id, X-AgenDetect-Session, X-AgenDetect-Class, X-AgenDetect-Score, X-AgenDetect-Action, X-AgenDetect-Intended-Action, X-AgenDetect-Shadow, X-AgenDetect-Latency-Us")
}
