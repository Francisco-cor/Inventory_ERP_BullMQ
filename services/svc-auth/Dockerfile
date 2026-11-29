FROM node:26-alpine AS base
WORKDIR /app
RUN apk add --no-cache dumb-init wget

FROM base AS deps
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/env/package.json ./packages/env/
COPY packages/auth/package.json ./packages/auth/
COPY packages/logger/package.json ./packages/logger/
COPY services/svc-auth/package.json ./services/svc-auth/
RUN npm ci --workspaces --include-workspace-root

FROM deps AS build-shared
COPY packages/logger ./packages/logger
RUN npm run build --workspace=@erp/logger
COPY packages/env ./packages/env
RUN npm run build --workspace=@erp/env
COPY packages/auth ./packages/auth
RUN npm run build --workspace=@erp/auth

FROM build-shared AS build-svc
COPY services/svc-auth ./services/svc-auth
RUN npm run build --workspace=services/svc-auth

FROM base AS prod-deps
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/env/package.json ./packages/env/
COPY packages/auth/package.json ./packages/auth/
COPY packages/logger/package.json ./packages/logger/
COPY services/svc-auth/package.json ./services/svc-auth/
RUN npm ci --omit=dev --workspaces --include-workspace-root --ignore-scripts

FROM base AS production
ENV NODE_ENV=production

COPY --from=build-shared /app/packages/logger/dist ./packages/logger/dist
COPY --from=build-shared /app/packages/logger/package.json ./packages/logger/
COPY --from=build-shared /app/packages/env/dist ./packages/env/dist
COPY --from=build-shared /app/packages/env/package.json ./packages/env/
COPY --from=build-shared /app/packages/auth/dist ./packages/auth/dist
COPY --from=build-shared /app/packages/auth/package.json ./packages/auth/
COPY --from=build-svc /app/services/svc-auth/dist ./services/svc-auth/dist
COPY --from=build-svc /app/services/svc-auth/package.json ./services/svc-auth/
COPY --from=prod-deps /app /app
COPY package.json ./

WORKDIR /app/services/svc-auth
EXPOSE 3005

# svc-auth only exposes /health (no DB/Redis); use it as liveness.
# Readiness for auth is the cookie/CSRF flow, covered by its unit tests.
# Compose overrides this check; the image default keeps the container useful
# outside Compose.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:3005/health || exit 1

USER node
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/index.js"]
