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

### Second iteration (2026-11-29)

**Added**

- Catalog event inbox: `catalogo_eventos_pendientes` buffers `producto.actualizado` and
  `producto.eliminado` that arrive before `producto.creado`, then replays them in producer order
  instead of losing them in the DLQ. The retention job clears orphaned entries after seven days.
- Producer-side `actualizadoEn` on `producto.*` events; the projection stores it as
  `source_updated_at` and rejects older deliveries.
- `CATALOG_MAX_STALENESS_MS` (default `0`, disabled) and an optional `versionPrecio` per order line
  (409 when the client priced against a different price version).
- Kustomize base and `local`/`prod` overlays under `deploy/k8s/`, with probes, network policies,
  disruption budgets, an Ingress, and [docs/kubernetes.md](docs/kubernetes.md).
- Release workflow that publishes six multi-arch images to GHCR with BuildKit provenance and SBOM
  attestations, uploads SPDX SBOMs, and creates the GitHub Release. CodeQL runs on push, PR, and a
  weekly schedule. See [docs/release.md](docs/release.md).
- `ERP_HTTP_PORT` and `ERP_HTTPS_PORT` make the published nginx ports configurable (defaults 80 and
  443), which allows `make demo` on hosts where those ports are taken.
- ADR 017 for the canonical resource contracts and the catalog inbox.

**Changed**

- Products, stock, movements, and alerts now use canonical camelCase responses from
  `@erp/shared-types`. The dashboard reads `creadoEn`/`actualizadoEn`/`nivelActual`; the old
  database-shaped responses are gone.
- Reviewed major upgrades: Zod 4, OpenTelemetry SDK 0.301 with resources 3.x, Bull Board 9,
  `@fastify/swagger-ui` 6, Vitest 4, and Testcontainers 12. The unused `@pact-foundation/pact`
  dependency was removed and npm overrides pin patched versions of transitive dev tooling.

**Fixed**

- The catalog price version is compared numerically; node-postgres returns `BIGINT` as a string, so
  a correct client `versionPrecio` used to receive a spurious 409.
- `scripts/restore-drill.sh` resolves the backup directory to an absolute path, because Docker bind
  mounts reject the relative path used in the documented invocation.
- The nginx admin locations rewrite the service prefix before proxying, so
  `/admin/ordenes/outbox-dlq` reaches `/admin/outbox-dlq` instead of a 404. Bull Board is reachable
  again at `/admin/ordenes/queues` behind the admin key.
- A real end-to-end demo and a restore drill from live 4-database dumps were executed and recorded
  (18/18 E2E tests, four dumps restored with matching row counts).

**Security**

- `npm audit --omit=dev` (root workspace) reports no high or critical findings; five moderate
  findings remain in the OpenTelemetry GCP detector and Bull Board's static-file plugin. The full
  tree (including dev dependencies) also has no high or critical findings; ten moderate findings
  remain, mostly in Testcontainers' archiver chain and the same glob/minimatch pair. The dashboard
  has a separate lockfile: `npm --prefix dashboard audit --omit=dev` reports two moderate findings
  (`react-router`, `react-router-dom`) and no high or critical. Counts measured on 2026-12-01. CI
  now audits both trees and fails only on high or critical findings.

**Documented gaps after this iteration**

- `make demo` was executed with alternate ports, not on ports 80/443.
- The Kubernetes manifests are schema-validated and rendered, but not applied to a live cluster.
- The release workflow has not run on GitHub Actions; actions are pinned to commit SHAs.
- No tagged release, image signing, or in-cluster database has been produced yet.

### Not included yet

These are planned or documented gaps. They are not part of this release:

- A tagged release, image signing (cosign), and a published SBOM artifact. The workflows exist but
  have not run on GitHub Actions.
- Internal TLS for PostgreSQL and Redis.
- Multi-tenancy, OIDC, multi-currency conversion, warehouses, lots, and partial shipments.
- An in-cluster PostgreSQL/Redis topology, PITR, and backup CronJobs.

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
