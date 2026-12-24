package selfid

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"agendetect/edge/internal/model"
	"agendetect/edge/internal/store"
)

type demoFixtureKey struct {
	AgentID           string `json:"agent_id"`
	Operator          string `json:"operator"`
	AgentName         string `json:"agent_name"`
	Purpose           string `json:"purpose"`
	MaxRPS            int    `json:"max_rps"`
	PublicKeyHex      string `json:"public_key_hex"`
	PublicKeyB64URL   string `json:"public_key_b64url"`
	PrivateSeedHex    string `json:"private_seed_hex"`
	PrivateSeedB64URL string `json:"private_seed_b64url"`
}

type demoFixturesFile struct {
	Keys []demoFixtureKey `json:"keys"`
}

func loadDemoFixtures(t testing.TB) []demoFixtureKey {
	t.Helper()
	path := filepath.Join("..", "..", "..", "shared", "agent-keys.demo-fixtures.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("failed to read demo fixtures at %s: %v", path, err)
	}
	var f demoFixturesFile
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatalf("failed to unmarshal demo fixtures: %v", err)
	}
	if len(f.Keys) == 0 {
		t.Fatalf("expected non-empty demo fixture keys")
	}
	return f.Keys
}

func signAgentRequest(t testing.TB, r *http.Request, fix demoFixtureKey, ts int64, maxRPS float64, rfc9421 bool) {
	t.Helper()
	seed, err := hex.DecodeString(fix.PrivateSeedHex)
	if err != nil {
		t.Fatalf("decode seed hex: %v", err)
	}
	priv := ed25519.NewKeyFromSeed(seed)

	claims := model.AgentIdentityClaims{
		AgentID:   fix.AgentID,
		Operator:  fix.Operator,
		AgentName: fix.AgentName,
		Purpose:   fix.Purpose,
		MaxRPS:    maxRPS,
		TS:        ts,
		Nonce:     "nonce_test_1234",
	}
	claimsJSON, _ := json.Marshal(claims)
	rawIdentity := base64.RawURLEncoding.EncodeToString(claimsJSON)

	signingInput := BuildSigningInput(r.Method, RequestPathWithQuery(r), rawIdentity)
	sig := ed25519.Sign(priv, signingInput)

	r.Header.Set("Agent-Identity", rawIdentity)
	if rfc9421 {
		r.Header.Set("Signature", "ag=:"+base64.StdEncoding.EncodeToString(sig)+":")
	} else {
		r.Header.Set("Agent-Signature", base64.RawURLEncoding.EncodeToString(sig))
	}
}

func TestVerifier_ValidDemoFixturesAndRFC9421(t *testing.T) {
	fixtures := loadDemoFixtures(t)
	pubPath := filepath.Join("..", "..", "..", "shared", "agent-keys.public.json")
	mem := store.NewMemoryStore()
	v := NewVerifier(pubPath, mem)

	if v.LoadedStaticCount() != 3 {
		t.Fatalf("expected 3 static keys loaded, got %d", v.LoadedStaticCount())
	}

	now := time.Now()
	for i, fix := range fixtures {
		seed, _ := hex.DecodeString(fix.PrivateSeedHex)
		priv := ed25519.NewKeyFromSeed(seed)
		pubHex := hex.EncodeToString(priv.Public().(ed25519.PublicKey))
		if pubHex != fix.PublicKeyHex {
			t.Fatalf("fixture %s seed does not match public_key_hex: got %s want %s", fix.AgentID, pubHex, fix.PublicKeyHex)
		}

		req := httptest.NewRequest(http.MethodGet, "/catalog/gpu-clusters?page=1&sort=price", nil)
		useRFC9421 := i%2 == 1
		signAgentRequest(t, req, fix, now.Unix(), float64(fix.MaxRPS), useRFC9421)

		res := v.Verify(context.Background(), req, now)
		if !res.Present || !res.Verified || res.Agent == nil {
			t.Fatalf("expected fixture %s to verify (rfc9421=%v), got %+v", fix.AgentID, useRFC9421, res)
		}
		if res.Agent.AgentID != fix.AgentID || res.Agent.Operator != fix.Operator {
			t.Fatalf("unexpected verified agent metadata: %+v", res.Agent)
		}
	}
}

func TestVerifier_ForgedAndExpiredSignatures(t *testing.T) {
	fixtures := loadDemoFixtures(t)
	pubPath := filepath.Join("..", "..", "..", "shared", "agent-keys.public.json")
	v := NewVerifier(pubPath, store.NewMemoryStore())
	now := time.Now()

	// 1. Tampered request path after signing -> invalid_agent_signature
	reqTampered := httptest.NewRequest(http.MethodGet, "/catalog/item-1", nil)
	signAgentRequest(t, reqTampered, fixtures[0], now.Unix(), 15, false)
	reqTampered.URL.Path = "/catalog/admin-export"
	reqTampered.RequestURI = "/catalog/admin-export"

	res := v.Verify(context.Background(), reqTampered, now)
	if !res.Present || res.Verified || res.Reason != "invalid_agent_signature" {
		t.Fatalf("expected tampered path to fail with invalid_agent_signature, got %+v", res)
	}

	// 2. Forged signature bytes (wrong key signing for ag_perplexity_verified)
	reqWrongKey := httptest.NewRequest(http.MethodPost, "/api/search", bytes.NewReader([]byte(`{}`)))
	forgedFixture := fixtures[0]
	forgedFixture.PrivateSeedHex = fixtures[1].PrivateSeedHex // sign Perplexity claim with Anthropic seed
	signAgentRequest(t, reqWrongKey, forgedFixture, now.Unix(), 15, false)

	resWrong := v.Verify(context.Background(), reqWrongKey, now)
	if !resWrong.Present || resWrong.Verified || resWrong.Reason != "invalid_agent_signature" {
		t.Fatalf("expected wrong-key signature to fail with invalid_agent_signature, got %+v", resWrong)
	}

	// 3. Replay attack outside 300s timestamp window
	reqExpired := httptest.NewRequest(http.MethodGet, "/pricing", nil)
	signAgentRequest(t, reqExpired, fixtures[0], now.Unix()-360, 15, false)
	resExp := v.Verify(context.Background(), reqExpired, now)
	if !resExp.Present || resExp.Verified || resExp.Reason != "invalid_agent_signature" {
		t.Fatalf("expected expired signature to fail with invalid_agent_signature, got %+v", resExp)
	}
}

func TestVerifier_DynamicRegistryFallbackAndCache(t *testing.T) {
	mem := store.NewMemoryStore()
	v := NewVerifier("", mem) // No static keys file

	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatalf("generate ed25519 key: %v", err)
	}

	dynRec := model.AgentKeyRecord{
		AgentID:      "ag_dashboard_minted_01",
		Operator:     "Acme AI Labs",
		AgentName:    "AcmeIndexer/1.0",
		Purpose:      "rag_grounding",
		MaxRPS:       12,
		PublicKeyHex: hex.EncodeToString(pub),
	}
	if err := mem.SetRegistryAgent(context.Background(), dynRec); err != nil {
		t.Fatalf("SetRegistryAgent: %v", err)
	}

	now := time.Now()
	claims := model.AgentIdentityClaims{
		AgentID:   dynRec.AgentID,
		Operator:  dynRec.Operator,
		AgentName: dynRec.AgentName,
		Purpose:   dynRec.Purpose,
		MaxRPS:    12,
		TS:        now.Unix(),
		Nonce:     "dyn_nonce_1",
	}
	rawClaims, _ := json.Marshal(claims)
	idHeader := base64.RawURLEncoding.EncodeToString(rawClaims)

	req := httptest.NewRequest(http.MethodGet, "/articles/agentic-web", nil)
	sig := ed25519.Sign(priv, BuildSigningInput(req.Method, RequestPathWithQuery(req), idHeader))
	req.Header.Set("Agent-Identity", idHeader)
	req.Header.Set("Agent-Signature", base64.RawURLEncoding.EncodeToString(sig))

	res := v.Verify(context.Background(), req, now)
	if !res.Verified || res.Agent == nil || res.Agent.AgentID != "ag_dashboard_minted_01" {
		t.Fatalf("expected dynamically minted agent key to verify, got %+v", res)
	}
}
