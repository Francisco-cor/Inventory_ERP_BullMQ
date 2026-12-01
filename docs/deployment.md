# Deployment

Docker Compose is the supported runtime in this repository. It covers a local demo, a development
environment with hot reload, a production-oriented single-host overlay, and an optional
observability stack. The overlay still leaves secrets, certificates, backups, and the database
provider to the operator. This page explains what the Compose files do, how to replace the
development defaults, and what a production orchestrator must provide.

For the architectural decisions behind this page, see
[ADR 016](adr/016-despliegue-portable.md). For every variable and default, see
[configuration](configuration.md).

## What the stack contains

The base file [`docker-compose.yml`](../docker-compose.yml) starts:

- four PostgreSQL 16 containers, one per data service;
- one Redis 7 container with AOF and `noeviction`;
- `svc-productos`, `svc-ordenes`, `svc-stock`, `svc-obs`, and `svc-auth`;
- the React dashboard, served by its own nginx image;
- the edge nginx with TLS;
- `certgen`, a one-shot job that writes a local CA and a self-signed certificate into the
  `nginx-certs` volume.

The development file [`docker-compose.dev.yml`](../docker-compose.dev.yml) mounts the source and
runs the services with `tsx watch`. It publishes the service ports on the host and the dashboard on
3000 and 5173. The observability file
[`docker-compose.observability.yml`](../docker-compose.observability.yml) adds Prometheus,
Alertmanager, Grafana, Loki, Tempo, the OpenTelemetry collector, and Grafana Alloy (the Docker log
collector that feeds Loki). The external-secrets overlays
replace plain secret values with `*_FILE` variables. The production overlay
[`docker-compose.prod.yml`](../docker-compose.prod.yml) removes the demo certificate generator,
stops publishing PostgreSQL and Redis on the host, requires external secrets, and mounts real
certificates from `${ERP_TLS_CERTS_DIR:-./certs}`.

Host port map:

| Host port              | Service       | Notes                                                                                                                          |
| ---------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 80, 443                | nginx         | Public entry point in the base and dev stacks. Configurable with `ERP_HTTP_PORT`/`ERP_HTTPS_PORT`.                             |
| 3000                   | dashboard     | Dev stack only. The base stack reaches it through nginx.                                                                       |
| 3001 to 3005           | services      | Dev stack only. The base stack keeps them internal.                                                                            |
| 5173                   | Vite          | Dev stack only.                                                                                                                |
| 5433 to 5436           | PostgreSQL    | Bound to `127.0.0.1`, one port per data service.                                                                               |
| 6379                   | Redis         | Bound to `127.0.0.1`.                                                                                                          |
| 9090, 9093, 3100, 3200 | observability | Prometheus, Alertmanager, Loki, Tempo. Bound to `127.0.0.1`.                                                                   |
| 12345                  | Alloy         | Log collector UI. Bound to `127.0.0.1`.                                                                                        |
| 3005                   | Grafana       | Observability overlay. This collides with the dev `svc-auth` host port; do not run both stacks at once, or change one mapping. |
| 4317, 4318             | OTLP          | Collector gRPC and HTTP.                                                                                                       |
| 8888, 8889             | collector     | pprof and collector metrics.                                                                                                   |

## Prerequisites

- Node.js 22 or newer and npm 10 or newer. `.nvmrc` contains `22`.
- Docker Engine with Compose v2 (or a newer Compose release). The production overlay needs Compose
  2.24 or newer for `!override`.
- `make`, `curl`, and `openssl` for the helper targets and scripts.
- Enough memory for the containers you start. The base stack and the observability stack are
  separate; start only what you need.

Run `make doctor` before the first start. It reports missing tools, weak or absent secrets, expired
certificates, invalid Compose configuration, and occupied ports.

## Local demo

```bash
npm ci
cp .env.example .env
make demo
```

`make demo` builds and starts the base stack, waits for the aggregate health endpoint, seeds five
products and their stock, creates one order with a fixed `Idempotency-Key`, and waits for
confirmation. If `AUTH_USERS` is empty, it generates a local dashboard user and prints the
credentials once. It writes them into the `svc-auth` container environment for this run only. It
does not modify `.env`.

Open <https://localhost>. The certificate is self-signed, so the browser warns until you trust the
local CA. The API is at <https://localhost/api/v1>. Stop the stack with `make down`, or destroy the
volumes with `make down-v`.

If host ports 80/443 are already taken, remap them. The script builds every URL from these values:

```bash
ERP_HTTP_PORT=8880 ERP_HTTPS_PORT=8443 make demo
# Dashboard: https://localhost:8443
# API: https://localhost:8443/api/v1
# HTTP health: http://localhost:8880/health
```

`make doctor` and the curl examples below honor the same variables (set them in the environment or
in `.env`). Only the host side changes: nginx keeps listening on 80/443 inside the container.

The demo is safe to rerun. The seed uses fixed primary keys and upserts, and the demo order reuses
the same idempotency key. A rerun does not create a second order. It does reset the seeded stock
values, which is intentional for a demo.

## Development with hot reload

```bash
make dev
```

or, with file sync on Compose v2.22 or newer:

```bash
make dev-watch
```

The development stack publishes the dashboard directly at <http://localhost:3000> and also through
nginx at <https://localhost>. The Vite dev server proxies `/api` to `https://nginx`.

The dev overlay sets `NODE_ENV=development` and `SESSION_COOKIE_SECURE=false`. Dashboard login is
disabled unless `AUTH_USERS` is set. To create a local user:

```bash
npm run build:packages
node scripts/hash-password.mjs 'a-long-password'
export AUTH_USERS='[{"username":"admin","role":"admin","passwordHash":"scrypt$..."}]'
make dev
```

The export must be present when Compose creates `svc-auth`. If the container already exists, run
`docker compose up -d --force-recreate svc-auth` after exporting the value.

## Base stack without the demo script

```bash
cp .env.example .env
# Edit .env: replace the development keys and set AUTH_USERS if you need dashboard login.
docker compose up --build -d
make seed
```

The base stack sets `NODE_ENV=production` inside the data services. That is why it refuses to start
without `ADMIN_API_KEY` or `API_KEYS`, and without `JWT_SECRET`. The database passwords in the base
file are development values. Replacing them requires matching changes in the Compose
`DATABASE_URL` values or the external-secrets overlay.

## Production overlay (single host)

The production overlay is an override, not a standalone stack. It requires Compose 2.24 or newer
because it uses the `!override` merge tag. Apply it on top of the base file and the external-secrets
overlay, in this order:

```bash
export ERP_TLS_CERTS_DIR="$PWD/certs"   # contains server.crt and server.key
export REDIS_PASSWORD="$(openssl rand -hex 32)"
docker compose \
  -f docker-compose.yml \
  -f docker-compose.prod.yml \
  -f docker-compose.external-secrets.yml \
  up -d
```

`REDIS_PASSWORD` is mandatory with the production overlay: Compose interpolates it with
`${REDIS_PASSWORD:?}`, so `docker compose config` (and therefore `up`) fails before starting any
container when it is unset. The overlay configures Redis with `--requirepass`, passes the same
variable to the four Redis consumers, and makes the Redis healthcheck authenticate. If you also
apply `docker-compose.external-secrets.yml`, keep the `redis_password` Docker secret and the
`REDIS_PASSWORD` environment variable in sync: the services prefer the plain variable, while the
external-secrets Redis container reads the secret file.

What the overlay changes:

- It moves `certgen` to the `dev` profile, so a normal production start does not overwrite the
  certificate volume with a development CA.
- nginx mounts `${ERP_TLS_CERTS_DIR:-./certs}` instead of the `nginx-certs` volume.
- PostgreSQL and Redis no longer publish ports on the host. Only nginx keeps the public HTTP/HTTPS
  ports (80/443 by default, configurable with `ERP_HTTP_PORT`/`ERP_HTTPS_PORT`).
- The literal database passwords and `DATABASE_URL` values are unset. The external-secrets overlay
  supplies `POSTGRES_PASSWORD_FILE` and `DATABASE_URL_FILE`; without it the services fail at
  startup instead of silently using the demo passwords.
- Redis requires authentication. `REDIS_PASSWORD` is interpolated with `:?`, so a missing value
  aborts Compose instead of leaving Redis open on the internal network.
- nginx depends only on the five services, not on `certgen`.
- `ERP_CURRENCY` is interpolated for the four data services, defaulting to `USD`.

Prepare the external secret names listed in [Secrets](#secrets) before starting. The overlay is
still a single-host topology: PostgreSQL and Redis are containers on the same host, and there is no
separate migration job. For a multi-host or managed-database deployment, use the
[orchestrator requirements](#orchestrator-requirements).

## Security headers and connection limits

One component owns each policy, so a proxied response never carries contradictory duplicates:

- The edge nginx sends the framing policy for the whole origin: a single `X-Frame-Options: DENY`
  and a single `Content-Security-Policy` with `frame-ancestors 'none'`. The dashboard container no
  longer emits either header; if you point `VITE_API_BASE` at another origin, add it to the edge
  CSP `connect-src`.
- The dashboard origin sets `Cache-Control: public, max-age=31536000, immutable` for the hashed
  `/assets/` files, `no-cache` for `index.html` and the SPA fallback, and 404 (not the SPA shell)
  for a missing asset. The edge passes these headers through.
- `/api/v1/obs/events/stream` allows at most 5 concurrent SSE connections per IP
  (`limit_conn sse 5`) plus the API rate limit with a short burst for reconnects. Excess
  connections receive 429 instead of exhausting the nginx worker.

## Observability stack

```bash
export GRAFANA_ADMIN_PASSWORD="$(openssl rand -base64 24)"
make obs-up
```

URLs:

- Prometheus: <http://127.0.0.1:9090>
- Grafana: <http://127.0.0.1:3005> (user `admin`, password from `GRAFANA_ADMIN_PASSWORD`)
- Alertmanager: <http://127.0.0.1:9093>
- Loki: <http://127.0.0.1:3100/ready>
- Alloy: <http://127.0.0.1:12345> (log collection pipeline; see [runbook](runbook.md#logs-json-estructurados))
- Tempo: <http://127.0.0.1:3200/status>

There is no `admin/admin` default. Compose fails to start Grafana if `GRAFANA_ADMIN_PASSWORD` is
unset. The observability ports are bound to loopback. For the queries and alert rules, see
[SLOs](slo.md) and the [runbook](runbook.md).

## TLS

### Local development

`certgen` creates a CA and a server certificate for `localhost`, `nginx`, `127.0.0.1`, and `::1`.
The certificate is stored in the `nginx-certs` volume and mounted read-only into nginx at
`/etc/nginx/certs`. nginx serves HTTPS on 443 and redirects HTTP to HTTPS, except for `/health*`,
which stays available on port 80 for probes. These are the container ports; on the host, publish
them elsewhere with `ERP_HTTP_PORT`/`ERP_HTTPS_PORT` when 80/443 are taken.

To make local Node clients trust the CA:

```bash
bash scripts/export-dev-ca.sh
export NODE_EXTRA_CA_CERTS="$PWD/nginx/certs/ca.crt"
```

The E2E suite uses the same file through `ERP_CA_CERT`. In a browser, import `nginx/certs/ca.crt`
into the trust store or accept the warning once. Do not distribute this CA.

### Production certificates

The production overlay mounts `${ERP_TLS_CERTS_DIR:-./certs}` at `/etc/nginx/certs` and excludes
`certgen` from the default profile. Put `server.crt` and `server.key` in that directory. The
certificate file should contain the full chain. Keep the key readable only by the nginx process.

To use the base stack without the overlay, mount a real certificate and key at
`/etc/nginx/certs/server.crt` and `/etc/nginx/certs/server.key` yourself, and do not run `certgen`.
To terminate TLS in a load balancer instead, edit the port 80 server block so it does not redirect
`/` to HTTPS, and set `X-Forwarded-Proto` correctly. The current file redirects everything except
`/health*`.

Do not use `certgen` in production. It is a development convenience, not a certificate authority.

## Secrets

There are three supported patterns:

1. **Environment values.** Put the values in `.env` or the orchestrator environment. This is
   convenient for a local demo and common in CI. It exposes secrets through process listings and
   orchestrator metadata.
2. **File-backed values.** Set `DATABASE_URL_FILE`, `ADMIN_API_KEY_FILE`, `API_KEYS_FILE`,
   `AUTH_USERS_FILE`, `JWT_SECRET_FILE`, or `REDIS_PASSWORD_FILE` to a file path. The service reads
   and trims the file when the plain variable is empty. The Compose external-secrets overlay uses
   this mechanism.
3. **A secret manager.** Mount the secret as a file and use the `*_FILE` variables, or inject it as
   an environment variable from the manager. The application does not call a secret manager API.

The external-secrets overlay declares these external names, prefixed by `${ERP_SECRET_PREFIX:-inventory-erp}`:

- `admin_api_key`, `jwt_secret`, `auth_users`, `redis_password`
- `productos_db_password`, `ordenes_db_password`, `stock_db_password`, `obs_db_password`
- `productos_database_url`, `ordenes_database_url`, `stock_database_url`, `obs_database_url`

The observability overlay declares `grafana_admin_password`. `external: true` means the runtime
must create the secret before Compose starts. A plain single-host `docker compose` cannot create
Swarm secrets. Use a runtime that can materialize them (Docker Swarm, or a platform runner that
mounts the files at the declared paths), or write an equivalent file-based overlay for your
environment. This repository does not ship that alternative file.

The base stack keeps development passwords for PostgreSQL and Redis. Do not deploy it with those
values. The production overlay requires `REDIS_PASSWORD` in the environment; the external-secrets
overlay's `redis_password` secret must contain the same value so the services (plain variable) and
the Redis container (secret file) agree. To rotate the database passwords, update the PostgreSQL container variables and the
matching service `DATABASE_URL` in the same deployment, then run the migration check.

## Migrations

Each data service runs its migrations at startup with an advisory lock. The migration CLI also
supports an explicit run and checksum validation:

```bash
make migrate
make migrate-validate

# One service, with its own URL
DATABASE_URL=postgres://... npm run migrate --workspace=@erp/svc-ordenes -- up
```

The SQL files and their `_down.sql` pairs live in `services/<service>/migrations/`. Applied files
are checksummed. Never edit an applied migration; add a new one. The rollback procedure and the
order for `svc-stock` are in the [runbook](runbook.md#4-rollback-de-migración-de-base-de-datos)
(Spanish).

For production, run migrations as a separate job before the new replicas start. The advisory lock
prevents two processes from applying the same migration at once, but it does not make a long
`ALTER TABLE` safe under load. Back up first when a migration rewrites data.

## Orchestrator requirements

There is no Helm chart or operator in this repository. A reviewed Kustomize base and two overlays
are provided in [`deploy/k8s/`](../deploy/k8s) and documented in [Kubernetes](kubernetes.md). The
following requirements describe what any manifest must satisfy; they are the contract, not an
installation guide.

### Images

Build one image per service from `services/<service>/Dockerfile`, and one for the dashboard from
`dashboard/Dockerfile`. The Node images run as the `node` user and use `dumb-init`. The service
containers expose 3001 to 3005; the dashboard exposes 3000. nginx uses its own image and the
configuration in `nginx/nginx.conf`.

The release workflow publishes the six images to GHCR from a SemVer tag; see
[Release](release.md). Build them with `docker buildx` if you do not use the workflow, and pin the
resulting digests in the deployment overlay instead of floating tags.

### Environment

Set the service variables per workload. In production, at minimum:

- `NODE_ENV=production`
- `ERP_CURRENCY` if the deployment is not `USD`; the default is `USD`
- `DATABASE_URL` for each data service
- `JWT_SECRET` with at least 32 characters
- `ADMIN_API_KEY` or `API_KEYS` with keys of at least 32 characters
- `AUTH_USERS` if the dashboard login is enabled
- `REDIS_HOST`, `REDIS_PORT`, and `REDIS_PASSWORD` as required by the Redis provider (the Compose
  production overlay requires `REDIS_PASSWORD` unconditionally)
- `PRODUCTOS_SERVICE_URL` for `svc-ordenes`
- `SSE_ADAPTER=redis` when `svc-obs` has more than one replica

Keep the four databases separate. Do not point two services at the same database. Compose
interpolates `ERP_CURRENCY` with a `USD` default; set it in `.env` or the deployment manifest for
another currency.

### Probes

| Service         | Liveness                   | Readiness                   |
| --------------- | -------------------------- | --------------------------- |
| `svc-productos` | `GET /health/live` on 3001 | `GET /health/ready` on 3001 |
| `svc-ordenes`   | `GET /health/live` on 3002 | `GET /health/ready` on 3002 |
| `svc-stock`     | `GET /health/live` on 3003 | `GET /health/ready` on 3003 |
| `svc-obs`       | `GET /health` on 3004      | `GET /health` on 3004       |
| `svc-auth`      | `GET /health` on 3005      | `GET /health` on 3005       |
| nginx           | `GET /health/nginx` on 80  | `GET /health/nginx` on 80   |

The aggregate `GET /health` on nginx is served by `svc-obs` and fans out to the other data
services. It is suitable for a dashboard and a diagnostic check, not for a single pod's readiness
probe. The nginx `/health/ready` route reports `svc-obs`'s own dependencies, not the target
service's.

### Startup and shutdown

- Start PostgreSQL and Redis first, or let the services retry.
- Run migrations before the rollout.
- Give each pod a termination grace period of at least 15 seconds. The services stop accepting new
  work, drain connections, and close the pool and queue workers.
- Do not run two migration jobs at once. The advisory lock serializes them, but a failed half-run
  needs an operator.

### Networking and service discovery

The Compose stack relies on Docker DNS names such as `svc-productos` and `redis`. In Kubernetes,
use Services with those names or set the URLs explicitly:

- `PRODUCTOS_SERVICE_URL` for `svc-ordenes`
- `PRODUCTOS_HEALTH_URL`, `ORDENES_HEALTH_URL`, `STOCK_HEALTH_URL` for `svc-obs`
- nginx upstreams or ingress routes for the five services and the dashboard

The Compose nginx configuration uses `resolver 127.0.0.11`, which is Docker's embedded DNS. The
Kubernetes base vendors a copy with the cluster DNS resolver and unprivileged ports (8080/8443);
review it when routing changes. On another orchestrator, replace the resolver and the upstream
names, or terminate at an ingress controller and route directly to the services.

### Data and backups

PostgreSQL and Redis are stateful. Use a managed service or a tested operator. The stock movement
ledger is business data; do not add retention that deletes it. The repository scripts
`scripts/backup.sh` and `scripts/restore.sh` use host ports and local credentials. They are useful
for a local stack, not a substitute for provider snapshots. `scripts/restore.sh` is destructive and
requires the application services to be stopped. `scripts/restore-drill.sh` validates a backup in
ephemeral PostgreSQL containers without touching the running stack; run it with
`make restore-drill BACKUP_DIR=./backups/<timestamp>`. See the
[runbook](runbook.md#8-backup-y-restore-pitr) before running a destructive restore.

### Observability

- Scrape `/metrics` on each service over the private network. Do not publish it.
- Set `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT` when a collector exists.
- Collect logs with the correlation ID.
- Keep the Grafana dashboards and Prometheus rules from `observability/` if they fit your
  environment. They are examples, not an SLO guarantee.

## Security checklist

- [ ] Real TLS certificate, full chain, key restricted to the nginx process.
- [ ] Production overlay applied, or `certgen` removed manually.
- [ ] `ERP_TLS_CERTS_DIR` points at the real certificate directory.
- [ ] `NODE_ENV=production` for every data service.
- [ ] `ERP_CURRENCY` set to the deployment currency if it is not `USD`.
- [ ] Unique, strong database passwords; no defaults from `.env.example`.
- [ ] `ADMIN_API_KEY` or `API_KEYS` with at least 32 random characters; rotate with overlap.
- [ ] `JWT_SECRET` with at least 32 random characters; rotating it invalidates sessions.
- [ ] `AUTH_USERS` with scrypt hashes; no plaintext passwords.
- [ ] Redis password and a private network; do not expose 6379 publicly.
- [ ] PostgreSQL not exposed publicly; firewall or private network only.
- [ ] `SESSION_COOKIE_SECURE=true`; HTTPS redirects enabled.
- [ ] `*_FILE` or a secret manager instead of secret values in Compose.
- [ ] Restore drill completed; backups monitored.
- [ ] Dependency audit reviewed; see [SECURITY.md](../SECURITY.md).

## Troubleshooting

| Symptom                                                  | Likely cause                                                                   | Check                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `make demo` stops at startup                             | Port 80/443 (`ERP_HTTP_PORT`/`ERP_HTTPS_PORT`), 5433 to 5436, or 6379 is taken | `make doctor`, then `ss -ltnp`                                                            |
| Services exit with `[env] Invalid environment variables` | Missing `ADMIN_API_KEY`/`API_KEYS`, `JWT_SECRET`, or `DATABASE_URL`            | `docker compose logs svc-ordenes`, [configuration](configuration.md)                      |
| Dashboard login says disabled                            | `AUTH_USERS` is empty or `JWT_SECRET` is unset                                 | `docker compose logs svc-auth`, `docker compose exec svc-auth printenv AUTH_USERS`        |
| Browser certificate warning                              | The local CA is not trusted                                                    | `bash scripts/export-dev-ca.sh`, then trust `nginx/certs/ca.crt`                          |
| `401` or `403` from curl                                 | Missing or wrong `X-Api-Key`, or a read-only key used for a write              | Use the admin key for `/admin/*` and writes                                               |
| `503 CatalogProjectionNotReady`                          | The product event has not reached `svc-ordenes`                                | Retry after a second; check `svc-ordenes` logs and the product outbox                     |
| Outbox rows stay pending                                 | Redis unavailable or relay stopped                                             | `/health`; `docker compose logs svc-productos svc-ordenes svc-stock svc-obs`; check Redis |
| `make dev` and `make obs-up` cannot run together         | Port 3005 is used by both `svc-auth` and Grafana                               | Stop one stack or change the port mapping                                                 |
| Migration checksum error                                 | An applied SQL file was edited                                                 | Restore the file from git; write a new migration instead                                  |
