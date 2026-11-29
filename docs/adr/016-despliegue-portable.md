# ADR 016: Portable deployment contract

- **Status:** Proposed
- **Date:** 2026-11-28
- **Deciders:** Project maintainers
- **Related:** [ADR 008](008-resiliencia-escalabilidad.md), [ADR 012](012-auth-tls.md), [deployment guide](../deployment.md)

## Context

Docker Compose is the only supported runtime today. It runs four PostgreSQL instances, Redis, five
Node services, the dashboard, nginx, and an optional observability stack on one host. The Compose
files use fixed container names, publish database ports on loopback, generate a local CA, and
contain demo credentials for PostgreSQL and Redis. That is a workable demo and development
environment, but it is not a production deployment contract.

The services are already close to portable: each one has a Dockerfile, a health endpoint, a
readiness endpoint, environment validation, and no persistent local state. `svc-obs` can use Redis
Pub/Sub for SSE fan-out, so multiple replicas do not need sticky sessions. Migrations run in the
service process at startup, protected by an advisory lock.

The infrastructure workstream merged a production-oriented Compose overlay and a restore drill.
Image publication, a separate migration job, and manifests for an orchestrator are still missing.
This ADR defines the contract those pieces must satisfy. It does not add a Helm chart or a
Kubernetes installation guide that does not exist.

## Decision

1. **Compose covers development, demos, and a single-host production overlay.** The base,
   development, external-secrets, observability, and production files are the supported Compose
   entry points. The production overlay removes the demo certificate generator, stops publishing
   PostgreSQL and Redis on the host, mounts real certificates, and requires external secrets. It is
   still a single-host topology, not a multi-host or managed-database deployment.
2. **External dependencies are explicit.** A production deployment provides PostgreSQL 16 and
   Redis as managed or separately operated services. The application containers keep no database
   or Redis data volume. The four logical databases stay separate: one per data service.
3. **Configuration is environment-first.** Every service reads the variables in
   [configuration](../configuration.md). Secrets may be supplied as values or as files referenced
   by `*_FILE`. Images must not contain secrets. The Compose external-secrets overlay is one
   materialization of this contract; a Kubernetes Secret mounted as a file is another.
4. **TLS terminates at the edge.** nginx or an external load balancer presents the public
   certificate. The application services stay on a private network. Cookies are `Secure`, and the
   edge sets HSTS. Internal PostgreSQL and Redis TLS is not implemented; use a private network or a
   provider that terminates TLS in front of those services.
5. **Health is per service.** Every application service exposes `/health`, `/health/ready`, and
   `/health/live` except `svc-auth`, which exposes `/health`. The aggregate `/health` route is a
   diagnostic fan-out, not a readiness probe for a single pod. Use each pod's own readiness route.
6. **Migrations are a release step.** Running migrations at startup is acceptable for a demo. A
   production rollout should run `migrate` as a separate job before starting new replicas, keep the
   advisory lock as a safety net, and back up before a destructive migration.
7. **No vendor manifests.** This repository does not ship Helm charts, Kubernetes manifests, a
   Terraform module, or a cloud-specific deployment. The contract above is what an operator needs to
   write those manifests. If a chart is added later, it must live in this repository or a clearly
   linked companion repository and be tested in CI.
8. **Releases are immutable.** A release records the source commit and the image digests built from
   it. Rollback uses the previous digest. Configuration changes are deployed separately from image
   changes when possible.

## Implementation status

| Item                                                         | Status                                                         |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| Service Dockerfiles                                          | Implemented                                                    |
| Base, dev, external-secrets, and observability Compose files | Implemented                                                    |
| Production Compose overlay                                   | Implemented; requires Compose 2.24 or newer                    |
| Health, readiness, and liveness endpoints                    | Implemented, except `svc-auth` has only `/health`              |
| `*_FILE` secret support                                      | Implemented                                                    |
| Local TLS with a generated CA                                | Implemented for development                                    |
| External-secrets overlay                                     | Implemented for runtimes that can materialize external secrets |
| Separate migration job                                       | Not implemented; services migrate at startup                   |
| Restore drill                                                | Implemented in `scripts/restore-drill.sh`                      |
| Published container images                                   | Not implemented                                                |
| Kubernetes manifests or Helm chart                           | Not implemented                                                |
| Internal PostgreSQL and Redis TLS                            | Not implemented                                                |
| Point-in-time recovery                                       | Not implemented; use provider snapshots or WAL archiving       |

## Requirements for any orchestrator

- **Images.** Build one image per service from its Dockerfile. Build the dashboard separately. The
  Node images listen on ports 3001 to 3005; the dashboard listens on 3000; nginx listens on 80 and 443.
- **Environment.** Set the service variables per workload. In production, `NODE_ENV=production`,
  `DATABASE_URL`, `JWT_SECRET`, and one of `ADMIN_API_KEY` or `API_KEYS` are mandatory. `AUTH_USERS`
  is required only for dashboard login.
- **Secrets.** Prefer a secret manager that mounts files, then set `DATABASE_URL_FILE`,
  `JWT_SECRET_FILE`, `ADMIN_API_KEY_FILE`, `API_KEYS_FILE`, `AUTH_USERS_FILE`, and
  `REDIS_PASSWORD_FILE`. The alternate is to inject values as environment variables, which exposes
  them in process listings and orchestrator metadata.
- **Probes.** Use `GET /health/ready` on port 3001, 3002, 3003, or 3004 for readiness and
  `GET /health/live` for liveness. `svc-auth` has only `GET /health`. Do not point a single-service
  readiness probe at `/health` or `/health/ready` on nginx: those routes are served by `svc-obs`
  and report its own dependencies, not the target service.
- **Startup order.** PostgreSQL and Redis must be reachable before a service starts, or the service
  retries and exits. Run migrations before the rollout. New replicas can start in parallel because
  of the advisory lock, but a migration that rewrites a large table still needs a maintenance
  window.
- **Service discovery.** `svc-ordenes` needs `PRODUCTOS_SERVICE_URL`. `svc-obs` needs the three
  health URLs. nginx needs upstreams for the five services and the dashboard. The current nginx
  configuration uses the Docker DNS resolver `127.0.0.11`; outside Docker, replace it with the
  orchestrator's DNS or use ingress routes.
- **Scaling.** The application services are stateless. Set `SSE_ADAPTER=redis` when `svc-obs` has
  more than one replica. BullMQ workers scale horizontally, but the queue is shared: keep the
  outbox relay lease and idempotency tables intact.
- **Persistence.** PostgreSQL and Redis are stateful. Back them up and test a restore. The stock
  movement ledger is not disposable; do not add retention that deletes it.
- **Observability.** Scrape `/metrics` from each service over the private network. Set
  `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT` when a collector exists. Ship logs to a
  store that preserves the correlation ID.
- **Shutdown.** Send `SIGTERM` and wait for the configured grace period. The services stop accepting
  new work, drain connections, and close the pool and queue workers. Compose uses 15 seconds for the
  data services and 10 seconds for `svc-auth`.

## Consequences

- Operators get a clear checklist instead of a Helm chart that only works for one cloud. They must
  write the manifests and test them.
- The project stays portable and fork-friendly. It also stays less convenient for a one-command
  production install, which is an explicit tradeoff.
- Migrations at startup remain a risk for large deployments until the separate job exists. The
  deployment guide documents the workaround.
- Internal TLS remains a gap. A private network or a TLS-terminating provider is required.

## Alternatives considered

- **Ship a Helm chart now.** The chart would be untested and would freeze choices about ingress,
  storage classes, and secrets. Rejected for this iteration.
- **Keep Compose as the only supported target and document it as production.** That would be
  dishonest. The demo defaults and the single-host database topology are not production grade.
  Rejected.
- **Move to Kubernetes in this iteration.** It adds manifests, a registry, and CI steps that cannot
  be verified here. The contract is the prerequisite. Deferred.
- **Run one PostgreSQL instance with four schemas.** This reduces operations but breaks the
  database-per-service boundary in [ADR 001](001-db-por-servicio.md). Rejected.
