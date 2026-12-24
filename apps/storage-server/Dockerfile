FROM node:22-alpine AS builder
WORKDIR /app
# Toolchain for better-sqlite3, used only if no prebuilt binary matches.
# It stays in this stage; the runtime image gets the finished node_modules.
RUN apk add --no-cache python3 make g++
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
# ffmpeg/ffprobe for "Merge into one file" (WP15f): joins an audiobook's files into one m4b.
# chromaprint (fpcalc) and faad2 (faad) for the audiobook cleanup's stage 3 (WP21b): audio
# fingerprints of a few windows, and a second AAC decoder to confirm what ffmpeg calls damage.
RUN apk add --no-cache ffmpeg chromaprint faad2
COPY package*.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
# Character counter (WP3b): generated from the web app's import code, see apps/web/scripts/build-server-counter.ts.
COPY vendor/ ./vendor/
EXPOSE 3001
# File lookups on the NAS's share layer wait ~0.3 s each; stage 2 checks 16 books' files at once
# (cleanup pacing checkFilesAtOnce), more than Node's default 4 threads would let through.
ENV UV_THREADPOOL_SIZE=24
# The health check asks the server's health answerer (src/health/answerer.ts), a thread of its own
# on this port, reachable only inside the container. Unhealthy when the database is unavailable
# (the legacy endpoints still work then) or the main thread has not moved for
# HEALTH_STALL_SECONDS (600). A server that is slow to start or too busy to answer within 5 s is
# healthy: restarting it only starts the slow part again (autoheal did, 46 times in five days).
ENV HEALTH_PORT=3002
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${HEALTH_PORT}/health" || exit 1
CMD ["node", "dist/index.js"]
