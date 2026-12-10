# Lanternfall: the built web app and the relay in one image, on one port.
#   docker build -t lanternfall .
#   docker run -p 8787:8787 -v lanternfall-data:/data lanternfall    -> http://localhost:8787
# ---------------------------------------------------------------- build
# the build output (dist/ and the bundled relay.mjs) is plain JS, so it builds natively for every target platform
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# .git is not in the build context: CI passes the commit (build-arg GIT_COMMIT), and the build bakes it and the
# version into the page and the relay (GET /version, every log line)
ARG GIT_COMMIT=
ENV GIT_COMMIT=$GIT_COMMIT
# generated assets (assets/) are committed; regenerate only if they are missing
RUN [ -f assets/manifest.json ] || npm run assets
RUN npm run build && npm run build:relay

# ---------------------------------------------------------------- runtime: plain Node, no node_modules (the relay is one bundled file)
FROM node:22-slim
LABEL org.opencontainers.image.source="https://github.com/madtsuki/lanternfall" \
      org.opencontainers.image.description="Lanternfall: the built web game and its relay on one port"
ENV NODE_ENV=production PORT=8787 LOG_DIR=/data STATIC_DIR=/app/dist
WORKDIR /app
COPY --from=build /src/build/relay.mjs ./relay.mjs
COPY --from=build /src/dist ./dist
COPY apps/server/docker-entrypoint.sh /usr/local/bin/lanternfall
# starts as root only to give a mounted /data volume to `node` (volumes often mount root-owned), then runs as `node`
RUN chmod 755 /usr/local/bin/lanternfall && mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/lanternfall"]
