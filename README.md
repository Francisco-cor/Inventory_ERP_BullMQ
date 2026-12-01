# Stockwright

An event-driven inventory and orders ERP built with Node.js, TypeScript, Fastify, PostgreSQL,
Redis, and BullMQ. It manages a product catalog, orders, stock reservations, an append-oriented
event log, a real-time dashboard, and a working observability stack.

[Leer en español](README.es.md)

![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-339933)
![License MIT](https://img.shields.io/badge/license-MIT-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6)

This is a reference implementation, not a turnkey product. It is useful if you want to study or
extend a small service-oriented system with a transactional outbox, an explicit order state
machine, at-least-once event delivery, and a local stack that actually runs. Read the
[current state](#current-state) and [production status](#production-status) before deploying it.

## Current state

Snapshot of `main` on 2026-12-01. The detailed history is in [CHANGELOG.md](CHANGELOG.md); the
audit and verification notes are in [docs/testing.md](docs/testing.md) and the
[runbook](docs/runbook.md).

| Area               | State                                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime            | Single-host Compose stack (base + development + production-shaped overlays)                                                                                       |
| Application        | 5 services, dashboard, nginx; one PostgreSQL database per data service and Redis/BullMQ                                                                           |
| Verification       | 186 unit + 21 contract, 28 Testcontainers integration, 21 E2E through nginx, dashboard 29/29, chaos tests for stock and Redis                                     |
| Observability      | Prometheus metrics and alerts, Grafana dashboards, logs in Loki through Alloy, optional OTLP traces in Tempo                                                      |
| Delivery           | CI runs lint, type-check, unit, integration, Compose, E2E, Kubernetes, load (nightly), and audit; release workflow publishes GHCR images with SBOM and provenance |
| Release            | **No tagged release yet.** `main` is the supported ref; images are not signed                                                                                     |
| Deployment targets | Compose for demo/dev/single host; Kustomize base and overlays are schema-validated in CI but have not been applied to a live cluster                              |
| Dependencies       | 0 high/critical. 7 moderate in the production tree, 12 in the full tree, 2 in the dashboard (snapshot; see [SECURITY.md](SECURITY.md))                            |
| Known gaps         | Reservation TTL, route-level scope enforcement, multi-warehouse/lots, OIDC, PITR; see [Limits and no-goals](#limits-and-no-goals)                                 |

## What it does

- Product catalog with SKU uniqueness, price, unit, and ISO 4217 currency snapshot.
- Orders with a server-side state machine, price validation against a local catalog projection, and
  server-side totals in integer cents.
- Stock reservations, low-stock alerts, a movement ledger, and idempotent lifecycle events.
- Order lifecycle `pendiente -> confirmada -> enviada -> entregada`, with cancellation before
  shipping and an audit trail for both HTTP and system cancellations.
- Dashboard with order views, real stock levels, low-stock alerts, an SLA view, a live event stream
  over SSE, and ES/EN localization.
- Transactional outbox with per-destination deliveries, leases, retries, and an outbox DLQ.
- Prometheus metrics, Grafana dashboards, Loki logs shipped by Alloy, optional OpenTelemetry traces,
  and a correlation ID on every request.
- Dashboard login with an httpOnly session cookie and CSRF protection; machine clients use API keys
  with scopes.

## What it is not

- Not multi-tenant. One deployment serves one organization.
- Not multi-currency. One ISO 4217 currency per deployment, no conversion, taxes, or price lists.
- Not an accounting system. There is no general ledger, invoicing, or payment processing.
- Not a warehouse management system. One logical stock row per product, integer quantities, no
  lots, serial numbers, or fractional units.
- Not an identity provider. `AUTH_USERS` is a small environment-backed user list; there is no OIDC,
  SSO, self-service signup, or password reset.
- Not a Kubernetes platform. A Kustomize base and overlays for the application live in
  [`deploy/k8s`](deploy/k8s); there is no Helm chart or operator. See the
  [Kubernetes guide](docs/kubernetes.md).
- Not a managed service. The repository does not provision databases, certificates, DNS, or
  backups for you.

See [Limits and no-goals](#limits-and-no-goals) for the full list.

## Quickstart

Requirements: Node.js 22 or newer, npm 10 or newer, Docker with Compose v2, `make`, and `curl`.

```bash
npm ci
cp .env.example .env
make demo
```

That is the whole local setup. The demo builds the base stack, starts it, waits for health, seeds
five products and their stock, creates one order, and waits for it to be confirmed. If `AUTH_USERS`
is empty, it generates a local dashboard user and prints the credentials once. Open
<https://localhost> and accept the local certificate warning.

The values in `.env.example` are development-only and public in this repository. Do not reuse them
in a shared environment. The demo order is safe to rerun because it uses a fixed idempotency key.
If ports 80/443 are taken, set `ERP_HTTP_PORT` and `ERP_HTTPS_PORT` before `make demo`.

Useful commands:

```bash
make doctor    # check tools, .env, certificates, ports, and Compose config
make demo      # build, start, seed, and create one order
make down      # stop the stack, keep volumes
make down-v    # stop the stack and delete PostgreSQL and Redis volumes
```

For the development stack with hot reload, run `make dev`. For a step-by-step explanation of the
stacks, secrets, and TLS, read [docs/deployment.md](docs/deployment.md).

## Architecture

```mermaid
flowchart LR
  Client["Browser / API client"] -->|"https :443"| Nginx["nginx"]
  Nginx --> Dashboard["dashboard :3000"]
  Nginx --> Productos["svc-productos :3001"]
  Nginx --> Ordenes["svc-ordenes :3002"]
  Nginx --> Stock["svc-stock :3003"]
  Nginx --> Obs["svc-obs :3004"]
  Nginx --> Auth["svc-auth :3005"]

  Productos --> PG1[("productos_db")]
  Ordenes --> PG2[("ordenes_db")]
  Stock --> PG3[("stock_db")]
  Obs --> PG4[("obs_db")]

  Productos --> Redis[("Redis / BullMQ")]
  Ordenes --> Redis
  Stock --> Redis
  Obs --> Redis
  Redis -->|"events-svc-ordenes"| Ordenes
  Redis -->|"events-svc-stock"| Stock
  Redis -->|"events-svc-obs"| Obs
```

Each service owns its database. There are no cross-database joins and no distributed transaction.
A domain write and its event are committed in the same PostgreSQL transaction through an outbox.
A relay publishes the outbox rows to BullMQ. Each consumer records the event ID and applies the
effect once, so delivery is at-least-once with idempotent effects.

| Service         | Port    | Data store     | Responsibility                                                                   |
| --------------- | ------- | -------------- | -------------------------------------------------------------------------------- |
| `svc-productos` | 3001    | `productos_db` | Catalog, currency and unit snapshot, `producto.*` events. Publishes only.        |
| `svc-ordenes`   | 3002    | `ordenes_db`   | Orders, lines, state machine, idempotency, catalog projection, `orden.*` events. |
| `svc-stock`     | 3003    | `stock_db`     | Stock, reservations, movements, alerts, `stock.*` events.                        |
| `svc-obs`       | 3004    | `obs_db`       | Event log, SLA projection, aggregate health, SSE stream, SLA checker.            |
| `svc-auth`      | 3005    | none           | Dashboard login and session cookies.                                             |
| `dashboard`     | 3000    | none           | React SPA, served through nginx in the base stack.                               |
| `nginx`         | 80, 443 | none           | TLS, routing, rate limits, correlation headers.                                  |

The full flows, data ownership, failure modes, and decisions are in
[docs/architecture.md](docs/architecture.md).

### Repository layout

| Path             | Contents                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `services/`      | The five Fastify services, their migrations, tests, and Dockerfiles                                                        |
| `packages/`      | Shared TypeScript workspaces: auth, env, event bus, db, outbox relay, metrics, tracing, logger, resilience, migration tool |
| `dashboard/`     | React + Vite SPA with its own lockfile                                                                                     |
| `tests/`         | E2E (Jest), contract (Vitest), load (k6), and chaos scripts                                                                |
| `deploy/k8s/`    | Kustomize base and `local`/`prod` overlays                                                                                 |
| `observability/` | Prometheus rules, Grafana provisioning, Loki, Tempo, OTel collector, Alloy                                                 |
| `docs/`          | Architecture, configuration, deployment, runbook, SLOs, threat model, ADRs                                                 |
| `scripts/`       | Doctor, demo, backup/restore, certificate, migration, and consistency checks                                               |

### Order flow

1. `POST /api/v1/ordenes` validates the body and the local catalog projection. The server computes
   the total in integer cents, snapshots `moneda`, and writes the order, its lines, and
   `orden.creada` to the outbox in one transaction.
2. `svc-stock` consumes `orden.creada` and reserves each line. It publishes `stock.reservado` and,
   if any line has no stock, `stock.insuficiente`.
3. `svc-ordenes` moves the order to `confirmada` or `cancelada` when it consumes the stock result.
   A cancellation caused by the saga stores the same reason, actor, and timestamp as the HTTP
   endpoint.
4. `POST /api/v1/ordenes/:id/enviar` moves a confirmed order to `enviada`. `svc-stock` consumes the
   active reservations, decrements `reservado`, and writes a `consumo` movement.
5. `POST /api/v1/ordenes/:id/entregar` moves a shipped order to `entregada`.
6. Cancellation is allowed while the order is `pendiente` or `confirmada`. After shipping, the
   stock has already been consumed and cancellation is rejected with 409.
7. `svc-obs` records every event, projects SLA state, and pushes events to the dashboard over SSE.
   The SLA checker marks pending orders older than the configured threshold as `sla_warning`.

## Configuration

The complete reference is [docs/configuration.md](docs/configuration.md). The most important
variables are:

| Variable                      | Default                         | Production                                     |
| ----------------------------- | ------------------------------- | ---------------------------------------------- |
| `NODE_ENV`                    | `development`                   | Required: `production`                         |
| `ERP_CURRENCY`                | `USD`                           | Optional; ISO 4217 code for the deployment     |
| `DATABASE_URL`                | none                            | Required per data service                      |
| `REDIS_HOST` / `REDIS_PORT`   | `redis` / `6379`                | Required if not the default                    |
| `REDIS_PASSWORD`              | empty                           | Required by the production overlay             |
| `ADMIN_API_KEY` or `API_KEYS` | empty                           | Required: at least 32 characters per key       |
| `JWT_SECRET`                  | empty                           | Required: at least 32 characters               |
| `AUTH_USERS`                  | empty                           | Required for dashboard login                   |
| `ALLOW_DEV_AUTH`              | `false`                         | Must stay `false`; the dev overlay sets `true` |
| `SESSION_COOKIE_SECURE`       | `true` in production            | Keep `true` behind TLS                         |
| `EVENT_BUS_SERVICES`          | `svc-ordenes,svc-stock,svc-obs` | Change only with a consuming worker            |
| `SSE_ADAPTER`                 | `memory`                        | `redis` for more than one `svc-obs` replica    |
| `STOCK_ALERTA_UMBRAL`         | `10`                            | Low-stock threshold; global, not per SKU       |
| `RETENTION_DAYS`              | `90`                            | Retention window for event and outbox tables   |
| `CATALOG_MAX_STALENESS_MS`    | `0`                             | `0` disables the projection freshness bound    |
| `OTEL_ENABLED`                | empty                           | `true` with an OTLP endpoint to export traces  |

Services accept `DATABASE_URL_FILE`, `ADMIN_API_KEY_FILE`, `API_KEYS_FILE`, `AUTH_USERS_FILE`,
`JWT_SECRET_FILE`, and `REDIS_PASSWORD_FILE` when the plain variable is empty. This is how the
external-secrets overlay avoids putting values in the Compose file.

`ERP_CURRENCY` is a single-currency setting. The Compose files interpolate it as
`${ERP_CURRENCY:-USD}`, so the default is `USD`. A non-USD deployment sets `ERP_CURRENCY` in its
environment or deployment manifest.

Internal service ports are fixed on 3001-3005 because healthchecks and the nginx upstreams use
them. `PORT` only applies when a service runs outside Compose. PostgreSQL and Redis publish on
loopback ports 5433-5436 and 6379 for local tooling.

The Compose project name, the npm workspace, the Kubernetes namespace, and the default
`ERP_SECRET_PREFIX` remain `inventory-erp`. They are deployment identifiers, not the project
brand; renaming them would orphan existing volumes, namespaces, and external secrets.

## API

All routes except login are behind authentication. Use `X-Api-Key` for scripts, or the session
cookie plus `X-CSRF-Token` for the dashboard. Roles are `admin`, `operador`, and `lector`.
Read routes require authentication; writes require `admin` or `operador`; admin surfaces require
`admin`.

| Method   | Path                                    | Purpose                                                    |
| -------- | --------------------------------------- | ---------------------------------------------------------- |
| `POST`   | `/api/v1/auth/login`                    | Validate `AUTH_USERS`, set the session and CSRF cookies.   |
| `POST`   | `/api/v1/auth/logout`                   | Clear the session cookies.                                 |
| `GET`    | `/api/v1/auth/session`                  | Return the current dashboard session.                      |
| `GET`    | `/api/v1/productos`                     | List active products.                                      |
| `GET`    | `/api/v1/productos/:id`                 | Get a product.                                             |
| `POST`   | `/api/v1/productos`                     | Create a product.                                          |
| `PATCH`  | `/api/v1/productos/:id`                 | Update a product.                                          |
| `DELETE` | `/api/v1/productos/:id`                 | Soft-delete a product.                                     |
| `GET`    | `/api/v1/ordenes`                       | List orders with `estado`, `page`, and `pageSize` filters. |
| `GET`    | `/api/v1/ordenes/:id`                   | Get one order in the canonical camelCase shape.            |
| `POST`   | `/api/v1/ordenes`                       | Create an order. Optional `Idempotency-Key`.               |
| `POST`   | `/api/v1/ordenes/:id/enviar`            | Move `confirmada -> enviada`; consumes the reservation.    |
| `POST`   | `/api/v1/ordenes/:id/entregar`          | Move `enviada -> entregada`.                               |
| `POST`   | `/api/v1/ordenes/:id/cancelar`          | Cancel `pendiente` or `confirmada`; optional `motivo`.     |
| `GET`    | `/api/v1/stock`                         | List stock rows.                                           |
| `GET`    | `/api/v1/stock/:productoId`             | Get one stock row.                                         |
| `GET`    | `/api/v1/stock/:productoId/movimientos` | Movement history for a product.                            |
| `POST`   | `/api/v1/stock/:productoId/ajustar`     | Adjust stock with a non-zero `delta` and a `motivo`.       |
| `GET`    | `/api/v1/stock/alertas`                 | List unresolved low-stock alerts.                          |
| `PATCH`  | `/api/v1/stock/alertas/:id/resolver`    | Resolve an alert; 409 while the level is still low.        |
| `GET`    | `/api/v1/obs/events/stream`             | SSE stream of events.                                      |
| `GET`    | `/api/v1/obs/events`                    | Paginated event log with filters.                          |
| `GET`    | `/api/v1/obs/sla/alerts`                | Current SLA alerts.                                        |
| `GET`    | `/api/v1/obs/sla/ordenes`               | SLA rows for orders.                                       |

English aliases exist for products and orders: `/api/v1/products` and `/api/v1/orders` register the
same handlers under the English prefix. The order payload fields are camelCase (`creadaEn`,
`lineas`, `moneda`, `total`); the state values remain the Spanish enum values listed above.

Validation rules worth knowing: prices have at most two decimals and a bounded maximum, currency
codes must be three uppercase ISO 4217 letters, quantities are positive integers, and zero-delta
stock adjustments are rejected. `Idempotency-Key` is scoped by `(operation, actor, key)`: the same
key can be reused for a different operation, two clients cannot collide, a replay with a different
body returns 422, and a replay with the same body returns the stored response.

Admin and operational routes, all proxied by nginx:

| Method | Path                                  | Purpose                          |
| ------ | ------------------------------------- | -------------------------------- |
| `GET`  | `/admin/ordenes/dlq`                  | Failed jobs for `svc-ordenes`.   |
| `GET`  | `/admin/ordenes/dlq/stats`            | Failed job counts by error type. |
| `POST` | `/admin/ordenes/dlq/:jobId/retry`     | Replay one failed job.           |
| `GET`  | `/admin/ordenes/outbox-dlq`           | Failed outbox deliveries.        |
| `POST` | `/admin/ordenes/outbox-dlq/:id/retry` | Replay one outbox delivery.      |

The same `/admin/<service>/dlq` and `/admin/<service>/outbox-dlq` routes exist for `productos`,
`stock`, and `obs`. Bull Board is registered by each service at `/admin/queues`, but the provided
nginx configuration does not route that path. Reach it through a port-forward or add an explicit
nginx location if you need the UI.

Health and documentation:

| Method | Path                                                                   | Purpose                                                       |
| ------ | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| `GET`  | `/health`                                                              | Aggregate health from `svc-obs` (fans out to three services). |
| `GET`  | `/health/productos`, `/health/ordenes`, `/health/stock`, `/health/obs` | Per-service health.                                           |
| `GET`  | `/health/ready`, `/health/live`                                        | `svc-obs` readiness and liveness through nginx.               |
| `GET`  | `/health/nginx`                                                        | nginx health.                                                 |
| `GET`  | `/productos/docs`, `/ordenes/docs`, `/stock/docs`                      | Swagger UI, admin only.                                       |
| `GET`  | `/metrics`                                                             | Prometheus metrics per service, internal network only.        |

Readiness checks are bounded to one second, so a dead database or Redis returns 503 instead of
hanging until the proxy times out.

## Security

- nginx terminates TLS, redirects HTTP to HTTPS, and keeps `/health*` on port 80 for probes.
- Session cookies are httpOnly, `SameSite=Strict`, and `Secure` in production. Writes through the
  session require the `X-CSRF-Token` double-submit value.
- API keys are compared in constant time and carry `read`, `write`, or `admin` scopes. An explicit
  `role` cannot claim more privileges than its scopes; a read-only key cannot reach admin routes or
  Swagger.
- The development authentication bypass requires `NODE_ENV=development` **and**
  `ALLOW_DEV_AUTH=true`; the default is fail-closed.
- Production startup fails closed if no API key and no `JWT_SECRET` are configured. The production
  Compose overlay also requires `REDIS_PASSWORD`.
- PostgreSQL and Redis are bound to loopback in the local stack and are not published by the
  application services.
- Internal PostgreSQL and Redis TLS is not implemented. Use a private network or a provider that
  terminates TLS in front of those services.

See [SECURITY.md](SECURITY.md) for reporting and the hardening checklist, and
[docs/threat-model.md](docs/threat-model.md) for the STRIDE analysis (Spanish).

## Observability

- **Metrics**: every service exposes Prometheus metrics on the internal `/metrics` endpoint. Request
  labels use the registered route, never the raw URL, to avoid cardinality explosions. Outbox
  pending/lag, DLQ totals, bus errors, SSE clients, pool state, and order-confirmation latency are
  exported.
- **Alerts**: `HighDLQGrowth`, `SLABreach`, `OutboxPending`, `OutboxLag`, `HighHttpErrorRate`,
  `HighLatencyP95`, `ServiceDown`, and `ServiceTargetAbsent`, with unit tests for the rules
  (`observability/prometheus/rules.test.yml`).
- **Logs**: Grafana Alloy discovers the Compose stack through the Docker socket and ships stdout to
  Loki with `service`, `container`, and `project` labels. The Grafana log panels and the runbook use
  those labels.
- **Traces**: the OTel collector receives OTLP and writes to Tempo; enable `OTEL_ENABLED` and point
  `OTEL_EXPORTER_OTLP_ENDPOINT` at the collector.
- **UI**: `make obs-up` starts Prometheus, Alertmanager, Grafana, Loki, Alloy, Tempo, and the
  collector. It requires `GRAFANA_ADMIN_PASSWORD` and exposes them on loopback only.

## Testing

```bash
npm ci
npm run build:packages

# Unit and contract, no Docker (186 + 21 checks)
npm run test:unit

# Integration with testcontainers, Docker required (28 checks)
npm run test:integration --workspace=@erp/svc-ordenes
npm run test:integration --workspace=@erp/svc-stock
npm run test:integration --workspace=@erp/svc-productos
npm run test:integration --workspace=@erp/svc-obs

# Dashboard (29 checks)
npm --prefix dashboard ci
npm --prefix dashboard test
npm --prefix dashboard run build

# Everything above that can run on one machine
make test-all
```

E2E tests need a live stack:

```bash
docker compose up -d --build
bash scripts/export-dev-ca.sh
export ERP_BASE_URL=https://localhost
export ERP_API_KEY="$(grep '^ADMIN_API_KEY=' .env | cut -d= -f2-)"
npm run test:e2e
```

Chaos tests require the same stack and verify that a stock outage does not lose the order and that a
Redis outage does not crash the processes:

```bash
bash tests/chaos/kill-stock.sh
bash tests/chaos/kill-redis.sh
```

The CI workflow at [.github/workflows/ci.yml](.github/workflows/ci.yml) runs lint, format,
type-check, unit, contract, integration, Compose and observability validation, E2E, dashboard tests,
Kubernetes manifest validation, a nightly load job, and a dependency audit. The suite and its
current counts are in [docs/testing.md](docs/testing.md) (Spanish).

## Operations

```bash
make up            # base stack, detached
make prod-up       # production overlay, requires REDIS_PASSWORD and real certificates
make logs          # follow logs
make seed          # five deterministic products and stock rows
make migrate       # apply migrations for the four data services
make migrate-validate
make backup        # pg_dump each database and verify the dump
make restore-drill BACKUP_DIR=./backups/<timestamp>
make compose-check # the seven documented Compose combinations
```

The [runbook](docs/runbook.md) covers DLQ replay, outbox DLQ retry, migration rollback, SLA
inspection, retention, backup and restore, scaling, chaos checks, and observability (Spanish). The
[deployment guide](docs/deployment.md) covers secrets, TLS, and orchestrator requirements.

## Limits and no-goals

- Multi-tenancy, row-level tenant isolation, and per-tenant configuration.
- OIDC, SSO, refresh tokens, self-service signup, and password reset.
- Multi-currency conversion, exchange rates, taxes, and price lists per customer.
- Multiple warehouses, lots, serial numbers, and fractional quantities.
- Event sourcing with aggregate reconstruction. The project keeps the outbox and event log, not a
  full event-sourced model.
- Partial shipments, returns, and backorders.
- A TTL for active reservations. An order that is confirmed and never shipped keeps its stock
  reserved; releasing it needs a product decision and a new event.
- Route-level scope enforcement. Roles gate writes today; scopes only derive the role.
- Point-in-time recovery in the repository. Use provider snapshots or WAL archiving.
- Helm, an operator, and a managed Kubernetes platform. The Kustomize base and overlays in
  [`deploy/k8s`](deploy/k8s) are a starting point, not a supported platform; see the
  [Kubernetes guide](docs/kubernetes.md).
- A production-grade dashboard user directory. `AUTH_USERS` is an environment list.
- Image signing and a tagged release. The [release workflow](.github/workflows/release.yml)
  publishes GHCR images with SBOMs and provenance on a tag, but no release has been cut and the
  images are not signed; see [release](docs/release.md).
- A multi-host or managed-database topology in the repository. The production overlay is still a
  single host.

## Production status

The project is not production-ready out of the box. The supported runtime is a single-host Compose
stack. The production overlay removes the development certificate generator, stops publishing
PostgreSQL and Redis on the host, requires external secrets and `REDIS_PASSWORD`, and mounts real
certificates, but the stack still uses local PostgreSQL and Redis containers and runs migrations at
startup. That is useful for a demo, a review, or a small single-host deployment, not for customer
traffic without the checklist below.

Before a production deployment, at minimum:

1. Replace every default credential and set `NODE_ENV=production`; keep `ALLOW_DEV_AUTH=false`.
2. Use managed PostgreSQL 16 and Redis, one database per data service, with backups and a tested
   restore.
3. Use `docker-compose.prod.yml`, mount a real TLS certificate at `${ERP_TLS_CERTS_DIR:-./certs}`,
   set `REDIS_PASSWORD`, and keep `certgen` out of the default profile.
4. Store secrets in a secret manager or a file referenced by `*_FILE`.
5. Set `JWT_SECRET`, one of `ADMIN_API_KEY` or `API_KEYS`, and `AUTH_USERS` with scrypt hashes.
6. Set `ERP_CURRENCY` if it is not USD.
7. Run migrations as a pre-deploy job and use per-service readiness probes. The production overlay
   does not add that job.
8. Configure Prometheus scraping, the Alloy/Loki pipeline, and an OTLP endpoint if you need traces.
9. Run the integration, E2E, chaos, and load tests against a production-like environment.
10. Review [ADR 016](docs/adr/016-despliegue-portable.md) and [SECURITY.md](SECURITY.md).

The Kustomize manifests are rendered and schema-validated in CI, and their image path matches the
release workflow, but they have not been applied to a live cluster. The release workflow has not
run on GitHub Actions yet.

## Documentation

- [Documentation index](docs/README.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Deployment](docs/deployment.md)
- [Kubernetes](docs/kubernetes.md)
- [Release](docs/release.md)
- [Development](docs/development.md)
- [Testing](docs/testing.md)
- [Runbook](docs/runbook.md)
- [SLOs](docs/slo.md)
- [Threat model](docs/threat-model.md)
- [Architecture decision records](docs/adr/)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security
issues go through [SECURITY.md](SECURITY.md), not a public issue. For usage questions and scoped
support, see [SUPPORT.md](SUPPORT.md). Changes are tracked in [CHANGELOG.md](CHANGELOG.md).

The project is MIT licensed. See [LICENSE](LICENSE).
