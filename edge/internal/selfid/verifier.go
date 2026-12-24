package selfid

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"agendetect/edge/internal/model"
	"agendetect/edge/internal/store"
)

const (
	replayWindowSec = 300
	dynamicCacheTTL = 5 * time.Second
)

type parsedAgentKey struct {
	record model.AgentKeyRecord
	pubKey ed25519.PublicKey
}

type cachedDynamicKey struct {
	key       *parsedAgentKey
	expiresAt int64
}

// VerifyResult describes the outcome of checking Agent-Identity + Agent-Signature.
type VerifyResult struct {
	Present         bool
	Verified        bool
	Agent           *model.VerifiedAgentInfo
	Claims          *model.AgentIdentityClaims
	Reason          string
	SecondaryReason string
}

// Verifier validates RFC 9421 / Ed25519 self-identifying agent headers.
type Verifier struct {
	store store.Store

	staticMu   sync.RWMutex
	staticKeys map[string]parsedAgentKey

	dynMu    sync.RWMutex
	dynCache map[string]cachedDynamicKey
}

// NewVerifier loads static public keys from keysPath (if readable) and wires Redis registry fallback.
func NewVerifier(keysPath string, st store.Store) *Verifier {
	v := &Verifier{
		store:      st,
		staticKeys: make(map[string]parsedAgentKey, 8),
		dynCache:   make(map[string]cachedDynamicKey, 32),
	}
	if keysPath != "" {
		_ = v.LoadStaticFile(keysPath)
	}
	return v
}

// LoadStaticFile loads or reloads static agent public keys from JSON file.
func (v *Verifier) LoadStaticFile(path string) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var file model.AgentKeysFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return err
	}
	loaded := make(map[string]parsedAgentKey, len(file.Keys))
	for _, rec := range file.Keys {
		pk, err := parsePublicKey(rec)
		if err != nil || rec.AgentID == "" {
			continue
		}
		loaded[rec.AgentID] = parsedAgentKey{
			record: rec,
			pubKey: pk,
		}
	}
	v.staticMu.Lock()
	v.staticKeys = loaded
	v.staticMu.Unlock()
	return nil
}

// LoadedStaticCount returns how many static agent keys were loaded from disk.
func (v *Verifier) LoadedStaticCount() int {
	v.staticMu.RLock()
	n := len(v.staticKeys)
	v.staticMu.RUnlock()
	return n
}

// Verify checks Agent-Identity and Agent-Signature (or RFC 9421 Signature: ag=:<b64>:).
func (v *Verifier) Verify(ctx context.Context, r *http.Request, now time.Time) VerifyResult {
	rawIdentity := strings.TrimSpace(r.Header.Get("Agent-Identity"))
	rawSig := extractSignature(r.Header)

	if rawIdentity == "" && rawSig == "" {
		return VerifyResult{Present: false}
	}
	if rawIdentity == "" || rawSig == "" {
		return VerifyResult{
			Present:         true,
			Verified:        false,
			Reason:          "invalid_agent_signature",
			SecondaryReason: "incomplete_agent_headers",
		}
	}

	idBytes, err := decodeBase64Flexible(rawIdentity)
	if err != nil {
		return VerifyResult{
			Present:         true,
			Verified:        false,
			Reason:          "invalid_agent_signature",
			SecondaryReason: "malformed_agent_identity_b64",
		}
	}

	var claims model.AgentIdentityClaims
	if err := json.Unmarshal(idBytes, &claims); err != nil || strings.TrimSpace(claims.AgentID) == "" {
		return VerifyResult{
			Present:         true,
			Verified:        false,
			Reason:          "invalid_agent_signature",
			SecondaryReason: "malformed_agent_identity_json",
		}
	}

	// Check replay window: abs(now_unix - ts) <= 300s
	diff := now.Unix() - claims.TS
	if diff < 0 {
		diff = -diff
	}
	if diff > replayWindowSec {
		return VerifyResult{
			Present:         true,
			Verified:        false,
			Claims:          &claims,
			Reason:          "invalid_agent_signature",
			SecondaryReason: "agent_signature_timestamp_expired",
		}
	}

	sigBytes, err := decodeBase64Flexible(rawSig)
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return VerifyResult{
			Present:         true,
			Verified:        false,
			Claims:          &claims,
			Reason:          "invalid_agent_signature",
			SecondaryReason: "malformed_ed25519_signature",
		}
	}

	signingInput := BuildSigningInput(r.Method, RequestPathWithQuery(r), rawIdentity)

	keyEntry, ok := v.lookupStatic(claims.AgentID)
	verified := false
	if ok && ed25519.Verify(keyEntry.pubKey, signingInput, sigBytes) {
		verified = true
	}

	// If not in static file or static key didn't match (e.g. dynamic Dashboard key or rotated key),
	// consult 5s-cached Redis HGET ag:registry:agents <agent_id>.
	if !verified {
		if dynKey := v.lookupDynamic(ctx, claims.AgentID, now); dynKey != nil {
			if ed25519.Verify(dynKey.pubKey, signingInput, sigBytes) {
				keyEntry = *dynKey
				verified = true
			}
		}
	}

	if !verified {
		sec := "ed25519_verification_failed"
		if !ok {
			sec = "unknown_or_invalid_agent_key"
		}
		return VerifyResult{
			Present:         true,
			Verified:        false,
			Claims:          &claims,
			Reason:          "invalid_agent_signature",
			SecondaryReason: sec,
		}
	}

	maxRPS := claims.MaxRPS
	if maxRPS <= 0 && keyEntry.record.MaxRPS > 0 {
		maxRPS = float64(keyEntry.record.MaxRPS)
	}
	if maxRPS <= 0 {
		maxRPS = 10
	}

	operator := claims.Operator
	if operator == "" {
		operator = keyEntry.record.Operator
	}
	agentName := claims.AgentName
	if agentName == "" {
		agentName = keyEntry.record.AgentName
	}
	purpose := claims.Purpose
	if purpose == "" {
		purpose = keyEntry.record.Purpose
	}

	return VerifyResult{
		Present:  true,
		Verified: true,
		Claims:   &claims,
		Agent: &model.VerifiedAgentInfo{
			AgentID:   claims.AgentID,
			Operator:  operator,
			AgentName: agentName,
			Purpose:   purpose,
			MaxRPS:    maxRPS,
		},
		Reason: "valid_ed25519_agent_signature",
	}
}

// BuildSigningInput builds the exact UTF-8 byte payload per CONTRACTS.md Section 2:
// {UPPERCASE_HTTP_METHOD}\n{REQUEST_PATH_WITH_QUERY}\n{RAW_AGENT_IDENTITY_HEADER}
func BuildSigningInput(method, pathWithQuery, rawIdentityHeader string) []byte {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == "" {
		m = "GET"
	}
	if pathWithQuery == "" {
		pathWithQuery = "/"
	}
	buf := make([]byte, 0, len(m)+1+len(pathWithQuery)+1+len(rawIdentityHeader))
	buf = append(buf, m...)
	buf = append(buf, '\n')
	buf = append(buf, pathWithQuery...)
	buf = append(buf, '\n')
	buf = append(buf, rawIdentityHeader...)
	return buf
}

// RequestPathWithQuery extracts the exact path + raw query string from an http.Request.
func RequestPathWithQuery(r *http.Request) string {
	if r == nil || r.URL == nil {
		return "/"
	}
	if u := r.URL.RequestURI(); u != "" {
		return u
	}
	if r.URL.Path != "" {
		return r.URL.Path
	}
	return "/"
}

func (v *Verifier) lookupStatic(agentID string) (parsedAgentKey, bool) {
	v.staticMu.RLock()
	k, ok := v.staticKeys[agentID]
	v.staticMu.RUnlock()
	return k, ok
}

func (v *Verifier) lookupDynamic(ctx context.Context, agentID string, now time.Time) *parsedAgentKey {
	if v.store == nil || agentID == "" {
		return nil
	}
	nowNano := now.UnixNano()
	v.dynMu.RLock()
	entry, ok := v.dynCache[agentID]
	v.dynMu.RUnlock()
	if ok && entry.expiresAt > nowNano {
		return entry.key
	}

	rec, err := v.store.GetRegistryAgent(ctx, agentID)
	var parsed *parsedAgentKey
	if err == nil && rec != nil {
		if pk, err := parsePublicKey(*rec); err == nil {
			parsed = &parsedAgentKey{
				record: *rec,
				pubKey: pk,
			}
		}
	}

	if parsed != nil {
		v.dynMu.Lock()
		if len(v.dynCache) > 2048 {
			v.dynCache = make(map[string]cachedDynamicKey, 32)
		}
		v.dynCache[agentID] = cachedDynamicKey{
			key:       parsed,
			expiresAt: now.Add(dynamicCacheTTL).UnixNano(),
		}
		v.dynMu.Unlock()
	}
	return parsed
}

func extractSignature(h http.Header) string {
	if s := strings.TrimSpace(h.Get("Agent-Signature")); s != "" {
		// Also tolerate accidental `:...:` wrapping on Agent-Signature
		return strings.Trim(s, ":")
	}
	rawRFC := strings.TrimSpace(h.Get("Signature"))
	if rawRFC == "" {
		return ""
	}
	// RFC 9421 structured dictionary byte sequence: Signature: ag=:<b64>:
	if idx := strings.Index(rawRFC, "ag=:"); idx >= 0 {
		rest := rawRFC[idx+4:]
		if end := strings.IndexByte(rest, ':'); end > 0 {
			return strings.TrimSpace(rest[:end])
		}
		return strings.Trim(rest, ":")
	}
	if idx := strings.Index(rawRFC, "=:"); idx >= 0 {
		rest := rawRFC[idx+2:]
		if end := strings.IndexByte(rest, ':'); end > 0 {
			return strings.TrimSpace(rest[:end])
		}
		return strings.Trim(rest, ":")
	}
	return strings.Trim(rawRFC, ":")
}

func parsePublicKey(rec model.AgentKeyRecord) (ed25519.PublicKey, error) {
	if hx := strings.TrimSpace(rec.PublicKeyHex); hx != "" {
		b, err := hex.DecodeString(hx)
		if err == nil && len(b) == ed25519.PublicKeySize {
			return ed25519.PublicKey(b), nil
		}
	}
	if b64 := strings.TrimSpace(rec.PublicKeyB64URL); b64 != "" {
		b, err := decodeBase64Flexible(b64)
		if err == nil && len(b) == ed25519.PublicKeySize {
			return ed25519.PublicKey(b), nil
		}
	}
	return nil, errors.New("invalid ed25519 public key")
}

func decodeBase64Flexible(s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	if b, err := base64.URLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	if b, err := base64.RawStdEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.StdEncoding.DecodeString(s)
}
