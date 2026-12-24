package store

import (
	"context"
	"testing"
	"time"

	"agendetect/edge/internal/config"
	"agendetect/edge/internal/model"
)

func TestAnalyzeTimestamps_MetronomicDetection(t *testing.T) {
	// Automated scraper sleeping exactly 500ms (+/- 5ms) across 6 requests -> low CV (< 0.10) -> metronomic = true
	botTS := []int64{1000, 1502, 2001, 2504, 3003, 3505}
	cv, count, _, metro := AnalyzeTimestamps(botTS)
	if !metro || count != 5 || cv >= 0.10 {
		t.Fatalf("expected metronomic=true for 500ms bot loop, got metro=%v cv=%.4f count=%d", metro, cv, count)
	}

	// Natural human browsing with organic pauses -> high CV -> metronomic = false
	humanTS := []int64{1000, 1320, 4850, 5600, 14200, 15900}
	hCV, _, _, hMetro := AnalyzeTimestamps(humanTS)
	if hMetro || hCV < 0.25 {
		t.Fatalf("expected metronomic=false for organic human intervals, got metro=%v cv=%.4f", hMetro, hCV)
	}
}

func TestHybridStore_AutomaticMemoryFallback(t *testing.T) {
	// Unreachable Redis port falls back seamlessly to in-memory store
	hs := NewHybridStore(config.Config{
		RedisAddr: "127.0.0.1:1",
	})
	defer hs.Close()

	if hs.Mode() != "memory_fallback" {
		t.Fatalf("expected memory_fallback mode when Redis unreachable, got %s", hs.Mode())
	}
	if !hs.Healthy(context.Background()) {
		t.Fatalf("expected Healthy() == true via fallback")
	}

	res, err := hs.EvaluateHotPath(context.Background(), HotPathInput{
		Now:       time.Now(),
		IP:        "203.0.113.1",
		SessionID: "ses_1",
		JA4:       "ja4_h2_11223344",
		Path:      "/pricing",
	})
	if err != nil || res.DistinctPaths != 1 {
		t.Fatalf("unexpected fallback EvaluateHotPath result: %+v err=%v", res, err)
	}

	// Verify authoritative graph risk cannot be downgraded by subsequent telemetry beacon
	_ = hs.SetRisk(context.Background(), "session", "ses_1", model.RiskEntry{
		Score:          0.92,
		Classification: model.ClassScraperSwarm,
		Source:         "graph",
		Reason:         "cluster_match",
	}, 10*time.Minute)

	_ = hs.UpdateTelemetryRisk(context.Background(), "ses_1", "dev_1", model.RiskEntry{
		Score:          0.10,
		Classification: model.ClassHuman,
		Source:         "edge",
		Reason:         "high_pointer_entropy_beacon",
		PointerEntropy: 3.5,
	}, 10*time.Minute)

	res2, _ := hs.EvaluateHotPath(context.Background(), HotPathInput{
		Now:       time.Now(),
		IP:        "203.0.113.1",
		SessionID: "ses_1",
		JA4:       "ja4_h2_11223344",
		Path:      "/catalog",
	})
	if res2.RiskSession.Source != "graph" || res2.RiskSession.Score != 0.92 || res2.EffectiveDeviceFP != "dev_1" {
		t.Fatalf("expected graph verdict preserved while linking device_fp, got %+v", res2.RiskSession)
	}
}
