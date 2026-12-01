FROM node:22-alpine AS base
WORKDIR /app
RUN apk add --no-cache dumb-init curl

FROM base AS deps
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/event-bus/package.json ./packages/event-bus/
COPY packages/outbox-relay/package.json ./packages/outbox-relay/
COPY packages/db/package.json ./packages/db/
COPY packages/env/package.json ./packages/env/
COPY packages/auth/package.json ./packages/auth/
COPY packages/db-migrate/package.json ./packages/db-migrate/
COPY packages/resilience/package.json ./packages/resilience/
COPY packages/logger/package.json ./packages/logger/
COPY packages/metrics/package.json ./packages/metrics/
COPY packages/tracing/package.json ./packages/tracing/
COPY services/svc-productos/package.json ./services/svc-productos/
RUN npm ci --workspaces --include-workspace-root

FROM deps AS build-shared
COPY packages/shared-types ./packages/shared-types
RUN npm run build --workspace=packages/shared-types
COPY packages/logger ./packages/logger
RUN npm run build --workspace=@erp/logger
COPY packages/event-bus ./packages/event-bus
RUN npm run build --workspace=packages/event-bus
COPY packages/outbox-relay ./packages/outbox-relay
RUN npm run build --workspace=@erp/outbox-relay
COPY packages/env ./packages/env
RUN npm run build --workspace=@erp/env
COPY packages/auth ./packages/auth
RUN npm run build --workspace=@erp/auth
COPY packages/db-migrate ./packages/db-migrate
RUN npm run build --workspace=@erp/db-migrate
COPY packages/resilience ./packages/resilience
RUN npm run build --workspace=@erp/resilience
COPY packages/db ./packages/db
RUN npm run build --workspace=@erp/db
COPY packages/metrics ./packages/metrics
RUN npm run build --workspace=@erp/metrics
COPY packages/tracing ./packages/tracing
RUN npm run build --workspace=@erp/tracing

FROM base AS prod-deps
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/event-bus/package.json ./packages/event-bus/
COPY packages/outbox-relay/package.json ./packages/outbox-relay/
COPY packages/db/package.json ./packages/db/
COPY packages/env/package.json ./packages/env/
COPY packages/auth/package.json ./packages/auth/
COPY packages/db-migrate/package.json ./packages/db-migrate/
COPY packages/resilience/package.json ./packages/resilience/
COPY packages/logger/package.json ./packages/logger/
COPY packages/metrics/package.json ./packages/metrics/
COPY packages/tracing/package.json ./packages/tracing/
COPY services/svc-productos/package.json ./services/svc-productos/
RUN npm ci --omit=dev --workspaces --include-workspace-root --ignore-scripts

FROM build-shared AS build-svc
COPY services/svc-productos ./services/svc-productos
RUN npm run build --workspace=services/svc-productos

FROM base AS production
ENV NODE_ENV=production

COPY --from=build-shared /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=build-shared /app/packages/shared-types/package.json ./packages/shared-types/
COPY --from=build-shared /app/packages/event-bus/dist ./packages/event-bus/dist
COPY --from=build-shared /app/packages/event-bus/package.json ./packages/event-bus/
COPY --from=build-shared /app/packages/outbox-relay/dist ./packages/outbox-relay/dist
COPY --from=build-shared /app/packages/outbox-relay/package.json ./packages/outbox-relay/
COPY --from=build-shared /app/packages/env/dist ./packages/env/dist
COPY --from=build-shared /app/packages/env/package.json ./packages/env/
COPY --from=build-shared /app/packages/auth/dist ./packages/auth/dist
COPY --from=build-shared /app/packages/auth/package.json ./packages/auth/
COPY --from=build-shared /app/packages/db-migrate/dist ./packages/db-migrate/dist
COPY --from=build-shared /app/packages/db-migrate/package.json ./packages/db-migrate/
COPY --from=build-shared /app/packages/resilience/dist ./packages/resilience/dist
COPY --from=build-shared /app/packages/resilience/package.json ./packages/resilience/
COPY --from=build-shared /app/packages/db/dist ./packages/db/dist
COPY --from=build-shared /app/packages/db/package.json ./packages/db/
COPY --from=build-shared /app/packages/logger/dist ./packages/logger/dist
COPY --from=build-shared /app/packages/logger/package.json ./packages/logger/
COPY --from=build-shared /app/packages/metrics/dist ./packages/metrics/dist
COPY --from=build-shared /app/packages/metrics/package.json ./packages/metrics/
COPY --from=build-shared /app/packages/tracing/dist ./packages/tracing/dist
COPY --from=build-shared /app/packages/tracing/package.json ./packages/tracing/
COPY --from=build-svc    /app/services/svc-productos/dist ./services/svc-productos/dist
COPY --from=build-svc    /app/services/svc-productos/migrations ./services/svc-productos/migrations
COPY --from=build-svc    /app/services/svc-productos/package.json ./services/svc-productos/
COPY --from=prod-deps    /app /app
COPY package.json ./

WORKDIR /app/services/svc-productos
EXPOSE 3001

# Liveness only: /health/live does not touch Postgres or Redis, so a
# dependency outage cannot make Docker restart an otherwise healthy process.
# Readiness (/health/ready: DB + Redis + draining) stays a Compose/K8s probe.
# Compose overrides this with /health; the image default keeps the container
# useful outside Compose.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD curl -fsS http://127.0.0.1:3001/health/live || exit 1

USER node
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/index.js"]
