# Configuration reference

This page lists the environment variables the services read, the defaults defined in
[`packages/env`](../packages/env/src/index.ts), and the variables used by Compose and the local
scripts. The example file is [`.env.example`](../.env.example).

The defaults in `.env.example` are for local development only. They use fixed passwords and API
keys that are public in this repository. Do not reuse them in a shared or production environment.

## How configuration is loaded

1. Each service calls `validateEnv()` (or `validateAuthEnv()` for `svc-auth`) at startup. Invalid
   values throw and the process exits. There is no partial startup with a bad configuration.
2. Before validation, `resolveFileSecrets()` replaces a variable with the contents of
   `<NAME>_FILE` when the plain variable is empty. The file content is trimmed.
3. Docker Compose reads shell environment variables first, then `.env` in the repository root, then
   the defaults written in the Compose file. `.env` is ignored by git.
4. The Compose files set an explicit container environment. Use them as the source of truth for
   what each container receives, and for which `.env` values Compose interpolates.

Run `make doctor` after changing `.env` or the Compose files. It checks the toolchain, the main
secrets, the development certificates, and the ports this stack binds.

## Service runtime

These variables are validated by `@erp/env` for `svc-productos`, `svc-ordenes`, `svc-stock`, and
`svc-obs`.

| Variable                  | Default       | Required in production             | Notes                                                                                                                   |
| ------------------------- | ------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                | `development` | Yes                                | `development`, `production`, or `test`. Production enables fail-closed checks.                                          |
| `ERP_CURRENCY`            | `USD`         | No                                 | ISO 4217 alpha-3 code. Uppercased and validated at startup. One currency per deployment.                                |
| `PORT`                    | `3001`        | No                                 | 1 to 65535. Inside Compose the ports are fixed at 3001-3005 (see below).                                                |
| `HOST`                    | `0.0.0.0`     | No                                 | Listen address.                                                                                                         |
| `DATABASE_URL`            | none          | Yes                                | PostgreSQL URL. Must start with `postgres://` or `postgresql://`.                                                       |
| `REDIS_HOST`              | `redis`       | No                                 | BullMQ and SSE fan-out.                                                                                                 |
| `REDIS_PORT`              | `6379`        | No                                 | 1 to 65535.                                                                                                             |
| `REDIS_PASSWORD`          | empty         | Yes with `docker-compose.prod.yml` | Optional in development. Also available as `REDIS_PASSWORD_FILE`; the production overlay fails fast when it is missing. |
| `LOG_LEVEL`               | `info`        | No                                 | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`.                                                        |
| `DB_POOL_MAX`             | `10`          | No                                 | 1 to 100 connections per service.                                                                                       |
| `DB_STATEMENT_TIMEOUT_MS` | `5000`        | No                                 | 1000 to 60000.                                                                                                          |
| `DB_IDLE_TX_TIMEOUT_MS`   | `30000`       | No                                 | 1000 to 120000.                                                                                                         |
| `DB_QUERY_TIMEOUT_MS`     | `5000`        | No                                 | 1000 to 60000.                                                                                                          |
| `RETENTION_DAYS`          | `90`          | No                                 | 1 to 365. Used by retention jobs.                                                                                       |

`svc-auth` uses `AuthEnvSchema`: `NODE_ENV`, `PORT` (default 3005), `HOST`, `LOG_LEVEL`, the auth
and session variables below. It does not read `DATABASE_URL`, Redis, or `ERP_CURRENCY`.

### Currency

`ERP_CURRENCY` is a single ISO 4217 code for the deployment, `USD` by default. The value is
uppercased and checked against the runtime's ISO 4217 list. `svc-productos` snapshots it on each
product, `svc-ordenes` copies it into the order and its lines, and the order API returns it as
`moneda`. The value comes from the catalog, not from the request body, so a client cannot change
the currency of an order.

The project does not convert between currencies. Prices, totals, and the API `total` use major
units as JSON numbers. Internal arithmetic uses integer cents to keep bounds and rounding
explicit. The dashboard is locale-aware: [`dashboard/src/lib/format.ts`](../dashboard/src/lib/format.ts)
formats money with `Intl.NumberFormat` in the selected UI locale (Spanish or English, detected from
the browser and persisted), using the API `moneda` field and falling back to `ERP_CURRENCY`. See
[ADR 013](adr/013-dinero-y-moneda.md).

The Compose files interpolate `ERP_CURRENCY` as `${ERP_CURRENCY:-USD}` for the data services, so
the default is `USD`. For another currency, set it in `.env`, the shell environment, or the
deployment manifest. The default applies when it is absent.

## Authentication and sessions

The full model is described in [ADR 012](adr/012-auth-tls.md) and [SECURITY.md](../SECURITY.md).

| Variable                | Default              | Required in production         | Notes                                                                                                                                                     |
| ----------------------- | -------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_API_KEY`         | empty                | One of this or `API_KEYS`      | Legacy API key with read, write, and admin scopes. Minimum 32 characters in production.                                                                   |
| `API_KEYS`              | empty                | One of this or `ADMIN_API_KEY` | JSON array of `{ "kid", "key", "scopes", "role"? }`. Keys need at least 32 characters in production.                                                      |
| `JWT_SECRET`            | empty                | Yes                            | Signs dashboard sessions and Bearer tokens. Minimum 32 characters.                                                                                        |
| `SESSION_TTL_SECONDS`   | `28800`              | No                             | 300 to 604800 (8 hours by default).                                                                                                                       |
| `SESSION_COOKIE_SECURE` | `true` in production | No                             | `true` or `false`. Keep `true` when nginx terminates TLS.                                                                                                 |
| `AUTH_USERS`            | empty                | For dashboard login            | JSON array of `{ "username", "role", "passwordHash" }`. Empty disables dashboard login.                                                                   |
| `CORS_ORIGIN`           | empty                | No                             | Comma-separated origins. Empty means no CORS in production and permissive CORS in development. Same-origin dashboard traffic does not need it.            |
| `ALLOW_DEV_AUTH`        | `false`              | No (must stay `false`)         | Explicit development-only auth bypass. It is only honoured with `NODE_ENV=development`; production startup rejects it. The dev overlay sets it to `true`. |

### API keys

`API_KEYS` allows key rotation without a restart of the reader: keep the old and new key in the
array while clients migrate. `kid` identifies a key in logs; `scopes` is a non-empty subset of
`read`, `write`, and `admin`. If `role` is omitted, the role is derived from the scopes:
`admin` gives `admin`, `write` gives `operador`, and read-only gives `lector`.

```json
[
  {
    "kid": "dashboard-2026-01",
    "key": "<random value, at least 32 characters>",
    "scopes": ["read"]
  },
  {
    "kid": "ops-2026-01",
    "key": "<random value, at least 32 characters>",
    "scopes": ["read", "write"]
  }
]
```

`ADMIN_API_KEY` is still accepted as a full-scope key for compatibility. A read-only key cannot
reach `/admin/*`, Swagger, or Bull Board. The admin surfaces require the `admin` role.

### Dashboard users

`AUTH_USERS` never contains a plaintext password. Generate a scrypt hash with the repository
script:

```bash
npm run build:packages
node scripts/hash-password.mjs 'a-long-password'
```

Put the output in the `passwordHash` field:

```json
[
  {
    "username": "admin",
    "role": "admin",
    "passwordHash": "scrypt$16384$8$1$<salt>$<hash>"
  }
]
```

Roles are `admin`, `operador`, and `lector`. The format is
`scrypt$N$r$p$salt$hash`, with salt and hash encoded as base64url. The script enforces a minimum
password length of 12 characters.

## Secret files

The services accept a file variant for these variables:

- `DATABASE_URL_FILE`
- `ADMIN_API_KEY_FILE`
- `API_KEYS_FILE`
- `AUTH_USERS_FILE`
- `JWT_SECRET_FILE`
- `REDIS_PASSWORD_FILE`

The plain variable wins when it is set and non-empty. Otherwise the service reads the path in
`<NAME>_FILE`, trims the content, and uses it. An unreadable file is a startup error that names the
variable and the path. This is how the
[external secrets overlay](../docker-compose.external-secrets.yml) injects values without copying
them into the Compose definition.

## Event bus, outbox, and catalog

| Variable                      | Default                         | Notes                                                                                                |
| ----------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `EVENT_BUS_SERVICES`          | `svc-ordenes,svc-stock,svc-obs` | Fan-out destinations. List only services that run a consumer worker. `svc-productos` only publishes. |
| `OUTBOX_POLL_INTERVAL_MS`     | `500`                           | 100 to 10000. Relay poll interval.                                                                   |
| `OUTBOX_LEASE_MS`             | `30000`                         | 1000 to 300000. Lease for a claimed outbox row.                                                      |
| `OUTBOX_MAX_ATTEMPTS`         | `20`                            | 1 to 1000. After this, the delivery moves to the outbox DLQ.                                         |
| `PRODUCTOS_SERVICE_URL`       | `http://localhost:3001`         | `svc-ordenes` catalog dependency. Compose uses `http://svc-productos:3001`.                          |
| `CATALOG_REQUEST_TIMEOUT_MS`  | `1500`                          | 100 to 10000.                                                                                        |
| `CATALOG_PROJECTION_WAIT_MS`  | `1500`                          | Maximum wait for a missing projection row before order creation fails.                               |
| `CATALOG_PROJECTION_RETRY_MS` | `100`                           | Wait between projection retries. Minimum 25.                                                         |
| `CATALOG_MAX_STALENESS_MS`    | `0`                             | Maximum age of a local catalog projection row before order creation returns 503. `0` disables it.    |

`CATALOG_MAX_STALENESS_MS` measures `NOW() - synced_at` on the orders projection. It is useful when
the catalog changes regularly and a delayed `producto.actualizado` must block sales at a stale price.
With the default `0`, an idle product (no source updates) is never considered stale. Clients can
also send an optional `versionPrecio` per order line to get a 409 when the price version they priced
against is no longer current.

`EVENT_BUS_SERVICES` has no allow-list validation. A typo creates a queue that nothing consumes.
Check `docker compose exec redis redis-cli KEYS 'events-*'` after changing it.

## Stock, SLA, and SSE

| Variable                      | Default  | Notes                                                           |
| ----------------------------- | -------- | --------------------------------------------------------------- |
| `STOCK_ALERTA_UMBRAL`         | `10`     | 1 to 1000. Global low-stock threshold. It is not per SKU.       |
| `SLA_THRESHOLD_SECONDS`       | `60`     | 5 to 3600. Pending orders older than this become `sla_warning`. |
| `SLA_CHECK_INTERVAL_MS`       | `30000`  | 1000 to 600000. Repeatable BullMQ job interval.                 |
| `SLA_LOCK_TTL_MS`             | `120000` | 10000 to 3600000. Redis lock TTL for the SLA checker.           |
| `SSE_ADAPTER`                 | `memory` | `memory` for one `svc-obs` instance, `redis` for more than one. |
| `SSE_MAX_CLIENTS`             | `100`    | 1 to 10000. Excess connections receive 503.                     |
| `HEALTH_AGGREGATE_TIMEOUT_MS` | `2000`   | 500 to 10000. Per-service timeout for `/health` fan-out.        |

## Observability

| Variable                             | Default | Notes                                                                                           |
| ------------------------------------ | ------- | ----------------------------------------------------------------------------------------------- |
| `OTEL_ENABLED`                       | empty   | `true` starts the OpenTelemetry SDK. If empty, tracing is enabled when an OTLP endpoint is set. |
| `OTEL_EXPORTER_OTLP_ENDPOINT`        | empty   | OTLP HTTP endpoint, for example `http://otel-collector:4318/v1/traces`.                         |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | empty   | Fallback endpoint when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset.                                  |
| `OTEL_DIAG`                          | empty   | `1` enables OpenTelemetry diagnostics.                                                          |

The base Compose file defaults `OTEL_ENABLED` to `false`; set it to `true` to export traces. The observability overlay adds the collector and
the tracing backends. Metrics are exposed by each service on an unauthenticated `/metrics` route
inside the Docker network; do not publish that route.

## Compose and local tooling

These variables are not part of the service schema. They configure Compose, the scripts, or the
local test runners.

| Variable                                                      | Default                                                                | Used by                                                                                                                      |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `COMPOSE_PROJECT_NAME`                                        | `inventory-erp`                                                        | Compose project name.                                                                                                        |
| `ERP_SECRET_PREFIX`                                           | `inventory-erp`                                                        | Prefix for external secret names in the overlay.                                                                             |
| `GRAFANA_ADMIN_USER`                                          | `admin`                                                                | Observability overlay.                                                                                                       |
| `GRAFANA_ADMIN_PASSWORD`                                      | none, required                                                         | Observability overlay. Compose refuses to start Grafana without it.                                                          |
| `ERP_TLS_CERTS_DIR`                                           | `./certs`                                                              | Production overlay. Directory with `server.crt` and `server.key`.                                                            |
| `PRODUCTOS_DATABASE_URL`                                      | `postgres://productos_user:productos_pass@127.0.0.1:5433/productos_db` | `scripts/seed.sh`, `scripts/migrate.sh`, and host-side tooling.                                                              |
| `ORDENES_DATABASE_URL`                                        | `postgres://ordenes_user:ordenes_pass@127.0.0.1:5434/ordenes_db`       | Same.                                                                                                                        |
| `STOCK_DATABASE_URL`                                          | `postgres://stock_user:stock_pass@127.0.0.1:5435/stock_db`             | Same.                                                                                                                        |
| `OBS_DATABASE_URL`                                            | `postgres://obs_user:obs_pass@127.0.0.1:5436/obs_db`                   | Same.                                                                                                                        |
| `PRODUCTOS_DB_NAME`, `PRODUCTOS_DB_USER`, `PRODUCTOS_DB_PASS` | `productos_db`, `productos_user`, `productos_pass`                     | `scripts/backup.sh`, `scripts/restore.sh`.                                                                                   |
| `ORDENES_DB_*`, `STOCK_DB_*`, `OBS_DB_*`                      | matching `*_db`, `*_user`, `*_pass`                                    | Same.                                                                                                                        |
| `CHOKIDAR_USEPOLLING`, `CHOKIDAR_INTERVAL`                    | empty, `300`                                                           | Development overlay file watching.                                                                                           |
| `VITE_API_BASE`                                               | empty (same-origin)                                                    | Dashboard build-time API origin. Vite exposes `VITE_*` from `dashboard/.env`; the dashboard image bakes it in at build time. |
| `VITE_PROXY_TARGET`                                           | `https://localhost`                                                    | Development dashboard proxy target (the dev Compose overlay sets `https://nginx`).                                           |
| `NODE_EXTRA_CA_CERTS`                                         | empty                                                                  | Node clients that need to trust the local development CA.                                                                    |
| `ERP_BASE_URL`                                                | `https://localhost`                                                    | E2E tests and load tests.                                                                                                    |
| `ERP_API_KEY`                                                 | empty                                                                  | E2E tests and `make chaos-scale`.                                                                                            |
| `ERP_CA_CERT`                                                 | `../../nginx/certs/ca.crt`                                             | E2E tests, relative to `tests/e2e`.                                                                                          |

The internal service ports are fixed: Compose runs `svc-productos`, `svc-ordenes`, `svc-stock`,
`svc-obs`, and `svc-auth` on 3001-3005, the healthchecks probe those ports, and the nginx upstream
uses them. `PORT` remains supported only when a service runs outside Compose; changing it inside
the stack breaks the healthchecks and the proxy. The old `PORT_*` variables were removed from the
contract because setting them never worked end to end.

### Dashboard build-time variables

The dashboard is a separate npm project with its own lockfile and build. Vite loads `VITE_*`
variables from `dashboard/.env` (or the shell) when it builds, and bakes them into the bundle.
[`dashboard/.env.example`](../dashboard/.env.example) documents them.

`VITE_API_BASE` is the API origin. The default is empty, which means same-origin: nginx serves the
SPA and proxies `/api/*` to the services. Set it only when the API is on a different origin; in
that case add the origin to the edge CSP `connect-src` (`nginx/nginx.conf`) and to `CORS_ORIGIN`
of the services.
The old `vite.config.ts` `define` read `process.env`, which ignored `dashboard/.env`; it was
removed in this iteration.

### Direct reads outside the schema

A few variables are read directly by code and are not validated at startup. A typo falls back to a
default instead of failing fast. The catalog projection variables (`CATALOG_PROJECTION_WAIT_MS`,
`CATALOG_PROJECTION_RETRY_MS`, `CATALOG_MAX_STALENESS_MS`) and `ALLOW_DEV_AUTH` are validated by
`@erp/env` as of this iteration and are no longer direct reads.

| Variable               | Default                            | Read by                     |
| ---------------------- | ---------------------------------- | --------------------------- |
| `PRODUCTOS_HEALTH_URL` | `http://svc-productos:3001/health` | `svc-obs` aggregate health. |
| `ORDENES_HEALTH_URL`   | `http://svc-ordenes:3002/health`   | Same.                       |
| `STOCK_HEALTH_URL`     | `http://svc-stock:3003/health`     | Same.                       |

## Production checklist

A production deployment must set at least:

- `NODE_ENV=production` for the data services.
- `ERP_CURRENCY` set to the deployment currency if it is not USD.
- A unique `DATABASE_URL` per data service.
- `ADMIN_API_KEY` or `API_KEYS` with keys of at least 32 characters.
- `JWT_SECRET` with at least 32 characters.
- `AUTH_USERS` if the dashboard is enabled.
- `REDIS_PASSWORD` if Redis is not on a trusted private network.
- `SESSION_COOKIE_SECURE=true` and TLS at the edge.
- The production overlay, or an equivalent set of overrides that removes the demo credentials and
  stops publishing PostgreSQL and Redis on the host.
- A real `GRAFANA_ADMIN_PASSWORD` if the observability overlay is used.

Do not reuse the values in `.env.example`. Generate secrets with `openssl rand -hex 32` and store
them in a secret manager or a file referenced by `*_FILE`. See
[deployment](deployment.md) and [SECURITY.md](../SECURITY.md).
