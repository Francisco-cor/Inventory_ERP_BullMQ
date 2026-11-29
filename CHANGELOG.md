# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). The public contracts are the HTTP API, the event
payloads, the environment variables, and the Compose entry points. Internal file layout is not a
contract.

## [Unreleased]

This section collects the open-source readiness work and the domain contract changes merged into
`main` for the next release. Items are not in a tagged release yet.

### Added

- English `README.md` with a verified quickstart, architecture, configuration summary, API map,
  testing, limits, and an honest production status.
- Complete Spanish translation in `README.es.md`.
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `SECURITY.md`, and
  `SUPPORT.md`.
- `CHANGELOG.md` and a documented versioning and release practice.
- GitHub issue forms for bugs and feature requests, a pull request template, and a grouped
  Dependabot configuration for the root npm workspace, the dashboard, GitHub Actions, and Docker.
- `docs/configuration.md`, `docs/architecture.md`, `docs/deployment.md`, `docs/development.md`, and
  `docs/README.md`.
- ADRs 013 to 016 for money, inventory lifecycle, open-source governance, and portable deployment.
- `scripts/doctor.sh` and `scripts/demo.sh`; `make doctor`, `make demo`, `make test-all`, and
  `make restore-drill`.
- A production-oriented Compose overlay (`docker-compose.prod.yml`) that removes the demo
  certificate generator, stops publishing PostgreSQL and Redis on the host, requires external
  secrets, and mounts real certificates.
- A non-destructive restore drill (`scripts/restore-drill.sh`) that restores backups into ephemeral
  PostgreSQL containers.
- CI coverage for `svc-auth`, the documented environment contract, and the Grafana dashboards.
- `ERP_CURRENCY` as an ISO 4217 deployment setting, with currency snapshots on products, orders,
  and order lines. `USD` is the default.
- Order lifecycle states `enviada` and `entregada`, with `POST /api/v1/ordenes/:id/enviar` and
  `POST /api/v1/ordenes/:id/entregar`.
- Cancellation audit fields: reason, actor, and timestamp.
- Reservation consumption on shipment, reservation release on cancellation, and one active
  reservation per order and product.
- `stock.consumido` and `stock.alerta.resuelta` events.
- Authentication on the stock movement history.
- Dashboard ES/EN i18n with a persisted locale, currency-aware formatting and
  lifecycle actions (ship, deliver, cancel) gated by role.

### Changed

- Order responses now use one camelCase contract (`creadaEn`, `lineas`, `moneda`, `total`, ISO
  timestamps), including lifecycle transitions. The old database-shaped response is gone.
- `Idempotency-Key` is scoped by `(operation, actor, key)`. Keys from different clients and
  operations no longer collide.
- Cancellation is only allowed before shipping (`pendiente` or `confirmada`).
- Money arithmetic uses integer cents and explicit bounds. A value that would overflow
  `NUMERIC(14,2)` returns 400 with a validation error.
- A product that does not exist returns 409 `CatalogUnknownProduct`, distinct from a catalog
  projection that is not ready (503 with `Retry-After`).
- `README.md` is now English-first and links to the Spanish translation.
- `Makefile` gained `doctor`, `demo`, and `test-all` without changing the existing targets.

### Fixed

- Confirmed orders no longer leave their reservation active forever.
- Repeated shipment or delivery events do not double-consume stock.
- The SLA projection preserves the order creation timestamp when confirmation arrives before
  creation.
- Failed BullMQ jobs have bounded retention, and the DLQ counter includes exhausted retries.
- Low-stock alert closure emits an event instead of staying silent.
- Idempotency advisory locks no longer use NUL separators rejected by PostgreSQL.
- The dev stack uses one `node_modules` volume per service instead of sharing a
  volume between images with different dependency trees.

### Security

- Added a private vulnerability reporting process and a documented security model.
- Documented the development-only defaults and the production hardening checklist.
- The stock movement history requires authentication.
- API keys remain constant-time compared and scoped; read-only keys cannot reach admin routes.

### Not included yet

These are planned or documented gaps. They are not part of this release:

- Locale-aware money formatting in the dashboard.
- Separate migration job, published images, and Kubernetes manifests. The production Compose
  overlay is included above but remains a single-host topology.
- Internal TLS for PostgreSQL and Redis.
- Multi-tenancy, OIDC, multi-currency conversion, warehouses, lots, and partial shipments.
- A tagged release, signed images, and an SBOM.

## [1.0.0] - 2026-11-13

Initial documented baseline of the repository. No git tag was created for it.

### Added

- Event-driven services for products, orders, stock, and observability, with one PostgreSQL
  database per service and BullMQ over Redis.
- Transactional outbox and relay, at-least-once event delivery, consumer idempotency, and DLQ
  retry endpoints.
- Order state machine, HTTP idempotency, stock reservations, low-stock alerts, and an event log.
- Dashboard login with `svc-auth`, scoped API keys, session cookies, CSRF protection, and TLS at
  nginx.
- SSE event stream, Prometheus metrics, optional OpenTelemetry traces, and a local observability
  stack.
- Unit, integration, contract, E2E, load, and chaos tests, plus GitHub Actions CI.

## Release process

1. Update this changelog and move the relevant items from `Unreleased` to a version.
2. Confirm the API, event, and environment contract changes are listed with migration steps.
3. Run the full test suite, the Compose checks, and the E2E suite.
4. Create an annotated tag `vX.Y.Z` from the release commit.
5. Publish release notes with breaking changes, upgrade steps, and known limitations.
6. When container images are published, include their digests in the release.

The project does not publish versioned images or packages yet. Do not claim a release exists
before the tag and its artifacts are public.
