package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"agendetect/edge/internal/config"
	"agendetect/edge/internal/detector"
	"agendetect/edge/internal/events"
	"agendetect/edge/internal/selfid"
	"agendetect/edge/internal/server"
	"agendetect/edge/internal/store"
)

func main() {
	cfg := config.Load()

	st := store.NewHybridStore(cfg)
	defer st.Close()

	verifier := selfid.NewVerifier(cfg.AgentKeysPath, st)
	log.Printf("[edge] Loaded %d static Ed25519 agent keys from %s", verifier.LoadedStaticCount(), cfg.AgentKeysPath)

	engine := detector.NewEngine(cfg, st, verifier)
	pipeline := events.NewPipeline(st, 8192, 4)
	defer pipeline.Close()

	handler, err := server.NewHandler(cfg, st, verifier, engine, pipeline)
	if err != nil {
		log.Fatalf("[edge] Failed to initialize server handler: %v", err)
	}

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	go func() {
		log.Printf("[edge] AgenDetect Tier 1 Fast Edge Gate listening on :%s -> upstream %s (store=%s)",
			cfg.Port, cfg.UpstreamURL, st.Mode())
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[edge] HTTP server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh

	log.Printf("[edge] Shutting down gracefully...")
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
	pipeline.Close()
}
