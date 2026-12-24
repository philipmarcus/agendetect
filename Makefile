.PHONY: help test build-sdk build-edge build-web deploy dns simulate

export PATH := /opt/homebrew/bin:/usr/local/bin:$(PATH)

help:
	@echo "AgenDetect Monorepo Commands:"
	@echo "  make build-sdk   - Bundle agent-guard.js (<8KB gzipped) & test RFC 9421 signers"
	@echo "  make build-edge  - Compile & unit-test Tier 1 Go Fast Edge Gate"
	@echo "  make build-web   - Build Next.js agendetect.com website & Control Plane"
	@echo "  make test        - Run unit tests across Edge, SDK, Graph, Adjudicator, and Simulator"
	@echo "  make dns         - Sync Route 53 A records for agendetect.com"
	@echo "  make deploy      - Rsync & deploy Docker Compose + Caddy stack to 192.168.0.192"

build-sdk:
	cd sdk && npm run build && npm test

build-edge:
	cd edge && go test -v ./... && go build -o bin/edge-server ./cmd/edge

build-web:
	cd dashboard && npm run build

test: build-sdk build-edge
	cd demo-target && node test.mjs
	/opt/homebrew/bin/python3 -m venv /tmp/ag_test_venv && \
		/tmp/ag_test_venv/bin/pip install -q -r graph/requirements.txt -r adjudicator/requirements.txt -r simulator/requirements.txt && \
		/tmp/ag_test_venv/bin/pytest -v graph adjudicator simulator

dns:
	./deploy/route53-sync.sh

deploy:
	./deploy/deploy-remote.sh
