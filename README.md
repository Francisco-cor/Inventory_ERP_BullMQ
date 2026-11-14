# Inventory ERP — Event-Driven Microservices

> **Event-driven microservices architecture with Saga orchestration and real-time observability.**

[![Build Status](https://github.com/Francisco-cor/Inventory_ERP_BullMQ/actions/workflows/ci.yml/badge.svg)](https://github.com/Francisco-cor/Inventory_ERP_BullMQ/actions/workflows/ci.yml)
![Node Version](https://img.shields.io/badge/node-%3E%3D22.0.0-green)
![License](https://img.shields.io/badge/license-MIT-blue)
![React](https://img.shields.io/badge/React-18.3.0-61DAFB?style=flat&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat&logo=typescript&logoColor=white)
![Fastify](https://img.shields.io/badge/fastify-%23000000.svg?style=flat&logo=fastify&logoColor=white)
![Redis](https://img.shields.io/badge/redis-%23DD0031.svg?style=flat&logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/docker-%230db7ed.svg?style=flat&logo=docker&logoColor=white)

An inventory ERP built with strict data isolation, a verifiable event bus, and native real-time monitoring.

---

## Architecture

```mermaid
graph TD
    Client["Client / Dashboard"]
    Nginx["nginx :80\n(reverse proxy)"]

    subgraph "Domain Services"
        Products["svc-productos :3001\nPostgres productos_db"]
        Orders["svc-ordenes :3002\nPostgres ordenes_db"]
        Stock["svc-stock :3003\nPostgres stock_db"]
        Obs["svc-obs :3004\nPostgres obs_db\nSSE stream"]
    end

    Redis["Redis :6379\nBullMQ queues"]
    Dashboard["dashboard :3000\nReact + SSE"]

    Client --> Nginx
    Nginx --> Products
    Nginx --> Orders
    Nginx --> Stock
    Nginx --> Obs
    Nginx --> Dashboard

    Products -- "publish → fan-out" --> Redis
    Orders -- "publish → fan-out" --> Redis
    Stock -- "publish → fan-out" --> Redis

    Redis -- "events:svc-ordenes" --> Orders
    Redis -- "events:svc-stock" --> Stock
    Redis -- "events:svc-obs" --> Obs

    Obs -- "SSE /api/v1/obs/events/stream" --> Dashboard
```

> `svc-productos` solo publica (`EVENT_BUS_SERVICES` por defecto:
> `svc-ordenes,svc-stock,svc-obs`). No existe una cola `events:svc-productos`.

### Order Flow

```mermaid
sequenceDiagram
    participant C as Client
    participant O as svc-ordenes
    participant R as Redis (BullMQ)
    participant S as svc-stock
    participant Ob as svc-obs

    C->>O: POST /api/v1/ordenes
    O->>R: publish orden.creada (fan-out)
    R-->>S: events:svc-stock
    R-->>Ob: events:svc-obs

    alt sufficient stock
        S->>R: publish stock.reservado
        R-->>O: events:svc-ordenes
        O->>R: publish orden.confirmada
    else insufficient stock
        S->>R: publish stock.insuficiente
        R-->>O: events:svc-ordenes
        O->>R: publish orden.cancelada
        R-->>S: events:svc-stock (release reservations)
    end

    Ob-->>C: Real-time SSE broadcast
```

### Distributed Transactions (Saga Pattern)

The system implements the **Saga Pattern (Choreography)** to manage distributed transactions. Each service reacts asynchronously to events, ensuring that an order only transitions to `confirmed` if stock was successfully reserved. This approach maintains eventual consistency without the need for a centralized orchestrator, leveraging BullMQ for reliable event delivery.

---

## Tech Stack

Scalable microservices architecture focused on high availability and end-to-end observability.

- **Backend**: Node.js, TypeScript, Fastify (High-performance framework).
- **Messaging / Events**: BullMQ, Redis (Pattern: **Saga Choreography**).
- **Persistence**: PostgreSQL (**Polyglot Persistence** / DB-per-service).
- **Observability**: Prometheus + Grafana + Loki + Tempo + OTEL, SSE, React 18 (Real-time Dashboard).
- **Infrastructure**: Nginx (Reverse Proxy), Docker & Docker Compose.
- **Testing**: Vitest (unit e integration con testcontainers), Jest + Supertest (E2E), k6 (load), contract tests estilo Pact sin broker.

---

## Design Decisions

### 1. Database per Service

Each service has its own Postgres instance. No cross-service JOINs, no cross-database foreign keys. If `svc-ordenes` goes down, `svc-stock` remains functional. Denormalized data in `lineas_orden` (SKU, price) captures the state at the time of the transaction.

### 2. Fan-out via Dedicated Queues

`publish()` writes events to `events:svc-ordenes`, `events:svc-stock`, and `events:svc-obs` (destinos de `EVENT_BUS_SERVICES`; `svc-productos` solo publica). Each service consumes only its own queue. This eliminates "competing consumers" bugs that occur when multiple workers share a single queue for different purposes.

### 3. Explicit Idempotency

Each service maintains a `received_events` table. Before processing any event, it inserts the `event_id`. If it already exists, the event is discarded. This guarantees at-least-once delivery without double-processing effects (BullMQ with retries + exponential backoff).

### 4. Trace Correlation

Every event carries a `correlationId` propagated from the original HTTP request. The `svc-obs` event log allows reconstructing the full request tree: `orden.creada → stock.reservado → orden.confirmada`.

### 5. SLA as a Job, Not Client Polling

A BullMQ repeating job in `svc-obs` checks every 30s for orders in `pending` state older than 60s. These are marked as `sla_warning` and transmitted via SSE. The client does not poll.

---

## Services

| Service       | Port   | Responsibility                              |
| ------------- | ------ | ------------------------------------------- |
| svc-productos | 3001   | Product catalog, emit `producto.*`          |
| svc-ordenes   | 3002   | Order state (state machine), emit `orden.*` |
| svc-stock     | 3003   | Stock, reservations, alerts, emit `stock.*` |
| svc-obs       | 3004   | Event log, SSE stream, SLA monitor          |
| svc-auth      | 3005   | Dashboard login/logout, HTTP-only session   |
| dashboard     | 3000   | Real-time observability UI (internal)       |
| nginx         | 80/443 | Reverse proxy, TLS, header correlation      |

### Key API Endpoints

```text
POST   /api/v1/auth/login                        → session cookie (httpOnly + CSRF)
POST   /api/v1/auth/logout                       → clear session
GET    /api/v1/auth/session                      → current dashboard session

POST   /api/v1/productos                         → create product
GET    /api/v1/productos                         → list products
PATCH  /api/v1/productos/:id                     → update product
DELETE /api/v1/productos/:id                     → soft-delete product
GET    /api/v1/products                          → English alias (same service)

POST   /api/v1/ordenes                           → create order (triggers event flow)
GET    /api/v1/ordenes/:id                       → order status
POST   /api/v1/ordenes/:id/cancelar              → cancel a pending order
GET    /api/v1/orders                            → English alias (same service)

GET    /api/v1/stock/:productoId                 → product stock
POST   /api/v1/stock/:productoId/ajustar         → manual stock adjustment
GET    /api/v1/stock/alertas                     → low stock alerts

GET    /api/v1/obs/events/stream                 → SSE stream of all events (real-time)
GET    /api/v1/obs/events                        → paginated event log
GET    /api/v1/obs/sla/alerts                    → orders with SLA risks

GET    /admin/productos/dlq                      → svc-productos dead-letter queue
GET    /admin/ordenes/dlq                        → svc-ordenes dead-letter queue
GET    /admin/stock/dlq                          → svc-stock dead-letter queue
GET    /admin/obs/dlq                            → svc-obs dead-letter queue
GET    /admin/<servicio>/outbox-dlq              → durable outbox delivery DLQ
POST   /admin/<servicio>/outbox-dlq/:id/retry    → replay one outbox delivery

GET    /productos/docs                           → Swagger UI (session or X-Api-Key admin)
GET    /ordenes/docs                             → Swagger UI (session or X-Api-Key admin)
GET    /stock/docs                               → Swagger UI (session or X-Api-Key admin)

GET    http://svc-productos:3001/metrics          → internal Prometheus metrics (no auth, no host port)
GET    /health                                   → aggregated health (nginx → svc-obs /health/aggregate)
GET    /health/productos|ordenes|stock|obs       → health of one service
GET    /health/ready                             → readiness (K8s)
GET    /health/live                              → liveness (K8s)
GET    /health/nginx                             → nginx own health
```

---

## Authentication & TLS

- **Dashboard**: `POST /api/v1/auth/login` validates `AUTH_USERS` (scrypt) and sets
  `erp_session` (httpOnly, SameSite=Strict, Secure) plus `erp_csrf`. Mutations
  authenticated by cookie must send `X-CSRF-Token` (double submit).
- **Machine-to-machine**: `X-Api-Key` with a registry in `API_KEYS`
  (`kid` + `scopes: read|write|admin`). Two keys can coexist during rotation;
  `ADMIN_API_KEY` remains as a full-scope legacy key. A read-only key can no
  longer reach `/admin/*` — there is no implicit admin.
- **Reads and SSE** require the same credentials as writes (role `lector` is
  enough). Swagger UI and Bull Board require `admin`.
- **TLS**: nginx terminates TLS on 443 with HSTS, redirects 80→443, and keeps
  `/health*` on 80 for probes. Cookies are `Secure` in production.
- Internal Postgres/Redis TLS is **not** part of this increment (see ADR 012).

---

## Observability & System Resilience

The system implements an end-to-end observability stack for real-time tracking and automated fault detection.

### 1. Global Visibility

![Global Visibility](docs/screenshots/dashboard_full.png)
**Technical Context**: Real-time Event Log powered by **Server-Sent Events (SSE)**. It reconstructs the complete execution trace across all services without page reloads.

### 2. Inventory Intelligence

![Inventory Intelligence](docs/screenshots/stock_alert.png)
**Technical Context**: Proactive Alerting system triggers based on configurable thresholds (e.g., 10 units). Internal events drive dynamic dashboard updates via SSE for immediate stock management.

### 3. Distributed Business Logic (Error Handling)

![Distributed Business Logic](docs/screenshots/out_of_stock.png)
**Technical Context**: Distributed logic for event compensation. Failed stock reservations trigger automatic state transitions to `cancelled` in the orders service, ensuring systemic consistency across domain boundaries.

### 4. SLA Monitoring & Recovery Flow

Automated sequence for latency detection and state recovery.

#### Step A: Order Pending

![Order Pending](docs/screenshots/pending_order.png)
Newly created orders enter a **PENDING** state while the event bus handles initial propagation.

#### Step B: Critical SLA Warning

![SLA Warning](docs/screenshots/sla_warning.png)
The **SLA Monitor** (BullMQ repeatable job) detects delays exceeding 60 seconds and flags the record, alerting operators to potential service bottlenecks.

#### Step C: Automated Recovery

![Order Confirmed](docs/screenshots/confirmed_order.png)
Systemic self-healing: Orders transition to **CONFIRMED** automatically as soon as downstream consumers process the accumulated backlog.

---

## Running with Docker

### Development (hot-reload)

```bash
# 1-liner con Makefile o npm
make dev              # hot-reload (tsx watch) via docker-compose.dev.yml
# o
npm run dev
# o
./scripts/dev.sh

# Con file-sync automático (compose v2.22+)
make dev-watch
```

Override `docker-compose.dev.yml` monta `services/*/src` y `packages/*` para HMR. Dashboard en Vite HMR en `http://localhost:3000`. Para entrar al dashboard genere `AUTH_USERS` (ver arriba; en dev `SESSION_COOKIE_SECURE=false` y hay una `ADMIN_API_KEY` de desarrollo). Ver `docs/adr/004-tooling-dx.md` y `docs/runbook.md`.

### Production

```bash
# Producción: JWT_SECRET firma las sesiones y AUTH_USERS habilita el login.
export ADMIN_API_KEY="$(openssl rand -hex 32)"
export JWT_SECRET="$(openssl rand -hex 32)"
export AUTH_USERS='[{"username":"admin","role":"admin","passwordHash":"<hash>"}]'
docker compose up --build -d
# o
make up
```

Genere `passwordHash` sin poner el password en claro en el entorno:

```bash
npm run build:packages
node scripts/hash-password.mjs 'una-password-larga'
```

TLS: el stack local genera una CA y un certificado autofirmado con el servicio
`certgen` (volumen `nginx-certs`). nginx escucha en 443, redirige 80→443 y envía
HSTS; `/health*` sigue disponible en 80 para probes. Para confiar en la CA local:

```bash
bash scripts/export-dev-ca.sh
export NODE_EXTRA_CA_CERTS="$PWD/nginx/certs/ca.crt"   # E2E y curl
# o abra https://localhost y acepte la CA una vez
```

En producción no use `certgen`: monte certificados reales en
`/etc/nginx/certs/server.crt` y `server.key`, o use un terminador TLS externo y
quite el listener 443 del Compose.

Para staging/producción usa el overlay de secretos externos. Debes materializar previamente
los secretos Docker con los nombres indicados en `docker-compose.external-secrets.yml`; las
aplicaciones aceptan `DATABASE_URL_FILE`, `ADMIN_API_KEY_FILE`, `API_KEYS_FILE`,
`JWT_SECRET_FILE`, `AUTH_USERS_FILE` y `REDIS_PASSWORD_FILE` y nunca
necesitan copiar esos valores a la definición de Compose:

```bash
docker compose -f docker-compose.yml -f docker-compose.external-secrets.yml up --build -d
```

Con observabilidad y password externo de Grafana:

```bash
# El overlay external-secrets sustituye la password por __FILE, pero Compose
# interpola igualmente la variable del stack base: exporta un placeholder y,
# como el overlay de observabilidad trae su propio `name`, fija el proyecto.
export GRAFANA_ADMIN_PASSWORD="placeholder-overridden-by-secret"
docker compose -p inventory-erp \
  -f docker-compose.yml \
  -f docker-compose.external-secrets.yml \
  -f docker-compose.observability.yml \
  -f docker-compose.observability.external-secrets.yml up --build -d
```

El stack base conserva credenciales de demostración para Postgres/Redis en desarrollo local;
no es una configuración de producción. Los puertos de Postgres y Redis se publican solo en
`127.0.0.1` para evitar exposición en la red. El overlay externo habilita autenticación de
Redis; TLS de Redis queda a cargo del proveedor de infraestructura. Para Grafana usa además
`docker-compose.observability.external-secrets.yml`, que lee
`GF_SECURITY_ADMIN_PASSWORD__FILE` desde un secreto externo. En el stack base de demo Grafana
**no** arranca sin `GRAFANA_ADMIN_PASSWORD` (no hay `admin/admin` por defecto).

Sin `ADMIN_API_KEY` (o `API_KEYS`) y sin `JWT_SECRET`, los servicios fallan
fast-closed en producción. Las lecturas, SSE y `/admin/*` también requieren
credenciales: sesión de dashboard, Bearer JWT o `X-Api-Key` con el scope/rol
adecuado. `GET /metrics` queda abierto solo en la red interna para el scraper.

This starts: 4 Postgres instances, Redis, 4 Node.js services, nginx, and the React dashboard.

```bash
# Verify health
curl -k https://localhost/health                # agregado (svc-obs fan-out)
curl -k https://localhost/health/productos
curl -k https://localhost/health/ordenes
curl -k https://localhost/health/stock
curl -k https://localhost/health/obs
docker compose exec -T svc-productos wget -qO- http://127.0.0.1:3001/metrics | head -20

# Observabilidad (Fase 6). Grafana exige password: no hay admin/admin por defecto.
export GRAFANA_ADMIN_PASSWORD="$(openssl rand -base64 24)"
docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d
open http://127.0.0.1:9090   # Prometheus
open http://127.0.0.1:3005   # Grafana (usuario admin + GRAFANA_ADMIN_PASSWORD)
open http://127.0.0.1:9093   # Alertmanager
open http://127.0.0.1:3100/ready  # Loki
open http://127.0.0.1:3200/status # Tempo

# View the dashboard (TLS + login)
open https://localhost

# Swagger docs are restricted to admin credentials
curl -k -H "X-Api-Key: $ADMIN_API_KEY" https://localhost/productos/docs/json
curl -k -H "X-Api-Key: $ADMIN_API_KEY" https://localhost/ordenes/docs/json
curl -k -H "X-Api-Key: $ADMIN_API_KEY" https://localhost/stock/docs/json

# Seeds determinísticos (Fase 1)
make seed
./scripts/seed.sh
```

### Tooling

```bash
make type-check   # tsc en todos los workspaces
make lint         # eslint flat config
make lint-fix
make format       # prettier --write
make format-check # prettier --check (CI)
make test         # unit + contract (build de paquetes incluido)
make migrate      # migraciones en los 4 servicios (DATABASE_URL por servicio)
make migrate-validate # valida checksums
make compose-check    # config de base, dev, obs y secrets
make backup / make restore BACKUP_DIR=...
```

La CLI de migraciones (`services/*/src/db/migrate-cli.ts`) soporta `up` (default) y
`validate`, aplica SQL + registro en una transacción y usa advisory lock con timeout de 15s.
Ver `docs/runbook.md#4-rollback-de-migración-de-base-de-datos`.

---

## E2E Testing

Tests run against real services in Docker to verify the complete flow:

```bash
# Ensure services are running
docker compose up -d

# Run tests
cd tests/e2e && npm install && npm run test:e2e
```

Verifications include:

1. Create product → stock automatically initialized via event.
2. Adjust stock.
3. Create order → initial state `pending`.
4. Order transitions to `confirmed` (via BullMQ events).
5. Stock decremented by the correct amount.
6. `svc-obs` recorded the complete event chain.

It also verifies failure flows: when stock is insufficient, the order transitions to `cancelled` and `svc-obs` logs `stock.insuficiente`.

---

## CI/CD

GitHub Actions (Node 22, acciones fijadas por SHA) ejecuta:

- `lint`: ESLint + Prettier.
- `type-check`: `tsc -b` en paquetes, servicios y dashboard.
- `dashboard`: tests y build de Vite.
- `unit`: compila todos los paquetes compartidos, corre los unit tests con coverage de
  los 4 servicios y los contract tests.
- `integration`: testcontainers para svc-ordenes, svc-stock y svc-productos.
- `compose`: valida `docker compose config` (base, dev, obs, secrets), nginx,
  Prometheus/Alertmanager y hace un smoke de Prometheus + Alertmanager.
- `e2e`: levanta el stack, espera `/health/*` y ejecuta Supertest.
- `load`: nightly o `workflow_dispatch`, siembra datos y corre k6.
- `audit`: `npm audit --omit=dev --audit-level=critical`.

Ver `.github/workflows/ci.yml`.

---

## Additional Documentation

- [ADR #001](docs/adr/001-db-por-servicio.md) — Database per service
- [ADR #002](docs/adr/002-state-machine-ordenes.md) — Explicit state machine for orders
- [ADR #003](docs/adr/003-event-bus-vs-http.md) — Event bus vs synchronous HTTP
- [ADR #004](docs/adr/004-tooling-dx.md) — Tooling y DX unificados (Fase 1)
- [ADR #005](docs/adr/005-seguridad-por-capas.md) — Seguridad por capas (Fase 2)
- [ADR #006](docs/adr/006-outbox-pattern.md) — Outbox transaccional y relay (Fase 3)
- [ADR #007](docs/adr/007-retencion-datos.md) — Retención y migraciones (Fase 4)
- [ADR #008](docs/adr/008-resiliencia-escalabilidad.md) — Resiliencia y escalabilidad (Fase 5)
- [ADR #009](docs/adr/009-observabilidad.md) — Observabilidad (Fase 6)
- [ADR #010](docs/adr/010-estrategia-testing.md) — Estrategia de testing (Fase 7)
- [ADR #011](docs/adr/011-dashboard-stack.md) — Dashboard stack
- [Runbook](docs/runbook.md) — Operación, DLQ, backup/restore
- [Testing](docs/testing.md) — Pirámide de tests y CI
- [SLOs](docs/slo.md) — SLOs y dashboards
- [Threat Model](docs/threat-model.md) — STRIDE y flujos críticos
