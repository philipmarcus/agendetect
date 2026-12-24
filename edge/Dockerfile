# syntax=docker/dockerfile:1
FROM golang:1.23-alpine AS builder

WORKDIR /src

# Stage shared keys and optional compiled SDK bundle from monorepo root build context (.)
COPY shared/agent-keys.public.json /out/shared/agent-keys.public.json
COPY sdk/ /tmp/sdk/
RUN mkdir -p /out/sdk/dist && \
    if [ -f /tmp/sdk/dist/agent-guard.js ]; then \
      cp /tmp/sdk/dist/agent-guard.js /out/sdk/dist/agent-guard.js; \
    fi && \
    rm -rf /tmp/sdk

# Download dependencies first for layer caching
COPY edge/go.mod edge/go.sum* ./edge/
WORKDIR /src/edge
RUN go mod download

# Copy edge source and build static binary
COPY edge/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/edge-server ./cmd/edge

FROM alpine:3.20

RUN apk add --no-cache ca-certificates && \
    addgroup -S agendetect && adduser -S agendetect -G agendetect

WORKDIR /app

COPY --from=builder /out/edge-server /app/edge-server
COPY --from=builder /out/shared/agent-keys.public.json /app/shared/agent-keys.public.json
COPY --from=builder /out/sdk/dist /app/sdk/dist

USER agendetect

EXPOSE 8080

ENTRYPOINT ["/app/edge-server"]
