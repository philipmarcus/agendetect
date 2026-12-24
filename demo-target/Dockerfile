FROM node:22-alpine

WORKDIR /app

COPY package.json ./
COPY data.mjs server.mjs test.mjs ./

ENV NODE_ENV=production
ENV PORT=8085

USER node

EXPOSE 8085

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8085/health || exit 1

CMD ["node", "server.mjs"]
