package store

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"agendetect/edge/internal/config"
	"agendetect/edge/internal/model"

	"github.com/redis/go-redis/v9"
)

const hotPathLuaSource = `
local now_ms = tonumber(ARGV[1])
local ip = ARGV[2]
local sid = ARGV[3]
local ja4 = ARGV[4]
local dev_fp = ARGV[5]
local agent_id = ARGV[6]
local req_path = ARGV[7]

local function sliding_count(prefix, win_ms, ttl_ms)
  local bucket = math.floor(now_ms / win_ms)
  local elapsed = (now_ms % win_ms) / win_ms
  local curr_key = prefix .. ':' .. tostring(bucket)
  local prev_key = prefix .. ':' .. tostring(bucket - 1)
  local curr = redis.call('INCR', curr_key)
  if curr == 1 then
    redis.call('PEXPIRE', curr_key, ttl_ms)
  end
  local prev = tonumber(redis.call('GET', prev_key)) or 0
  return tostring(curr + prev * (1.0 - elapsed))
end

local ip_10s = sliding_count('ag:cnt10:ip:' .. ip, 10000, 25000)
local ip_60s = sliding_count('ag:cnt60:ip:' .. ip, 60000, 130000)
local ses_10s = sliding_count('ag:cnt10:ses:' .. sid, 10000, 25000)
local ses_60s = sliding_count('ag:cnt60:ses:' .. sid, 60000, 130000)
local agent_1s = '0'
if agent_id ~= '' then
  agent_1s = sliding_count('ag:rl:agent:' .. agent_id, 1000, 3000)
end

local tkey = 'ag:timing:ses:' .. sid
local prev_ts = redis.call('GET', tkey)
local updated_ts = tostring(now_ms)
if prev_ts and #prev_ts > 0 then
  updated_ts = prev_ts .. ',' .. updated_ts
  local parts = {}
  for tok in string.gmatch(updated_ts, '[^,]+') do
    parts[#parts + 1] = tok
  end
  if #parts > 8 then
    local trimmed = {}
    for i = #parts - 7, #parts do
      trimmed[#trimmed + 1] = parts[i]
    end
    updated_ts = table.concat(trimmed, ',')
  end
end
redis.call('SET', tkey, updated_ts, 'EX', 600)

local pkey = 'ag:paths:ses:' .. sid
local pcount = redis.call('SCARD', pkey)
if pcount < 200 then
  local added = redis.call('SADD', pkey, req_path)
  if pcount == 0 and added > 0 then
    redis.call('EXPIRE', pkey, 600)
  end
  pcount = pcount + added
end

local risk_ip = redis.call('HGETALL', 'ag:risk:ip:' .. ip)
local risk_ja4 = redis.call('HGETALL', 'ag:risk:ja4:' .. ja4)
local risk_ses = redis.call('HGETALL', 'ag:risk:session:' .. sid)

local eff_dev = dev_fp
if eff_dev == '' and #risk_ses > 0 then
  for i = 1, #risk_ses, 2 do
    if risk_ses[i] == 'device_fp' and risk_ses[i + 1] ~= '' then
      eff_dev = risk_ses[i + 1]
      break
    end
  end
end

local risk_dev = {}
if eff_dev ~= '' then
  risk_dev = redis.call('HGETALL', 'ag:risk:device:' .. eff_dev)
end

local risk_agent = {}
if agent_id ~= '' then
  risk_agent = redis.call('HGETALL', 'ag:risk:agent:' .. agent_id)
end

return {
  ip_10s,
  ip_60s,
  ses_10s,
  ses_60s,
  agent_1s,
  updated_ts,
  pcount,
  eff_dev,
  risk_ip,
  risk_ja4,
  risk_ses,
  risk_dev,
  risk_agent
}
`

const telemetryMergeLuaSource = `
local key = KEYS[1]
local ttl_sec = tonumber(ARGV[1])
local score = ARGV[2]
local class = ARGV[3]
local source = ARGV[4]
local reason = ARGV[5]
local updated_at = ARGV[6]
local pe = ARGV[7]
local se = ARGV[8]
local wd = ARGV[9]
local cdp = ARGV[10]
local sgl = ARGV[11]
local dev_fp = ARGV[12]

local cur_src = redis.call('HGET', key, 'source')
local cur_rsn = redis.call('HGET', key, 'reason')
local preserve = (cur_src == 'human_feedback' or cur_src == 'llm' or cur_src == 'graph' or (cur_src == 'edge' and cur_rsn == 'honeypot_trap_hit'))

if not preserve then
  redis.call('HSET', key,
    'score', score,
    'classification', class,
    'source', source,
    'reason', reason,
    'updated_at', updated_at
  )
end

redis.call('HSET', key,
  'has_beacon', '1',
  'pointer_entropy', pe,
  'scroll_entropy', se,
  'webdriver', wd,
  'cdp_artifacts', cdp,
  'software_gl', sgl
)
if dev_fp ~= '' then
  redis.call('HSET', key, 'device_fp', dev_fp)
end
if ttl_sec > 0 then
  redis.call('EXPIRE', key, ttl_sec)
end
return 1
`

type cachedPolicy struct {
	policy    model.Policy
	expiresAt int64
}

// HybridStore uses Redis as primary store with 500ms in-process policy caching
// and transparent fallback to MemoryStore if Redis is unavailable.
type HybridStore struct {
	rdb        *redis.Client
	fallback   *MemoryStore
	hotScript  *redis.Script
	teleScript *redis.Script

	redisUp atomic.Bool

	policyMu    sync.RWMutex
	policyCache cachedPolicy

	adjMu   sync.Mutex
	adjSent map[string]int64
}

// NewHybridStore connects to Redis at cfg.RedisAddr and falls back automatically to MemoryStore if unreachable.
func NewHybridStore(cfg config.Config) *HybridStore {
	mem := NewMemoryStore()
	if cfg.RedisAddr == "" || cfg.RedisAddr == "memory" {
		return &HybridStore{
			fallback: mem,
			adjSent:  make(map[string]int64),
		}
	}

	rdb := redis.NewClient(&redis.Options{
		Addr:         cfg.RedisAddr,
		Password:     cfg.RedisPassword,
		DB:           cfg.RedisDB,
		DialTimeout:  600 * time.Millisecond,
		ReadTimeout:  40 * time.Millisecond,
		WriteTimeout: 40 * time.Millisecond,
		PoolSize:     64,
		MinIdleConns: 8,
	})

	hs := &HybridStore{
		rdb:        rdb,
		fallback:   mem,
		hotScript:  redis.NewScript(hotPathLuaSource),
		teleScript: redis.NewScript(telemetryMergeLuaSource),
		adjSent:    make(map[string]int64, 256),
	}

	ctx, cancel := context.WithTimeout(context.Background(), 700*time.Millisecond)
	defer cancel()
	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Printf("[edge/store] Redis unreachable at %s (%v) -> starting in ultra-fast memory_fallback mode", cfg.RedisAddr, err)
		hs.redisUp.Store(false)
		// Background reconnect probe every 3s in case Redis comes up shortly after.
		go hs.reconnectLoop()
	} else {
		hs.redisUp.Store(true)
		_ = hs.hotScript.Load(ctx, rdb).Err()
		_ = hs.teleScript.Load(ctx, rdb).Err()
		log.Printf("[edge/store] Connected to Redis at %s", cfg.RedisAddr)
	}
	return hs
}

func (h *HybridStore) reconnectLoop() {
	if h.rdb == nil {
		return
	}
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		if h.redisUp.Load() {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		err := h.rdb.Ping(ctx).Err()
		cancel()
		if err == nil {
			h.redisUp.Store(true)
			log.Printf("[edge/store] Reconnected to Redis")
			return
		}
	}
}

func (h *HybridStore) Mode() string {
	if h.rdb != nil && h.redisUp.Load() {
		return "redis"
	}
	return "memory_fallback"
}

func (h *HybridStore) Healthy(ctx context.Context) bool {
	if h.rdb == nil || !h.redisUp.Load() {
		return true // functional via memory fallback
	}
	c, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
	defer cancel()
	return h.rdb.Ping(c).Err() == nil
}

// GetPolicy reads ag:config:policy with a 500ms in-process cache so hot-path policy checks cost ~5ns.
func (h *HybridStore) GetPolicy(ctx context.Context) model.Policy {
	nowNano := time.Now().UnixNano()
	h.policyMu.RLock()
	cp := h.policyCache
	h.policyMu.RUnlock()
	if cp.expiresAt > nowNano {
		return cp.policy
	}

	if h.rdb == nil || !h.redisUp.Load() {
		return h.fallback.GetPolicy(ctx)
	}

	c, cancel := context.WithTimeout(ctx, 25*time.Millisecond)
	raw, err := h.rdb.HGetAll(c, "ag:config:policy").Result()
	cancel()

	var p model.Policy
	if err != nil {
		p = h.fallback.GetPolicy(ctx)
	} else {
		p = ParsePolicyMap(raw)
	}

	h.policyMu.Lock()
	h.policyCache = cachedPolicy{
		policy:    p,
		expiresAt: time.Now().Add(500 * time.Millisecond).UnixNano(),
	}
	h.policyMu.Unlock()
	return p
}

func (h *HybridStore) SetPolicy(ctx context.Context, p model.Policy) error {
	_ = h.fallback.SetPolicy(ctx, p)
	h.policyMu.Lock()
	h.policyCache = cachedPolicy{
		policy:    p,
		expiresAt: time.Now().Add(500 * time.Millisecond).UnixNano(),
	}
	h.policyMu.Unlock()

	if h.rdb == nil || !h.redisUp.Load() {
		return nil
	}
	matrixBytes, _ := json.Marshal(p.ActionMatrix)
	return h.rdb.HSet(ctx, "ag:config:policy", map[string]any{
		"shadow_mode":        strconv.FormatBool(p.ShadowMode),
		"ambiguous_low":      strconv.FormatFloat(p.AmbiguousLow, 'f', 2, 64),
		"ambiguous_high":     strconv.FormatFloat(p.AmbiguousHigh, 'f', 2, 64),
		"throttle_threshold": strconv.FormatFloat(p.ThrottleThreshold, 'f', 2, 64),
		"block_threshold":    strconv.FormatFloat(p.BlockThreshold, 'f', 2, 64),
		"tarpit_ms":          strconv.Itoa(p.TarpitMs),
		"action_matrix":      string(matrixBytes),
	}).Err()
}

func (h *HybridStore) EvaluateHotPath(ctx context.Context, in HotPathInput) (HotPathResult, error) {
	if h.rdb == nil || !h.redisUp.Load() {
		return h.fallback.EvaluateHotPath(ctx, in)
	}

	c, cancel := context.WithTimeout(ctx, 30*time.Millisecond)
	vals, err := h.hotScript.Run(c, h.rdb, nil,
		in.Now.UnixMilli(),
		in.IP,
		in.SessionID,
		in.JA4,
		in.DeviceFP,
		in.AgentID,
		in.Path,
	).Slice()
	cancel()

	if err != nil || len(vals) < 13 {
		// Seamless fallback without dropping or delaying user traffic
		return h.fallback.EvaluateHotPath(ctx, in)
	}

	var res HotPathResult
	res.IPCount10s = asFloat(vals[0])
	res.IPCount60s = asFloat(vals[1])
	res.SessionCount10s = asFloat(vals[2])
	res.SessionCount60s = asFloat(vals[3])
	res.AgentRPS1s = asFloat(vals[4])

	tsStr, _ := vals[5].(string)
	tsList := ParseTimestampsCSV(tsStr)
	res.IntervalCV, res.IntervalCount, res.MeanDeltaMs, res.Metronomic = AnalyzeTimestamps(tsList)

	res.DistinctPaths = int(asInt64(vals[6]))
	res.EffectiveDeviceFP, _ = vals[7].(string)

	if arr, ok := vals[8].([]any); ok {
		res.RiskIP = ParseRiskPairs(arr)
	}
	if arr, ok := vals[9].([]any); ok {
		res.RiskJA4 = ParseRiskPairs(arr)
	}
	if arr, ok := vals[10].([]any); ok {
		res.RiskSession = ParseRiskPairs(arr)
	}
	if arr, ok := vals[11].([]any); ok {
		res.RiskDevice = ParseRiskPairs(arr)
	}
	if arr, ok := vals[12].([]any); ok {
		res.RiskAgent = ParseRiskPairs(arr)
	}
	return res, nil
}

func (h *HybridStore) SetRisk(ctx context.Context, kind, id string, entry model.RiskEntry, ttl time.Duration) error {
	if id == "" {
		return nil
	}
	if entry.UpdatedAt == 0 {
		entry.UpdatedAt = time.Now().UnixMilli()
	}
	_ = h.fallback.SetRisk(ctx, kind, id, entry, ttl)
	if h.rdb == nil || !h.redisUp.Load() {
		return nil
	}
	key := "ag:risk:" + kind + ":" + id
	pipe := h.rdb.Pipeline()
	pipe.HSet(ctx, key, RiskEntryToFields(entry))
	if ttl > 0 {
		pipe.Expire(ctx, key, ttl)
	}
	_, err := pipe.Exec(ctx)
	return err
}

func (h *HybridStore) UpdateTelemetryRisk(ctx context.Context, sessionID, deviceFP string, entry model.RiskEntry, ttl time.Duration) error {
	if entry.UpdatedAt == 0 {
		entry.UpdatedAt = time.Now().UnixMilli()
	}
	_ = h.fallback.UpdateTelemetryRisk(ctx, sessionID, deviceFP, entry, ttl)
	if h.rdb == nil || !h.redisUp.Load() {
		return nil
	}

	ttlSec := int(ttl.Seconds())
	if ttlSec <= 0 {
		ttlSec = 1800
	}
	args := []any{
		ttlSec,
		strconv.FormatFloat(entry.Score, 'f', 4, 64),
		entry.Classification,
		entry.Source,
		entry.Reason,
		strconv.FormatInt(entry.UpdatedAt, 10),
		strconv.FormatFloat(entry.PointerEntropy, 'f', 4, 64),
		strconv.FormatFloat(entry.ScrollEntropy, 'f', 4, 64),
		boolStr01(entry.Webdriver),
		boolStr01(entry.CDPArtifacts),
		boolStr01(entry.SoftwareGL),
		deviceFP,
	}
	if sessionID != "" {
		_ = h.teleScript.Run(ctx, h.rdb, []string{"ag:risk:session:" + sessionID}, args...).Err()
	}
	if deviceFP != "" {
		_ = h.teleScript.Run(ctx, h.rdb, []string{"ag:risk:device:" + deviceFP}, args...).Err()
	}
	return nil
}

func (h *HybridStore) GetRegistryAgent(ctx context.Context, agentID string) (*model.AgentKeyRecord, error) {
	if agentID == "" {
		return nil, nil
	}
	if h.rdb == nil || !h.redisUp.Load() {
		return h.fallback.GetRegistryAgent(ctx, agentID)
	}
	c, cancel := context.WithTimeout(ctx, 25*time.Millisecond)
	raw, err := h.rdb.HGet(c, "ag:registry:agents", agentID).Result()
	cancel()
	if errors.Is(err, redis.Nil) {
		return h.fallback.GetRegistryAgent(ctx, agentID)
	}
	if err != nil {
		return h.fallback.GetRegistryAgent(ctx, agentID)
	}
	var rec model.AgentKeyRecord
	if err := json.Unmarshal([]byte(raw), &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}

func (h *HybridStore) SetRegistryAgent(ctx context.Context, rec model.AgentKeyRecord) error {
	_ = h.fallback.SetRegistryAgent(ctx, rec)
	if h.rdb == nil || !h.redisUp.Load() {
		return nil
	}
	b, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	return h.rdb.HSet(ctx, "ag:registry:agents", rec.AgentID, string(b)).Err()
}

func (h *HybridStore) shouldEnqueueAdjudicate(ev model.EdgeEvent) bool {
	low := ev.AmbiguousLow
	high := ev.AmbiguousHigh
	if low <= 0 && high <= 0 {
		low, high = 0.40, 0.75
	}
	if ev.RiskScore < low || ev.RiskScore > high {
		return false
	}
	if ev.HotCacheSource == "llm" || ev.HotCacheSource == "human_feedback" {
		return false
	}
	if ev.SessionID == "" {
		return false
	}
	nowSec := ev.TsMs / 1000
	h.adjMu.Lock()
	defer h.adjMu.Unlock()
	if len(h.adjSent) > 4096 {
		h.adjSent = make(map[string]int64, 256)
	}
	if last, ok := h.adjSent[ev.SessionID]; ok && nowSec-last < 20 {
		return false
	}
	h.adjSent[ev.SessionID] = nowSec
	return true
}

func (h *HybridStore) EmitEvents(ctx context.Context, events []model.EdgeEvent) error {
	if len(events) == 0 {
		return nil
	}
	_ = h.fallback.EmitEvents(ctx, events)
	if h.rdb == nil || !h.redisUp.Load() {
		return nil
	}

	pipe := h.rdb.Pipeline()
	for _, ev := range events {
		reasonsJSON, _ := json.Marshal(ev.Reasons)
		agentVerStr := "0"
		if ev.AgentVerified {
			agentVerStr = "1"
		}

		// 1. Primary Event Stream ag:events (MAXLEN ~ 50000) per CONTRACTS.md Section 5
		pipe.XAdd(ctx, &redis.XAddArgs{
			Stream: "ag:events",
			MaxLen: 50000,
			Approx: true,
			Values: map[string]any{
				"event_id":        ev.EventID,
				"ts_ms":           strconv.FormatInt(ev.TsMs, 10),
				"event_type":      ev.EventType,
				"site_id":         ev.SiteID,
				"session_id":      ev.SessionID,
				"ip":              ev.IP,
				"asn":             ev.ASN,
				"asn_org":         ev.ASNOrg,
				"ja4":             ev.JA4,
				"device_fp":       ev.DeviceFP,
				"agent_id":        ev.AgentID,
				"agent_operator":  ev.AgentOperator,
				"agent_purpose":   ev.AgentPurpose,
				"agent_verified":  agentVerStr,
				"method":          ev.Method,
				"path":            ev.Path,
				"status":          strconv.Itoa(ev.Status),
				"edge_latency_us": strconv.FormatInt(ev.EdgeLatencyUs, 10),
				"risk_score":      strconv.FormatFloat(ev.RiskScore, 'f', 4, 64),
				"classification":  ev.Classification,
				"action":          ev.Action,
				"intended_action": ev.IntendedAction,
				"shadow_mode":     strconv.FormatBool(ev.ShadowMode),
				"ua":              ev.UA,
				"pointer_entropy": strconv.FormatFloat(ev.PointerEntropy, 'f', 4, 64),
				"scroll_entropy":  strconv.FormatFloat(ev.ScrollEntropy, 'f', 4, 64),
				"webdriver":       strconv.FormatBool(ev.Webdriver),
				"software_gl":     strconv.FormatBool(ev.SoftwareGL),
				"reasons_json":    string(reasonsJSON),
			},
		})

		// 2. Tier 3 Ambiguous Queue Stream ag:adjudicate (MAXLEN ~ 5000)
		if h.shouldEnqueueAdjudicate(ev) {
			triggerReason := "ambiguous_band"
			if len(ev.Reasons) > 0 {
				triggerReason = ev.Reasons[0]
			}
			pipe.XAdd(ctx, &redis.XAddArgs{
				Stream: "ag:adjudicate",
				MaxLen: 5000,
				Approx: true,
				Values: map[string]any{
					"session_id":     ev.SessionID,
					"site_id":        ev.SiteID,
					"ip":             ev.IP,
					"ja4":            ev.JA4,
					"device_fp":      ev.DeviceFP,
					"risk_score":     strconv.FormatFloat(ev.RiskScore, 'f', 4, 64),
					"trigger_reason": triggerReason,
					"ts_ms":          strconv.FormatInt(ev.TsMs, 10),
				},
			})
		}

		// 3. Dashboard Metrics & Recent Feeds (for HTTP request evaluations & telemetry)
		if ev.EventType == "http" {
			pipe.HIncrBy(ctx, "ag:stats:totals", "total_requests", 1)
			pipe.HIncrBy(ctx, "ag:stats:totals", "class:"+ev.Classification, 1)
			pipe.HIncrBy(ctx, "ag:stats:totals", "action:"+ev.Action, 1)
			pipe.HIncrBy(ctx, "ag:stats:totals", "latency_us_sum", ev.EdgeLatencyUs)
			pipe.HIncrBy(ctx, "ag:stats:totals", "latency_count", 1)
			if saved := estimateBandwidthSaved(ev.Action, ev.Status); saved > 0 {
				pipe.HIncrBy(ctx, "ag:stats:totals", "bandwidth_saved_bytes", saved)
			}

			minKey := "ag:stats:minute:" + time.UnixMilli(ev.TsMs).UTC().Format("200601021504")
			pipe.HIncrBy(ctx, minKey, ev.Classification, 1)
			if ev.Action == model.ActionThrottle || ev.Action == model.ActionChallenge || ev.Action == model.ActionBlock || ev.Status == 429 {
				pipe.HIncrBy(ctx, minKey, "throttled_or_blocked", 1)
			}
			pipe.Expire(ctx, minKey, 7200*time.Second)

			if evJSON, err := json.Marshal(ev); err == nil {
				pipe.LPush(ctx, "ag:recent:events", string(evJSON))
				pipe.LTrim(ctx, "ag:recent:events", 0, 199)

				liveMsg, _ := json.Marshal(map[string]any{
					"type":    "request",
					"payload": ev,
				})
				pipe.Publish(ctx, "ag:live", string(liveMsg))
			}
		} else if ev.EventType == "telemetry" {
			// Also publish telemetry updates on ag:live as "request" feed item if desired, or keep ag:recent:events clean HTTP requests.
			liveMsg, _ := json.Marshal(map[string]any{
				"type":    "request",
				"payload": ev,
			})
			pipe.Publish(ctx, "ag:live", string(liveMsg))
		}
	}

	_, err := pipe.Exec(ctx)
	return err
}

func estimateBandwidthSaved(action string, status int) int64 {
	if action == model.ActionBlock || action == model.ActionChallenge || status == 429 {
		return 24576
	}
	if action == model.ActionServeLite {
		return 14336
	}
	return 0
}

// FallbackStore returns the underlying MemoryStore (useful for tests).
func (h *HybridStore) FallbackStore() *MemoryStore {
	return h.fallback
}

func (h *HybridStore) Close() error {
	if h.rdb != nil {
		return h.rdb.Close()
	}
	return nil
}

func asFloat(v any) float64 {
	switch x := v.(type) {
	case string:
		f, _ := strconv.ParseFloat(x, 64)
		return f
	case int64:
		return float64(x)
	case float64:
		return x
	default:
		return 0
	}
}

func asInt64(v any) int64 {
	switch x := v.(type) {
	case int64:
		return x
	case string:
		n, _ := strconv.ParseInt(x, 10, 64)
		return n
	default:
		return 0
	}
}
