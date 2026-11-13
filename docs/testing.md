# Testing — pirámide real del repositorio

Comandos verificados contra este árbol. Todos asumen `npm ci` y Node 22 (`.nvmrc`).

Los paquetes compartidos (`@erp/shared-types`, `logger`, `env`, `resilience`, `auth`,
`db-migrate`, `metrics`, `tracing`, `event-bus`) deben estar compilados antes de los tests:
varios specs importan sus `dist/`.

```bash
npm run build:packages   # orden de dependencias
```

---

## 1. Unit + contract (Vitest, sin Docker)

**Qué:** lógica de dominio, schemas, auth/env/resilience y contrato de eventos.

**Dónde:** `services/*/src/**/*.spec.ts` y `tests/contract/*.spec.ts`.

```bash
# Los 4 servicios + contract (build de paquetes incluido)
npm run test:unit

# Por servicio
npm run test:unit --workspace=@erp/svc-ordenes    # 37 tests / 8 archivos
npm run test:unit --workspace=@erp/svc-productos  # 15 tests / 2 archivos
npm run test:unit --workspace=@erp/svc-stock      #  4 tests / 1 archivo
npm run test:unit --workspace=@erp/svc-obs        #  3 tests / 1 archivo

# Contract (7 tests, sin broker Pact)
npm --workspace=@erp/contract-tests test
```

Total actual: **59 unit tests + 7 contract tests = 66**, sin `skip` ni `todo`.

### Coverage

`vitest.config.ts` de cada servicio define `lines|branches|functions|statements >= 80`.
El CI ejecuta los unit tests con `--coverage` y exige los 4 `lcov.info`.

```bash
npm run test:unit --workspace=@erp/svc-ordenes -- --coverage
npm run test:unit --workspace=@erp/svc-stock -- --coverage
npm run test:unit --workspace=@erp/svc-obs -- --coverage

# svc-productos: el único hueco es la rama `unidad === null` de
# src/domain/producto-event.ts. Otra rama añadirá ese test; mientras tanto el
# CI baja SOLO branches a 75 (el resto sigue en 80). Al añadir el test, quitar
# el override y volver a 80.
npm run test:unit --workspace=@erp/svc-productos -- --coverage \
  --coverage.thresholds.branches=75
```

---

## 2. Integration (testcontainers, requiere Docker)

**Qué:** idempotencia transaccional, `SAVEPOINT`, `FOR UPDATE`, `SKIP LOCKED` y outbox.

**Dónde:** `services/*/test/integration/consumer.spec.ts`.

```bash
docker ps   # el daemon debe responder

npm run test:integration --workspace=@erp/svc-ordenes    # 3 tests
npm run test:integration --workspace=@erp/svc-stock      # 3 tests
npm run test:integration --workspace=@erp/svc-productos  # 2 tests
```

Total actual: **8 tests**. No hay `skip` condicional: si Docker no está disponible,
testcontainers falla; no se marca el test como pasado. `svc-obs` no tiene
`test/integration`, por eso el CI no lo ejecuta (aunque su `package.json` conserve el script).

---

## 3. E2E (Jest + Supertest, Docker)

**Qué:** flujo feliz, stock insuficiente, `Idempotency-Key` y health.

**Dónde:** `tests/e2e/flow.test.ts` (3 `describe`, **13 tests**).

```bash
export ADMIN_API_KEY="$(openssl rand -hex 32)"
docker compose up -d --build

for SVC in productos ordenes stock obs; do curl -f "http://localhost/health/$SVC"; done
curl -f http://localhost/health
curl -f http://localhost:3001/metrics | head

cd tests/e2e
ERP_BASE_URL=http://localhost:80 ERP_API_KEY="$ADMIN_API_KEY" npm run test:e2e
```

El runner raíz instala las dependencias del workspace `tests/e2e`; no hace falta
`npm install` dentro del directorio si ya se ejecutó `npm ci`.

---

## 4. Load (k6, manual/nightly)

**Qué:** `order-flow` (50 VUs, ~3m, confirmación p95<2s) y `stock-contention`
(100 VUs, 1m, p95<300ms). Umbrales definidos en los propios scripts.

```bash
# Stack levantado + datos determinísticos
bash scripts/seed.sh
# El job de CI además rellena la proyección catalogo_productos y deja stock alto.

k6 run tests/load/order-flow.js \
  --env ERP_BASE_URL=http://localhost:80 --env ERP_API_KEY="$ADMIN_API_KEY"
k6 run tests/load/stock-contention.js \
  --env ERP_BASE_URL=http://localhost:80 --env ERP_API_KEY="$ADMIN_API_KEY"
```

Nginx limita `api` a **50 r/s** (burst 100) para estos escenarios. El job `load` de CI usa
un perfil reducido (10 VUs en `order-flow`, 5 VUs/30s en `stock-contention`) para no chocar con
ese límite y mantener el resultado determinista; los thresholds de los scripts se conservan.
Para la carga completa (50/100 VUs) sube el límite de nginx o ejecuta k6 manualmente.

---

## 5. CI (`.github/workflows/ci.yml`)

9 jobs, Node 22, acciones fijadas por SHA, `permissions: contents: read` y
`concurrency` con cancelación:

| Job           | Contenido                                                                 |
| ------------- | ------------------------------------------------------------------------- |
| `lint`        | ESLint + `prettier --check`                                               |
| `type-check`  | `build:packages`, `tsc -b` por workspace y dashboard                      |
| `dashboard`   | Vitest + build de Vite                                                    |
| `unit`        | 59 unit + 7 contract, coverage de los 4 servicios                         |
| `integration` | 8 tests testcontainers (ordenes, stock, productos)                        |
| `compose`     | `docker compose config`, nginx -t, promtool, amtool, smoke Prometheus/AM  |
| `e2e`         | stack completo + 13 tests Supertest                                       |
| `load`        | nightly/`workflow_dispatch`/`[load]`, seed + k6                           |
| `audit`       | `npm audit --omit=dev --audit-level=critical` (high/moderate no bloquean) |

Equivalente local:

```bash
npm run build:packages
npm run lint && npm run format:check && npm run type-check
npm run test:unit
npm run test:integration --workspace=@erp/svc-ordenes
npm run test:integration --workspace=@erp/svc-stock
npm run test:integration --workspace=@erp/svc-productos
make compose-check
```

---

## 6. Troubleshooting

| Síntoma                              | Causa probable                                | Fix                                                                     |
| ------------------------------------ | --------------------------------------------- | ----------------------------------------------------------------------- |
| `Failed to resolve entry @erp/*`     | Paquetes sin `dist`                           | `npm run build:packages`                                                |
| `PostgreSqlContainer` timeout        | Docker no disponible                          | Arrancar Docker; `docker ps` debe responder                             |
| `waitForSseEvent timed out`          | svc-obs no recibe eventos / Redis caído       | `docker compose logs svc-obs redis`; probar `/api/v1/obs/events/stream` |
| E2E 401/403                          | `ERP_API_KEY` no coincide con `ADMIN_API_KEY` | Exportar la misma clave antes de `docker compose up`                    |
| `coverage branches` en svc-productos | Falta el test de `unidad === null`            | Añadir el test y quitar el override `branches=75` del CI                |

---

## 7. Referencias

- `services/*/vitest.config.ts`, `services/*/src/**/*.spec.ts`
- `services/*/test/integration/consumer.spec.ts`
- `tests/contract/producto-creado.pact.spec.ts`
- `tests/e2e/flow.test.ts`, `tests/load/*.js`
- `.github/workflows/ci.yml`, `docs/adr/010-estrategia-testing.md`
- `docs/slo.md`
