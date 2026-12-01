# Architecture

This document describes the system as it exists in this repository. It covers the service
boundaries, the order flow, the delivery guarantees, and the decisions behind them. For the
deployment contract, see [deployment](deployment.md). For variables and defaults, see
[configuration](configuration.md).

## Context

Inventory ERP is a small, event-driven inventory system. It manages a product catalog, orders,
stock reservations, low-stock alerts, and an append-oriented event log. A React dashboard shows the
event stream, order state, and stock levels.

The system is built for one organization and one currency per deployment. The currency is an ISO
4217 code supplied by `ERP_CURRENCY` and snapshotted on products and orders. There is no tenant
isolation, no accounting ledger, no tax engine, and no currency conversion. Those are deliberately
out of scope. See [ADR 015](adr/015-open-source-gobernanza.md) for the project scope and
[ADR 013](adr/013-dinero-y-moneda.md) for the money model.

The architectural constraints are:

- A service owns its database. There are no cross-database joins and no cross-database foreign
  keys. See [ADR 001](adr/001-db-por-servicio.md).
- Services communicate through events on BullMQ over Redis, not through synchronous calls, except
  for the catalog lookup used to validate order prices. See
  [ADR 003](adr/003-event-bus-vs-http.md).
- An event is written to an outbox in the same transaction as the domain change. A relay publishes
  it afterwards. See [ADR 006](adr/006-outbox-pattern.md).
- Consumers are at-least-once and idempotent. A duplicate event must not duplicate a side effect.
- The public entry point is nginx with TLS. Reads and writes require authentication. See
  [ADR 012](adr/012-auth-tls.md).

## Containers and services

```mermaid
flowchart LR
  Browser["Browser / API client"] -->|"https :443"| Nginx["nginx"]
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

| Service         | Port    | Data store     | Responsibility                                                                                |
| --------------- | ------- | -------------- | --------------------------------------------------------------------------------------------- |
| `svc-productos` | 3001    | `productos_db` | Product catalog, price and unit snapshot at creation, `producto.*` events. It only publishes. |
| `svc-ordenes`   | 3002    | `ordenes_db`   | Orders, lines, state machine, HTTP idempotency, local catalog projection, `orden.*` events.   |
| `svc-stock`     | 3003    | `stock_db`     | Stock, reservations, movements ledger, low-stock alerts, cancellations, `stock.*` events.     |
| `svc-obs`       | 3004    | `obs_db`       | Event log, SLA projection, aggregate health, SSE stream, BullMQ repeatable SLA checker.       |
| `svc-auth`      | 3005    | none           | Dashboard login and session cookies.                                                          |
| `dashboard`     | 3000    | none           | React SPA. Not published on the host in the base Compose file; nginx proxies it.              |
| `nginx`         | 80, 443 | none           | TLS termination, routing, rate limits, correlation headers, dashboard static proxy.           |
| Redis           | 6379    | Redis data     | BullMQ queues, outbox relay coordination, SSE Pub/Sub adapter, SLA lock.                      |

The base Compose stack runs one PostgreSQL container per data service. PostgreSQL host ports
5433 to 5436 are bound to `127.0.0.1` for local tooling. The services connect over the internal
Docker network on port 5432. Redis is published on `127.0.0.1:6379`.

## Order flow

The happy path is a choreographed saga:

```mermaid
sequenceDiagram
  participant Client
  participant Orders as svc-ordenes
  participant Bus as Redis / BullMQ
  participant Stock as svc-stock
  participant Obs as svc-obs

  Client->>Orders: POST /api/v1/ordenes
  Orders->>Orders: insert order + outbox row (one transaction)
  Orders-->>Client: 201 pending
  Orders->>Bus: orden.creada (relay)
  Bus-->>Stock: events-svc-stock
  Bus-->>Obs: events-svc-obs
  alt stock available
    Stock->>Stock: reserve stock and write movement
    Stock->>Bus: stock.reservado
    Bus-->>Orders: events-svc-ordenes
    Orders->>Orders: transition to confirmada
    Orders->>Bus: orden.confirmada
    Bus-->>Obs: events-svc-obs
  else insufficient stock
    Stock->>Bus: stock.insuficiente
    Bus-->>Orders: events-svc-ordenes
    Orders->>Orders: transition to cancelada
    Orders->>Bus: orden.cancelada
    Bus-->>Stock: release if a reservation exists
  end

  Client->>Orders: POST /api/v1/ordenes/:id/enviar
  Orders->>Orders: transition to enviada
  Orders->>Bus: orden.enviada
  Bus-->>Stock: consume active reservations
  Stock->>Bus: stock.consumido
  Bus-->>Obs: events-svc-obs

  Client->>Orders: POST /api/v1/ordenes/:id/entregar
  Orders->>Orders: transition to entregada
  Orders->>Bus: orden.entregada
  Bus-->>Obs: events-svc-obs

  Obs-->>Client: SSE event
```

The order states are defined in
[`orden.statemachine.ts`](../services/svc-ordenes/src/domain/orden.statemachine.ts). The valid
transitions are:

```text
pendiente  -> confirmada | cancelada
confirmada -> enviada | cancelada
enviada    -> entregada
entregada  -> terminal
cancelada  -> terminal
```

Cancellation is a separate POST endpoint, not a PATCH of the order. It accepts an optional reason,
records the actor and timestamp, uses the same HTTP idempotency mechanism, and publishes
`orden.cancelada`. It is only valid before shipping. Stock releases the reservation when it consumes
that event. Shipment publishes `orden.enviada`; stock consumes the reservation and emits
`stock.consumido`. Delivery publishes `orden.entregada` and does not touch stock.

The order response is one camelCase object (`id`, `estado`, `lineas`, `total`, `moneda`,
`creadaEn`, `actualizadaEn`, plus the lifecycle timestamps that apply). The database rows are
mapped through
[`orden.mapper.ts`](../services/svc-ordenes/src/domain/orden.mapper.ts), so list, detail, create,
and lifecycle endpoints share the shape.

Products, stock, movements, and alerts follow the same rule: one mapper per resource
(`producto.mapper.ts`, `stock.mapper.ts`) produces the camelCase shapes declared in
`@erp/shared-types` (`Producto`, `StockItem`, `MovimientoStock`, `StockAlerta`). The dashboard and
any typed client read those shapes; the database column names never reach the wire.

## Money and currency

`ERP_CURRENCY` is an ISO 4217 code, `USD` by default. `svc-productos` writes it on each product
and publishes it in `producto.creado`. `svc-ordenes` copies the currency from its catalog
projection into the order and its lines, so the request body cannot choose a different currency.
The order API returns `moneda` next to a major-unit `total` and line amounts. Internal arithmetic
uses integer cents with `BigInt`, and the order total is rejected with 400 if it does not fit
`NUMERIC(14,2)`. The details and the remaining dashboard work are in
[ADR 013](adr/013-dinero-y-moneda.md).

## Event delivery

Each service has an outbox table. `publishEvent()` writes the event and the outbox row inside the
caller's transaction. A relay job claims rows with a lease, publishes them to the destination
queues, and records delivery attempts. If Redis is unavailable, the domain transaction can still
commit and the relay retries later. This is the reason a service can report a pending outbox count
in `/health`.

Fan-out destinations come from `EVENT_BUS_SERVICES`, with a default of `svc-ordenes,svc-stock,svc-obs`.
Each destination has a queue named `events-<service>`. A service consumes only its own queue.
`svc-productos` publishes but does not consume, so its queue is not created. Adding a destination
without a worker creates backlog, not a subscription.

Consumers insert the event ID into `eventos_recibidos` before applying the effect. A duplicate
delivery is discarded. This, plus the outbox and the queue retries, gives at-least-once delivery
with idempotent effects, not exactly-once delivery.

Events have a schema version and a typed payload. The schemas live in
[`packages/event-bus/src/schemas.ts`](../packages/event-bus/src/schemas.ts) and the TypeScript
types live in [`packages/shared-types/src/index.ts`](../packages/shared-types/src/index.ts). The
publisher validates before writing. Consumers validate again and send malformed payloads to the
DLQ instead of retrying forever. The lifecycle update added `orden.enviada`, `orden.entregada`,
`stock.consumido`, and `stock.alerta.resuelta` to the event set.

## Catalog consistency

Order creation needs a price and SKU snapshot. `svc-ordenes` keeps a local `catalogo_productos`
projection, updated from `producto.creado`, `producto.actualizado`, and `producto.eliminado`. This
avoids a synchronous call on every read and keeps the order service independent from product
availability.

The projection can lag. The order route waits a short, bounded time for the projection and returns
503 with a retryable error when the product is not available yet. A price or SKU mismatch returns
409, because the client sent values that no longer match the catalog. A product that does not exist
returns 409 `CatalogUnknownProduct`; it is not treated as a projection that is not ready. The
current logic lives in
[`catalog-policy.ts`](../services/svc-ordenes/src/catalog/catalog-policy.ts).

Two consistency rules close the gaps around event reordering:

- **Producer timestamps.** `producto.*` payloads carry the producer-side row timestamp
  (`actualizadoEn`). The projection stores it in `source_updated_at` and ignores a delivery older
  than the applied snapshot.
- **Inbox for early events.** An update or delete that arrives before `producto.creado` cannot be
  applied, so it is stored in `catalogo_eventos_pendientes` and replayed in producer order when the
  create finally arrives. This replaces the previous behaviour where the event exhausted its
  retries and ended in the DLQ with the change lost. The retention job clears orphaned inbox rows
  after seven days.

`CATALOG_MAX_STALENESS_MS` is an optional upper bound on `NOW() - synced_at`; `0` (the default)
disables it, because a product without source updates is not stale. Clients can also send an
optional `versionPrecio` per line: if the projection moved to another price version, the request
returns 409 instead of silently using a different price.

## Reliability boundaries

- **Redis down.** The outbox keeps rows. `/health` reports degraded because the Redis ping fails.
  Events are not lost if the domain transaction committed.
- **PostgreSQL down.** The service fails readiness. It does not accept new work.
- **Poison event.** The consumer validates and throws an unrecoverable error. BullMQ moves the job
  to the failed set, and the admin API exposes the failed jobs and outbox DLQ. Operators replay
  only after fixing the cause.
- **Relay crash.** The lease expires and another relay claims the row. Delivery is at-least-once,
  so consumers see duplicates.
- **Duplicate HTTP request.** `Idempotency-Key` stores the response hash under a
  `(scope, actor, key)` tuple. A replay with the same body and key from the same principal returns
  the stored response. A replay with a different body returns 422. The scope is the operation
  (`orden:crear`, `orden:enviar`, `orden:entregar`, `orden:cancelar`, `stock:ajustar`), so two
  clients cannot collide on a key and the same key can be reused for a different operation.
  `ADMIN_API_KEY` uses its `kid` (`legacy-admin`) as the actor; a JWT or session uses the user ID;
  a standalone API key uses its `kid`.
- **SLA checker.** `svc-obs` runs a repeatable BullMQ job that marks pending orders older than
  `SLA_THRESHOLD_SECONDS` as `sla_warning`. A Redis lock prevents two replicas from running the
  same check at once. The checker does not transition orders; it only records risk.

## Security boundaries

nginx is the only public entry point. It redirects HTTP to HTTPS, serves `/health*` on both
listeners, sets HSTS and basic security headers, and applies rate limits. The application services
are on the internal Docker network and do not publish ports in the base stack.

Authentication is enforced per route:

- Dashboard users log in through `svc-auth` and receive an httpOnly session cookie plus a readable
  CSRF cookie. Mutations through the session require `X-CSRF-Token`.
- Machine clients use `X-Api-Key` with a key from `ADMIN_API_KEY` or `API_KEYS`. Scopes and roles
  restrict writes and admin surfaces.
- Reads, SSE, and Swagger require credentials. Swagger and Bull Board require `admin`.
- In production, the environment schema fails closed when no API key and no `JWT_SECRET` are set.

Internal PostgreSQL and Redis traffic is not encrypted in this repository. That is a documented
gap in [ADR 016](adr/016-despliegue-portable.md), not a property to rely on. The detailed threat
model is in [threat-model.md](threat-model.md) (Spanish).

## Observability

Each service exposes Prometheus metrics on `/metrics`. The route is intentionally unauthenticated
inside the Docker network and must not be published. Metrics include HTTP rate, error, and duration,
event publish/consume/failure counters, outbox lag and pending rows, DLQ size, database pool state,
SSE clients, and order confirmation latency.

OpenTelemetry is optional. With `OTEL_ENABLED=true` and an OTLP endpoint, the services export
traces to the collector. The base Compose file defaults `OTEL_ENABLED` to `false`; the observability overlay
adds the collector, Tempo, Loki, Prometheus, Alertmanager, and Grafana. Alloy follows the stdout
of the stack containers and writes it to Loki. The local stack is for
inspection, not for a production SLO. See [SLOs](slo.md) (Spanish) and the
[runbook](runbook.md) (Spanish).

Logs are structured and carry the correlation ID from `X-Correlation-Id` or a generated request
ID. nginx also adds `X-Correlation-Id` and `X-Request-Id` to proxied requests.

## Deployment shape

The supported runtime is Docker Compose. The base stack is a demo and development topology, not a
production deployment. The external-secrets overlay introduces `*_FILE` variables and external
Docker secrets. A production deployment should use managed PostgreSQL and Redis, a real TLS
certificate, a secret manager, a migration job, and per-service readiness probes. The full contract
is in [deployment](deployment.md) and [ADR 016](adr/016-despliegue-portable.md).

## Current limitations

- One organization per deployment, no tenant isolation.
- One currency per deployment, no conversion. The default is `USD`; non-USD deployments set
  `ERP_CURRENCY`, which the Compose files interpolate.
- The dashboard has no locale-aware money formatting yet. It still prints a fixed dollar sign.
- One logical stock row per product, integer quantities, no warehouses or lots. Partial shipments
  and returns are not supported.
- The dashboard UI is in Spanish and has no user management beyond `AUTH_USERS`.
- No internal TLS for PostgreSQL or Redis.
- No Helm chart, Kubernetes manifests, or published images.
- No point-in-time recovery in the repository scripts. Use database snapshots or WAL archiving
  from the provider.

The domain workstream merged the money and inventory lifecycle contracts on 2026-11-28. Their ADRs
([13](adr/013-dinero-y-moneda.md) and [14](adr/014-ciclo-inventario.md)) remain Proposed in this
documentation branch and record the implemented and pending items. [ADR 015](adr/015-open-source-gobernanza.md)
and [ADR 016](adr/016-despliegue-portable.md) cover governance and deployment. An ADR marked
Proposed is not implemented in full; read its status table.

## Decisions

| ADR                                         | Topic                                    | Status                    |
| ------------------------------------------- | ---------------------------------------- | ------------------------- |
| [001](adr/001-db-por-servicio.md)           | Database per service                     | Accepted                  |
| [002](adr/002-state-machine-ordenes.md)     | Explicit order state machine             | Accepted                  |
| [003](adr/003-event-bus-vs-http.md)         | Events instead of synchronous calls      | Accepted                  |
| [004](adr/004-tooling-dx.md)                | Unified tooling and developer experience | Accepted                  |
| [005](adr/005-seguridad-por-capas.md)       | Layered security                         | Accepted, extended by 012 |
| [006](adr/006-outbox-pattern.md)            | Transactional outbox and relay           | Accepted                  |
| [007](adr/007-retencion-datos.md)           | Retention and migrations                 | Accepted                  |
| [008](adr/008-resiliencia-escalabilidad.md) | Resilience and horizontal scaling        | Accepted                  |
| [009](adr/009-observabilidad.md)            | Metrics, traces, logs                    | Accepted                  |
| [010](adr/010-estrategia-testing.md)        | Test pyramid                             | Accepted                  |
| [011](adr/011-dashboard-stack.md)           | Dashboard stack                          | Accepted                  |
| [012](adr/012-auth-tls.md)                  | Authenticated reads, sessions, TLS       | Accepted                  |
| [013](adr/013-dinero-y-moneda.md)           | Money representation and currency        | Proposed                  |
| [014](adr/014-ciclo-inventario.md)          | Inventory lifecycle and reservations     | Proposed                  |
| [015](adr/015-open-source-gobernanza.md)    | Open-source governance and releases      | Proposed                  |
| [016](adr/016-despliegue-portable.md)       | Portable deployment contract             | Proposed                  |
