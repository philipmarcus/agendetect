# syntax=docker/dockerfile:1
FROM node:22-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app/dashboard

COPY dashboard/package.json dashboard/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

FROM node:22-alpine AS builder
WORKDIR /app/dashboard

ARG NEXT_PUBLIC_SITE_URL=https://agendetect.com
ARG NEXT_PUBLIC_EDGE_URL=https://edge.agendetect.com
ARG NEXT_PUBLIC_DEMO_URL=https://demo.agendetect.com

ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}
ENV NEXT_PUBLIC_EDGE_URL=${NEXT_PUBLIC_EDGE_URL}
ENV NEXT_PUBLIC_DEMO_URL=${NEXT_PUBLIC_DEMO_URL}
ENV NEXT_TELEMETRY_DISABLED=1

COPY shared /app/shared
COPY dashboard/package.json dashboard/package-lock.json* ./
COPY dashboard/tsconfig.json dashboard/next.config.mjs dashboard/tailwind.config.ts dashboard/postcss.config.mjs ./
COPY dashboard/public ./public
COPY dashboard/src ./src
COPY --from=deps /app/dashboard/node_modules ./node_modules

RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app/dashboard

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3100
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/shared /app/shared
COPY --from=builder --chown=nextjs:nodejs /app/dashboard/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/dashboard/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/dashboard/.next/static ./.next/static

USER nextjs
EXPOSE 3100

CMD ["node", "server.js"]
