.PHONY: help test build-sdk build-edge build-web deploy deploy-cloud attach-domain switch-gpu-worker dns simulate

export PATH := /opt/homebrew/bin:/usr/local/bin:$(PATH)

help:
	@echo "AgenDetect Monorepo Commands:"
	@echo "  make build-sdk         - Bundle agent-guard.js (<8KB gzipped) & test RFC 9421 signers"
	@echo "  make build-edge        - Compile & unit-test Tier 1 Go Fast Edge Gate"
	@echo "  make build-web         - Build Next.js agendetect.com website & Control Plane"
	@echo "  make test              - Run unit tests across Edge, SDK, Graph, Adjudicator, and Simulator"
	@echo "  make deploy-cloud      - Deploy serverless Next.js + S3 Cloud Engine to AWS Amplify (us-east-1)"
	@echo "  make attach-domain     - Attach agendetect.com + wildcard SSL in AWS Amplify"
	@echo "  make switch-gpu-worker - Switch 192.168.0.192 to ZERO-inbound-port outbound RTX 3080 worker"
	@echo "  make deploy            - (Legacy self-hosted) Deploy full Docker Compose + Caddy stack"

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

deploy-cloud:
	./deploy/deploy-amplify.sh

attach-domain:
	./deploy/attach-amplify-domain.sh

switch-gpu-worker:
	./deploy/switch-to-outbound-worker.sh

dns:
	./deploy/route53-sync.sh

deploy:
	./deploy/deploy-aws-vm.sh

deploy-lan:
	./deploy/deploy-remote.sh
