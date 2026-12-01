# syntax=docker/dockerfile:1
#
# @cafe/web — the SPA, built and served by nginx.
#
# The SPA is built with its defaults (register X5): served at `/`, reaching the
# API at `/api` on the same origin — which is what `ops/nginx/default.conf`
# serves. Nothing secret is baked in; there is nothing secret to bake.
#
# The `web` Compose service still sits behind a profile until UI-8 closes the
# gates; the image itself builds (UI-2) and is what the e2e suite drives (UI-6).

# --- build ------------------------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/

# The SPA's devDependencies include `puppeteer`, which downloads a browser on
# install for the e2e suite. Nothing in an image build runs it.
ENV PUPPETEER_SKIP_DOWNLOAD=1
RUN npm ci --include-workspace-root --workspace @cafe/shared --workspace @cafe/web

COPY packages/shared packages/shared
COPY packages/web packages/web

RUN npm run build --workspace @cafe/web

# --- runtime ----------------------------------------------------------------
#
# `nginx-unprivileged` runs as uid 101 and listens on 8080. The stock `nginx`
# image starts as root to bind port 80 and then drops privileges for its workers,
# which is one more root process than this needs.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime

COPY --chown=nginx:nginx ops/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build --chown=nginx:nginx /app/packages/web/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/bin/sh", "-c", "wget -q -O /dev/null http://127.0.0.1:8080/index.html || exit 1"]
