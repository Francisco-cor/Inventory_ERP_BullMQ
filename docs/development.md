# Development guide

This page covers local setup, the repository layout, the commands that are expected to pass, and
the conventions for changes. It is written for someone who has just cloned the repository and does
not know the author.

For the service map and event flows, read [architecture](architecture.md). For variables, read
[configuration](configuration.md). For the supported runtime, read [deployment](deployment.md).

## Prerequisites

- Node.js 22 or newer (`.nvmrc` says 22) and npm 10 or newer.
- Docker Engine with Compose v2.
- `make`, `git`, and `curl`. `openssl` is needed for the local certificates. `jq` is optional.
- Linux or macOS. Windows users should use WSL2; the shell scripts assume a POSIX shell.

Check the machine before starting:

```bash
make doctor
```

## First setup

```bash
git clone <your-fork-url> inventory-erp
cd inventory-erp
npm ci
cp .env.example .env
npm run build:packages
npm --prefix dashboard ci
```

`npm ci` installs the root workspace: `packages/*`, `services/*`, and `tests/*`. The dashboard is
not part of that workspace, so it has its own lockfile and its own install. Do not run `npm install`
inside a workspace to work around a missing dependency; run `npm ci` at the root or in the
dashboard.

The shared packages must be built before the services and several tests, because imports resolve to
`dist/`. `npm run build:packages` builds them in dependency order. `npm run test:unit` also builds
them.

`.env.example` is a development template with public keys and database passwords. Keep `.env`
local. It is ignored by git.

## Repository layout

```text
packages/                 shared TypeScript packages
  auth/                   API keys, sessions, CSRF, scrypt passwords
  db-migrate/             migration runner and advisory lock
  env/                    Zod environment validation and *_FILE support
  event-bus/              BullMQ publishing, consuming, outbox, schemas
  logger/                 structured logger and correlation context
  metrics/                Prometheus registry and HTTP instrumentation
  resilience/             retry, circuit breaker, jitter
  shared-types/           domain types and event payloads
  tracing/                OpenTelemetry setup
services/
  svc-productos/          catalog and product events
  svc-ordenes/            orders, state machine, catalog projection
  svc-stock/              stock, reservations, alerts, ledger
  svc-obs/                event log, SSE, SLA checker, aggregate health
  svc-auth/               dashboard login and sessions
dashboard/                React 18 + Vite SPA, separate npm project
nginx/                    edge config and local certificate generator
observability/            Prometheus, Alertmanager, Grafana, Loki, Tempo, OTel, Alloy
tests/
  e2e/                    Jest + Supertest flow tests
  integration/            testcontainers tests live under services/*/test
  contract/               event schema contract tests
  load/                   k6 scenarios
scripts/                  developer and operator scripts
docs/                     architecture, configuration, deployment, runbook, ADRs
```

## Running the stack

### Demo

```bash
make demo
```

Builds and starts the base stack, seeds data, creates one order, and prints the dashboard URL. Use
this when you want to see the system work without configuring a user first. The demo defaults are
local only.

nginx publishes host ports 80 and 443 by default. If either is already in use, remap them through
`ERP_HTTP_PORT` and `ERP_HTTPS_PORT` (values 1-65535) and set the same variables for every later
command:

```bash
ERP_HTTP_PORT=8880 ERP_HTTPS_PORT=8443 make demo
# Dashboard: https://localhost:8443, API: https://localhost:8443/api/v1
ERP_HTTP_PORT=8880 ERP_HTTPS_PORT=8443 make doctor
```

`scripts/demo.sh` derives all of its URLs from these variables, and `make doctor` reports the
effective ports. The variable can also live in `.env`, which Compose and the scripts read.

### Development with hot reload

```bash
make dev
```

`make dev` uses `docker-compose.dev.yml`: services run with `tsx watch`, source directories are
mounted, and the dashboard runs with Vite. The dashboard is at <http://localhost:3000>, and the
edge proxy is at <https://localhost>. The dev stack publishes the service ports on the host.

To use file sync instead of bind mounts, use `make dev-watch` on Compose v2.22 or newer.

Dashboard login is disabled unless `AUTH_USERS` is present. Create a local user:

```bash
npm run build:packages
node scripts/hash-password.mjs 'a-long-password'
export AUTH_USERS='[{"username":"admin","role":"admin","passwordHash":"scrypt$..."}]'
make dev
```

The dev overlay sets `SESSION_COOKIE_SECURE=false` because the local stack may be reached over
HTTP on port 3000. Use HTTPS when you test CSRF and cookies.

### Base stack

```bash
make up
make seed
make logs
```

The base stack is closer to a deployment: services run compiled code, and the dashboard is only
reachable through nginx. It sets `NODE_ENV=production` inside the data services, so it requires
`ADMIN_API_KEY` or `API_KEYS` and `JWT_SECRET`. The production-oriented overlay
[`docker-compose.prod.yml`](../docker-compose.prod.yml) removes the demo certificate generator,
stops publishing PostgreSQL and Redis on the host, and requires external secrets. See
[deployment](deployment.md#production-overlay-single-host).

### Stop and reset

```bash
make down       # stop containers, keep volumes
make down-v     # stop containers and delete PostgreSQL and Redis volumes
make clean      # remove dist, coverage, and tsbuildinfo files
```

## Commands

| Command                             | What it runs                                                           | Requires                           |
| ----------------------------------- | ---------------------------------------------------------------------- | ---------------------------------- |
| `make type-check`                   | `tsc` across the workspaces                                            | Built shared packages              |
| `make lint`                         | ESLint with zero warnings                                              | Dependencies                       |
| `make format` / `make format-check` | Prettier write / check                                                 | Dependencies                       |
| `make test`                         | Unit and contract tests, with a package build                          | Dependencies                       |
| `make test-all`                     | Type-check, lint, format, unit, integration, dashboard tests and build | Docker and dashboard dependencies  |
| `make migrate`                      | Migrations for the four data services                                  | PostgreSQL reachable on host ports |
| `make migrate-validate`             | Checksums of applied migrations                                        | Same                               |
| `make seed`                         | Five deterministic products and stock rows                             | Stack running                      |
| `make compose-check`                | `docker compose config` for the documented combinations                | Docker CLI                         |
| `make restore-drill BACKUP_DIR=...` | Restores a backup into ephemeral PostgreSQL containers                 | Docker                             |
| `make chaos`                        | Kills `svc-stock` during a saga and checks recovery                    | Stack running                      |
| `make doctor`                       | Toolchain, secrets, certificates, ports, Compose config                | Host tools                         |
| `make demo`                         | Build, start, seed, and create one order                               | Docker, Node, curl                 |

## Testing

The test pyramid is described in [testing.md](testing.md) (Spanish) and
[ADR 010](adr/010-estrategia-testing.md). The commands are:

```bash
# Unit and contract, no Docker
npm run test:unit

# Per workspace
npm run test:unit --workspace=@erp/svc-ordenes
npm --workspace=@erp/contract-tests test

# Integration with testcontainers, Docker required
npm run test:integration --workspace=@erp/svc-ordenes
npm run test:integration --workspace=@erp/svc-stock
npm run test:integration --workspace=@erp/svc-productos

# Dashboard
npm --prefix dashboard test
npm --prefix dashboard run build
```

E2E tests run against a live stack:

```bash
docker compose up -d --build
bash scripts/export-dev-ca.sh

export ERP_BASE_URL=https://localhost
export ERP_API_KEY="$(grep '^ADMIN_API_KEY=' .env | cut -d= -f2-)"
export ERP_CA_CERT=../../nginx/certs/ca.crt   # relative to tests/e2e

cd tests/e2e
npm run test:e2e
```

The root shortcut `npm run test:e2e` exports the CA and runs the same suite. Set `ERP_API_KEY` and
the base URL first; the default API key is empty.

Load tests are in `tests/load/` and require k6:

```bash
k6 run tests/load/order-flow.js --env ERP_BASE_URL=https://localhost --env ERP_API_KEY="$ERP_API_KEY"
k6 run tests/load/stock-contention.js --env ERP_BASE_URL=https://localhost --env ERP_API_KEY="$ERP_API_KEY"
```

Nginx limits the API to 50 requests per second with a burst of 100. The CI load job uses a smaller
profile to stay below that limit. Read [testing.md](testing.md) before changing the profiles.

## Conventions

### Language and layout

- TypeScript, ESM, `strict` mode. Relative imports inside a service use the `.js` extension because
  the output is ESM.
- Shared code belongs in `packages/`; a service must not import from another service's `src/`.
- New reference documentation is in English. The Spanish README is maintained as a translation.
  Existing documents in `docs/` are in Spanish and stay valid.
- User-facing error messages in the API are currently Spanish. Keep them consistent with the
  existing routes instead of introducing a second language in the same response.

### Public contract

- The order HTTP response is the camelCase `Orden` object from `@erp/shared-types`: `id`, `estado`,
  `lineas`, `total`, `moneda`, `creadaEn`, `actualizadaEn`, and the lifecycle timestamps that
  apply. Do not return database rows directly.
- The lifecycle is `pendiente -> confirmada -> enviada -> entregada`, with cancellation from
  `pendiente` and `confirmada` only. The state machine is the single source of transitions.
- Money is a major-unit JSON number plus `moneda`. Arithmetic belongs in
  `services/svc-ordenes/src/domain/money.ts`; do not add floating point arithmetic in a route.
- `ERP_CURRENCY` is an ISO 4217 code, `USD` by default. Compose interpolates `${ERP_CURRENCY:-USD}`
  for the data services; set it explicitly for a non-USD deployment.
- `Idempotency-Key` is scoped by `(operation, actor, key)`. When you add a write endpoint, use the
  scoped idempotency helpers instead of a global key.

### Formatting and lint

```bash
npm run format
npm run lint
npm run format:check
```

Prettier and ESLint are configured at the root. The CI fails on warnings, so run `npm run lint`
before pushing. `lint-staged` runs on staged files through Husky.

### Commits

Commit messages follow Conventional Commits and are checked by commitlint:

```text
feat(ordenes): add cancellation reason
fix(stock): release reservations on cancel
docs(adr): document the portable deployment contract
chore(deps): update dev dependencies
```

Allowed types are `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `ci`, `perf`, `security`,
`revert`, and `build`. A scope is optional but useful. Keep the subject imperative and under 100
characters.

### Migrations

- Add a new numbered pair under `services/<service>/migrations/`, for example `014_example.sql`
  and `014_example_down.sql`.
- Add the pair to the `migrations` array in `services/<service>/src/db/migrate.ts`.
- Never edit an applied migration. The runner stores a checksum.
- Use `IF NOT EXISTS` and idempotent DDL where possible. An enum value must be committed before a
  later migration uses it.
- Test the migration against a real PostgreSQL 16 instance and run `make migrate-validate`.
- Update the runbook if the rollback order changes.

### Events

The event contract is shared. The current domain set includes the product events, the order
lifecycle (`orden.creada`, `orden.confirmada`, `orden.enviada`, `orden.entregada`,
`orden.cancelada`), the stock events (`stock.reservado`, `stock.consumido`,
`stock.insuficiente`, `stock.liberado`, `stock.ajustado`, `stock.alerta`,
`stock.alerta.resuelta`), and `sla.warning`. To add an event:

1. Add the name to `EVENTS` in
   [`packages/event-bus/src/constants.ts`](../packages/event-bus/src/constants.ts).
2. Add the payload type in
   [`packages/shared-types/src/index.ts`](../packages/shared-types/src/index.ts) and extend the
   `EventName` union.
3. Add a Zod schema in
   [`packages/event-bus/src/schemas.ts`](../packages/event-bus/src/schemas.ts) and register it in
   `eventSchemas`. The publisher validates before writing to the outbox.
4. Publish with `publishEvent()` inside the transaction that changes the domain state. Do not
   publish after `COMMIT`.
5. Subscribe in the consuming service's `events/consumer.ts` and validate the payload there too.
6. Decide whether the consumer needs an idempotency record. Domain-changing consumers almost
   always do.
7. Add unit tests for the schema and the handler, and a contract test if the event crosses a
   service boundary.
8. Add the event to the SSE allow-list or the event log projection only if it needs to be visible.

A new event name does not automatically create a queue. `EVENT_BUS_SERVICES` decides fan-out, and a
service consumes only its own queue. If a service starts consuming, add it to the list only after
its worker exists.

### Services

To add a service:

1. Create `services/<name>/` with `package.json`, `tsconfig.json`, `Dockerfile`, and
   `vitest.config.ts`. Follow the existing service layout.
2. Add a `src/config.ts` that calls `validateEnv()` and extend `packages/env` if the service needs
   a new variable. Do not read unvalidated environment variables in a new code path.
3. Add health routes: `/health`, `/health/ready`, and `/health/live`. Include the database and
   Redis checks that the service actually depends on.
4. Register security, metrics, tracing, and auth before the business routes. Follow
   `services/svc-stock/src/index.ts`.
5. Add migrations and run them at startup or as a separate job.
6. Add the service to `docker-compose.yml`, the dev overlay, and nginx if it has a public route.
7. Add the workspace to the root scripts if it needs build, type-check, or test targets.
8. Document the service in [architecture](architecture.md) and the environment in
   [configuration](configuration.md).

## Debugging

### Logs and health

```bash
docker compose ps
docker compose logs -f svc-ordenes
docker compose logs -f svc-stock svc-obs
curl -k https://localhost/health
curl -k https://localhost/health/ordenes
docker compose exec -T svc-productos wget -qO- http://127.0.0.1:3001/health
```

The aggregate `/health` fans out from `svc-obs` and caches for five seconds. A specific service's
health is more useful when you debug that service.

### Database

```bash
psql postgres://ordenes_user:ordenes_pass@127.0.0.1:5434/ordenes_db
psql postgres://stock_user:stock_pass@127.0.0.1:5435/stock_db

docker compose exec -T postgres-ordenes psql -U ordenes_user -d ordenes_db -c 'select * from ordenes order by creada_en desc limit 5;'
```

The host URLs use the development credentials. In a real environment, use the deployment's
credentials and do not expose the database port.

### Queues and DLQ

- Bull Board is registered by each service at `/admin/queues` and requires an admin session or API
  key. The provided nginx configuration does not route `/admin/queues`; use a port-forward to the
  service or add an nginx location when you need the UI.
- Failed jobs: `GET /admin/ordenes/dlq`, `GET /admin/stock/dlq`, `GET /admin/obs/dlq`, and the
  matching `POST /admin/<service>/dlq/:jobId/retry`.
- Outbox deliveries: `GET /admin/<service>/outbox-dlq` and
  `POST /admin/<service>/outbox-dlq/:id/retry`.
- The runbook has the exact curl examples and the safe replay order.

### SSE

```bash
curl -kN -H "X-Api-Key: $ERP_API_KEY" https://localhost/api/v1/obs/events/stream
```

If the stream connects but no events appear, check the producer's outbox, the queues, and the
`svc-obs` consumer logs. If the stream reconnects constantly, check nginx buffering and the
`SSE_ADAPTER` setting.

### Traces and metrics

Metrics are on `/metrics` inside the network:

```bash
docker compose exec -T svc-productos wget -qO- http://127.0.0.1:3001/metrics | head -20
```

Traces are off by default. Start the observability stack and set `OTEL_ENABLED=true` with an OTLP
endpoint. See [deployment](deployment.md) and [SLOs](slo.md).

### Common failures

| Symptom                         | Cause                                                  | Fix                                                        |
| ------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------- |
| `Cannot find module '@erp/...'` | Shared packages are not built                          | `npm run build:packages`                                   |
| `EADDRINUSE` on 3001 to 3005    | A previous stack or another project owns the port      | `make doctor`, stop the other process                      |
| `401` on every request          | Missing API key or expired session                     | Set `X-Api-Key` from `.env`; log in again                  |
| `CSRF token ausente o inválido` | Session cookie used for a write without `X-CSRF-Token` | Send the CSRF cookie value in the header                   |
| Dashboard login disabled        | `AUTH_USERS` or `JWT_SECRET` is empty                  | Set both and recreate `svc-auth`                           |
| Integration tests hang          | Docker daemon unavailable or slow                      | `docker ps`, then rerun                                    |
| TLS error in Node               | The local CA is not trusted                            | `bash scripts/export-dev-ca.sh`, set `NODE_EXTRA_CA_CERTS` |
| Migration checksum mismatch     | An applied SQL file was edited                         | Restore the file and add a new migration                   |
