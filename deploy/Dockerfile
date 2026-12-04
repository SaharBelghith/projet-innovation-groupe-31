# Multi-target image for the AI tutor stack.
#   target "node-runtime": API (apps/api) and demo LMS backend (apps/demo-lms/server)
#   target "web": Caddy serving the built tutor + demo LMS frontends and proxying /api and /lms-api
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/tutor/package.json apps/tutor/
COPY apps/demo-lms/package.json apps/demo-lms/
RUN npm ci --no-audit --no-fund
COPY . .

FROM deps AS build-web
RUN npm run build -w @tutor/tutor && npm run build -w @tutor/demo-lms

FROM caddy:2.10-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build-web /app/apps/tutor/dist /srv/tutor
COPY --from=build-web /app/apps/demo-lms/dist /srv/lms

FROM deps AS node-runtime
RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production
USER node
EXPOSE 4000 3000
