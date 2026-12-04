FROM node:22-alpine

WORKDIR /app

ENV NPM_CONFIG_LEGACY_PEER_DEPS=true \
    NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_CACHE=/tmp/.npm-cache

COPY package*.json ./
RUN if [ -f package-lock.json ]; then \
      npm ci --include=dev --legacy-peer-deps || npm install --include=dev --legacy-peer-deps; \
    else \
      npm install --include=dev --legacy-peer-deps; \
    fi && npm cache clean --force && rm -rf /tmp/.npm-cache

COPY . .

ARG VITE_FIREBASE_API_KEY=""
ARG VITE_FIREBASE_AUTH_DOMAIN=""
ARG VITE_FIREBASE_PROJECT_ID=""
ARG VITE_FIREBASE_STORAGE_BUCKET=""
ARG VITE_FIREBASE_MESSAGING_SENDER_ID=""
ARG VITE_FIREBASE_APP_ID=""
ARG VITE_FIREBASE_DATABASE_ID=""
ARG VITE_CARTO_API_KEY=""
ARG VITE_MAP_ORTHO_TILE_URL=""
ARG VITE_MAP_VECTOR_TILE_URL=""

RUN mkdir -p /app/.cache /tmp/faixasegura-lidar && \
    npm run build && \
    chown -R node:node /app /tmp/faixasegura-lidar

ENV NODE_ENV=production \
    PORT=3000 \
    LIDAR_TILE_CACHE_DIR=/tmp/faixasegura-lidar

USER node

EXPOSE 3000

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["./node_modules/.bin/tsx", "server.ts"]
