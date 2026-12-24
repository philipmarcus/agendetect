package config

import (
	"net/url"
	"os"
	"strconv"
	"strings"
)

// Config holds runtime configuration for the Tier 1 Fast Edge service.
type Config struct {
	Port            string
	RedisAddr       string
	RedisPassword   string
	RedisDB         int
	UpstreamURL     string
	AgentKeysPath   string
	SDKBundlePath   string
	SimulatorSecret string
	DefaultSiteID   string
	ClearanceSecret string
}

// Load reads environment variables with production-ready defaults matching docker-compose.yml.
func Load() Config {
	redisAddr := strings.TrimSpace(os.Getenv("REDIS_ADDR"))
	redisPassword := os.Getenv("REDIS_PASSWORD")
	redisDB := 0

	if redisAddr == "" {
		if rawURL := strings.TrimSpace(os.Getenv("REDIS_URL")); rawURL != "" {
			if u, err := url.Parse(rawURL); err == nil && u.Host != "" {
				redisAddr = u.Host
				if u.User != nil {
					if pw, ok := u.User.Password(); ok {
						redisPassword = pw
					}
				}
				if p := strings.TrimPrefix(u.Path, "/"); p != "" {
					if db, err := strconv.Atoi(p); err == nil {
						redisDB = db
					}
				}
			}
		}
	}
	if redisAddr == "" {
		redisAddr = "127.0.0.1:6379"
	}

	agentKeysPath := envOr("AGENT_KEYS_PATH", resolveExistingPath(
		"/app/shared/agent-keys.public.json",
		"../shared/agent-keys.public.json",
		"shared/agent-keys.public.json",
	))

	sdkBundlePath := envOr("SDK_BUNDLE_PATH", resolveExistingPath(
		"/app/sdk/dist/agent-guard.js",
		"../sdk/dist/agent-guard.js",
		"sdk/dist/agent-guard.js",
	))

	return Config{
		Port:            envOr("PORT", "8080"),
		RedisAddr:       redisAddr,
		RedisPassword:   redisPassword,
		RedisDB:         redisDB,
		UpstreamURL:     envOr("UPSTREAM_URL", "http://demo-target:8085"),
		AgentKeysPath:   agentKeysPath,
		SDKBundlePath:   sdkBundlePath,
		SimulatorSecret: envOr("SIMULATOR_SECRET", "ag_sim_internal_9f4e2d1a"),
		DefaultSiteID:   envOr("DEFAULT_SITE_ID", "demo.agendetect.com"),
		ClearanceSecret: envOr("CLEARANCE_SECRET", "ag_clearance_hmac_secret_2026"),
	}
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func resolveExistingPath(candidates ...string) string {
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	if len(candidates) > 0 {
		return candidates[0]
	}
	return ""
}
