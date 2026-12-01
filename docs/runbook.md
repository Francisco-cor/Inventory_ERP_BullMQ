# Runbook Operacional — Inventory ERP BullMQ

Procedimientos para operar el stack en producción o entornos de staging.
Todos los comandos asumen que el stack está levantado con Docker Compose.

---

## Índice

1. [Levantar y bajar el stack](#1-levantar-y-bajar-el-stack)
2. [Secretos externos](#2-secretos-externos)
3. [Dead Letter Queue (DLQ)](#3-dead-letter-queue-dlq)
4. [Rollback de migración de base de datos](#4-rollback-de-migración-de-base-de-datos)
5. [SLA Checker](#5-sla-checker)
6. [Health checks](#6-health-checks)
7. [Retención y purga de datos](#7-retención-y-purga-de-datos)
8. [Backup y Restore (PITR)](#8-backup-y-restore-pitr)
9. [Seeds y fixtures](#9-seeds-y-fixtures)
10. [Escalado horizontal](#10-escalado-horizontal)
11. [Graceful shutdown y circuit breaker](#11-graceful-shutdown-y-circuit-breaker)
12. [Chaos y resiliencia](#12-chaos-y-resiliencia)
13. [Observabilidad (metrics, traces, logs)](#13-observabilidad-metrics-traces-logs)

---

## 1. Levantar y bajar el stack

### Modo desarrollo (hot-reload) — recomendado

```bash
# Opción A: Makefile
make dev              # hot-reload con tsx watch
make dev-watch        # con compose --watch (v2.22+)
make logs             # seguir logs

# Opción B: npm
npm run dev           # alias a docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

# Opción C: script
./scripts/dev.sh              # hot-reload
./scripts/dev.sh --watch      # con file-sync
```

El override `docker-compose.dev.yml` monta `services/*/src`, `packages/*` y usa `target: deps` + `tsx watch` con `CHOKIDAR_USEPOLLING=true` para HMR en Docker (Windows/Mac). El dashboard corre en Vite HMR (`http://localhost:3000`) en vez de Nginx build.

### Modo productivo (build + start)

```bash
docker compose up -d --build
# o
make up
```

### Ver logs de un servicio

```bash
docker compose logs -f svc-ordenes
docker compose logs -f svc-stock
# o
make logs-obs
```

### Bajar conservando datos

```bash
docker compose down
# o
make down
```

### Bajar y **destruir todos los volúmenes** (reset completo de BD y Redis)

```bash
docker compose down -v
# o
make down-v
```

> **Atención**: esto borra todos los datos persistidos. Usar solo en desarrollo o para reiniciar desde cero.

## 2. Secretos externos

El stack de demostración usa credenciales conocidas. Para staging o producción, crea en el
gestor de secretos los nombres definidos por `docker-compose.external-secrets.yml` y arranca
con ese overlay:

```bash
docker compose -f docker-compose.yml -f docker-compose.external-secrets.yml up -d --build
```

Los cuatro servicios leen `DATABASE_URL_FILE`, `ADMIN_API_KEY_FILE`, `JWT_SECRET_FILE` y
`REDIS_PASSWORD_FILE` desde `/run/secrets`. La validación de entorno falla rápido si el archivo
no existe o está vacío. Rota la API key, JWT, password de Redis y passwords de PostgreSQL en el
gestor de secretos; no los pongas en `.env`, YAML ni logs. Para Grafana aplica además
`docker-compose.observability.external-secrets.yml`, que usa el secreto
`<prefix>_grafana_admin_password`.

### Reiniciar un servicio individual sin bajar todo el stack

```bash
docker compose restart svc-stock
```

### Seeds determinísticos (Fase 1)

```bash
make seed
# o manual
./scripts/seed.sh
# o por servicio
DATABASE_URL=postgres://productos_user:productos_pass@localhost:5433/productos_db npm run seed --workspace=@erp/svc-productos
DATABASE_URL=postgres://stock_user:stock_pass@localhost:5435/stock_db npm run seed --workspace=@erp/svc-stock
```

Seeds idempotentes con IDs fijos (`11111111-...001` / `SKU-SEED-001`..`005`). Ver `services/svc-*/src/seed.ts`.

### Tooling (Fase 1)

```bash
make type-check   # tsc en todos los workspaces
make lint         # eslint flat config (raíz)
make lint-fix     # eslint --fix
make format       # prettier --write
make format-check # prettier --check (CI)
npm run lint      # alias root
npm run format:check
```

---

## 3. Dead Letter Queue (DLQ)

Los jobs que agotan sus reintentos (3 intentos con backoff exponencial) quedan en la DLQ de cada servicio. Los endpoints requieren el header `X-Api-Key: <ADMIN_API_KEY>`.

### Ver jobs fallidos

```bash
# svc-ordenes (reemplazar el puerto/ruta según tu nginx o acceso directo)
curl -H "X-Api-Key: $ADMIN_API_KEY" http://localhost/admin/ordenes/dlq

# Con límite
curl -H "X-Api-Key: $ADMIN_API_KEY" "http://localhost/admin/ordenes/dlq?limit=20"
```

### Ver estadísticas agrupadas por tipo de error

```bash
curl -H "X-Api-Key: $ADMIN_API_KEY" http://localhost/admin/ordenes/dlq/stats
```

Respuesta de ejemplo:

```json
{
  "data": {
    "total": 12,
    "transient": 9,
    "permanent": 3,
    "byErrorType": [
      { "errorType": "Error", "count": 9, "classification": "transient" },
      { "errorType": "ValidationError", "count": 3, "classification": "permanent" }
    ]
  }
}
```

- **transient**: errores de conexión/timeout → candidatos a reintento manual.
- **permanent**: errores de validación o lógica → requieren corrección antes de reintentar.

### Reintentar un job específico

```bash
JOB_ID="<id del job>"
curl -X POST \
  -H "X-Api-Key: $ADMIN_API_KEY" \
  http://localhost/admin/ordenes/dlq/$JOB_ID/retry
```

### Reintentar todos los jobs transient de un servicio

```bash
SERVICE="ordenes"  # productos | ordenes | stock | obs
ADMIN_API_KEY="tu-clave"

# 1. Obtener IDs de jobs transient
JOBS=$(curl -s -H "X-Api-Key: $ADMIN_API_KEY" \
  "http://localhost/admin/${SERVICE}/dlq?limit=500" | \
  jq -r '.data[] | select(.failedReason | test("connect|timeout|ECONN"; "i")) | .id')

# 2. Reintentar cada uno
for JOB_ID in $JOBS; do
  echo "Retrying $JOB_ID..."
  curl -s -X POST \
    -H "X-Api-Key: $ADMIN_API_KEY" \
    "http://localhost/admin/${SERVICE}/dlq/$JOB_ID/retry"
done
```

### DLQ durable por destino del outbox

El relay conserva una fila por destino en `outbox_delivery_dlq`. Estas operaciones requieren
`X-Api-Key` de administrador y permiten inspeccionar o reencolar una entrega sin duplicar las
entregas que ya fueron confirmadas en otros destinos.

```bash
# Listar entregas fallidas; sustituir el prefijo según el servicio
curl -H "X-Api-Key: $ADMIN_API_KEY" \
  "http://localhost/admin/ordenes/outbox-dlq?limit=50"

# Filtrar por destino y consultar agregados
curl -H "X-Api-Key: $ADMIN_API_KEY" \
  "http://localhost/admin/ordenes/outbox-dlq?destination=svc-obs"
curl -H "X-Api-Key: $ADMIN_API_KEY" \
  http://localhost/admin/ordenes/outbox-dlq/stats

# Reencolar una entrega; el endpoint reinicia sus intentos y lease
DELIVERY_ID="<id-bigint>"
curl -X POST -H "X-Api-Key: $ADMIN_API_KEY" \
  "http://localhost/admin/ordenes/outbox-dlq/$DELIVERY_ID/retry"
```

El replay vuelve a dejar el destino en `pending`; el relay lo publica respetando la deduplicación
por `event.id`. Si existen otros destinos en DLQ, el evento padre permanece `failed` hasta que se
reencolen y confirmen todos.

---

## 4. Rollback de migración de base de datos

Cada servicio tiene una función `rollbackLastMigration` en `src/db/migrate.ts` y archivos `*_down.sql` en `migrations/`.

### CLI de migraciones (recomendado)

Cada servicio expone un CLI real que usa `DATABASE_URL`, aplica el SQL y el registro en
`schema_migrations` en **una sola transacción**, y toma un advisory lock con timeout de 15s:

```bash
# Aplicar pendientes en los 4 servicios (URLs locales por defecto)
make migrate
# o
bash scripts/migrate.sh up

# Validar checksums de lo ya aplicado
bash scripts/migrate.sh validate

# Un solo servicio
DATABASE_URL=postgres://productos_user:productos_pass@127.0.0.1:5433/productos_db \
  npm run migrate --workspace=@erp/svc-productos -- up
```

Si otro proceso está migrando, el comando falla con un error explícito tras ~15s en lugar de
quedarse colgado. Los checksums se calculan sobre el fichero SQL original.

### Rollback manual vía psql (método más directo)

1. Identificar la última migración aplicada:

```sql
SELECT version, aplicada_en FROM schema_migrations ORDER BY aplicada_en DESC LIMIT 5;
```

2. Ejecutar el SQL de rollback correspondiente, por ejemplo para svc-stock migración 003:

```bash
docker compose exec -T postgres-stock psql -U stock_user -d stock_db \
  < services/svc-stock/migrations/003_alertas_unique_down.sql
```

3. Eliminar el registro de la migración:

```sql
DELETE FROM schema_migrations WHERE version = '003_alertas_unique';
```

### Orden de rollback para svc-stock (de más reciente a más antigua)

```
003_alertas_unique  →  003_alertas_unique_down.sql
002_alertas         →  002_alertas_down.sql
001_initial         →  001_initial_down.sql
```

> **Nota**: el rollback de `001_initial` es destructivo — elimina todas las tablas del servicio.

### Flujo completo: bajar stack → corregir migración → volver a levantar

```bash
# 1. Bajar sin borrar volúmenes
docker compose down

# 2. Corregir el SQL de migración en services/<svc>/migrations/

# 3. Volver a levantar (los servicios ejecutan runMigrations al arrancar)
docker compose up -d --build
```

---

## 5. SLA Checker

El SLA checker corre en `svc-obs` como BullMQ repeatable job.

- **Intervalo**: `SLA_CHECK_INTERVAL_MS` (default: 30 000 ms).
- **Umbral**: `SLA_THRESHOLD_SECONDS` (default: 60 s). Órdenes pendientes más de este tiempo reciben `sla_warning`.
- **Lock Redis**: solo una instancia de `svc-obs` ejecuta el check por intervalo (clave `svc-obs:sla-checker:lock`).

### Ver órdenes con SLA warning activo

```bash
docker compose exec -T postgres-obs psql -U obs_user -d obs_db \
  -c "SELECT orden_id, creada_en, estado_sla FROM ordenes_sla WHERE estado_sla = 'sla_warning' ORDER BY creada_en;"
```

### Forzar re-evaluación (limpiar lock manualmente)

```bash
docker compose exec redis redis-cli DEL "svc-obs:sla-checker:lock"
```

El próximo ciclo del worker ejecutará el check sin esperar el TTL.

---

## 6. Health checks

Todos los servicios exponen `GET /health` que verifica DB (SELECT 1) y Redis (PING). Devuelve 200 si todo está bien, 503 si algo falla.

```bash
curl http://localhost/health                    # nginx → svc-obs (por defecto)
curl http://localhost/health/productos           # nginx → svc-productos /health
```

### Verificar todos los servicios de una vez

```bash
for SVC in productos ordenes stock obs; do
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" http://localhost/health/${SVC} 2>/dev/null || echo "ERR")
  echo "svc-${SVC}: $STATUS"
done
```

Salida esperada:

```
svc-productos: 200
svc-ordenes: 200
svc-stock: 200
svc-obs: 200
```

Detalle extendido (Fase 4) incluye `pool` y `outboxPending`:

```bash
curl -s http://localhost:3001/health | jq .
# {
#   "status": "ok",
#   "service": "svc-productos",
#   "db": "ok", "redis": "ok",
#   "pool": { "totalCount": 10, "idleCount": 8, "waitingCount": 0 },
#   "outboxPending": 0
# }
curl -s http://localhost:3004/health | jq .
# { "status":"ok", "service":"svc-obs", "sseClients": 12, ... }
```

---

## 7. Retención y purga de datos

Cada servicio purga automáticamente tablas efímeras cada 24h (job `src/jobs/retention.ts`, primera ejecución a los 10s del arranque, luego 24h).

| Servicio      | Tablas purgadas                                                       | Criterio                                                          |
| ------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------- |
| svc-productos | `eventos_emitidos`, `outbox`                                          | `emitido_en / published_at < NOW() - RETENTION_DAYS` (default 90) |
| svc-ordenes   | `eventos_emitidos`, `outbox`, `idempotency_keys`                      | `expires_at < NOW()` para idempotency                             |
| svc-stock     | `eventos_emitidos`, `outbox`, `idempotency_keys`, `movimientos_stock` | `creado_en < RETENTION_DAYS`                                      |
| svc-obs       | `event_log`, `outbox`, `eventos_recibidos`                            | `event_log.emitido_en < 90d`, `recibido_en < 30d` + `VACUUM`      |

### Configuración

```bash
# .env / docker-compose
RETENTION_DAYS=90                # 1..365
DB_STATEMENT_TIMEOUT_MS=5000
DB_IDLE_TX_TIMEOUT_MS=30000
```

### Ejecución manual y métricas

```bash
# Forzar purga en un servicio (vía psql)
docker compose exec -T postgres-obs psql -U obs_user -d obs_db -c \
  "DELETE FROM event_log WHERE emitido_en < NOW() - INTERVAL '90 days' RETURNING *;"
# Ver lag de outbox (si >100 → alerta Fase 6)
curl -s http://localhost:3001/health | jq .outboxPending
curl -s http://localhost:3002/health | jq .outboxPending

# Forzar job en caliente (reinicia servicio, corre a los 10s)
docker compose restart svc-obs && docker compose logs -f svc-obs | grep retention
```

El retention usa `DELETE ... WHERE <ts> < NOW() - INTERVAL '1 day' * $1` sin batch en Fase 4; si `n_dead_tup` crece, Fase 6 añadirá batch de 1000.

---

## 8. Backup y Restore (PITR)

### Backup

```bash
./scripts/backup.sh [out_dir]   # default ./backups/YYYYMMDD_HHMMSS
# o
make backup
```

El script hace `pg_dump -Fc` por cada servicio (`productos`, `ordenes`, `stock`, `obs`) con
fallback `docker compose exec` y **verifica cada dump con `pg_restore --list`**; si un dump está
vacío o corrupto, termina con error. Para PITR completo, habilita WAL archiving:

```conf
# postgresql.conf (Fase 11 con CNPG/Helm, documentado aquí)
wal_level = replica
archive_mode = on
archive_command = 'test ! -f /var/lib/postgresql/wal/%f && cp %p /var/lib/postgresql/wal/%f'
```

Verifica backups:

```bash
ls -lh ./backups/20250902_120000/
pg_restore --list ./backups/.../productos.dump | head -20
```

### Restore

```bash
# Requiere TODOS los dumps y los servicios de aplicación PARADOS.
# Si falta cualquier *.dump, el script aborta antes de tocar ninguna DB.
docker compose stop nginx dashboard svc-productos svc-ordenes svc-stock svc-obs
./scripts/restore.sh ./backups/20250902_120000
# borra y restaura con pg_restore --clean --if-exists (CUIDADO: destructivo)
```

**RPO/RTO:**

- Con `pg_dump` diario: RPO 24h, RTO <10m (4 DBs en paralelo).
- Con WAL archiving (Fase 11): RPO 5m, RTO <15m (restore + replay).

Ver `docs/adr/007-retencion-datos.md` y `scripts/restore.sh`.

---

## 9. Seeds y fixtures

### Seed determinístico (5 productos)

```bash
make seed
# idempotente ON CONFLICT (id) DO UPDATE, IDs fijos 11111111-...001..005
```

### Seed grande (100 productos sintéticos, para load tests)

```bash
npm run seed:large --workspace=@erp/svc-productos
# o
DATABASE_URL=postgres://productos_user:productos_pass@localhost:5433/productos_db npm run seed:large --workspace=@erp/svc-productos
# genera SKU-LARGE-100..199 determinístico (seed 42), precio aleatorio 10..510
```

Fuente: `services/svc-productos/src/seed/fixtures.ts` (`generateProductos`, `generateOrdenes`) y `src/seed/large.ts`.

Para k6: `tests/load/order-flow.js` usa por defecto el producto seed
`11111111-1111-4111-8111-111111111001` / `SKU-SEED-001`; `seed:large` no crea proyección de
catálogo en svc-ordenes, así que el job de load inserta además la proyección y deja stock con
holgura antes de ejecutar k6.

---

## 10. Escalado horizontal

### SSE con Redis PubSub

`svc-obs` soporta `SSE_ADAPTER=memory|redis` (env, default `memory`). En producción con N réplicas, usar `redis`:

```bash
# .env / docker-compose.yml
SSE_ADAPTER=redis
REDIS_HOST=redis
REDIS_PORT=6379
REDIS_PASSWORD_FILE=/run/secrets/redis_password
```

- `memory`: solo `Map` local (rápido, para dev/tests sin Redis).
- `redis`: fan-out vía `ioredis` PubSub en `channel sse:broadcast`. Cada réplica mantiene `Map` local, pero `broadcast()` hace `PUBLISH` y cada réplica `SUBSCRIBE` hace `localBroadcast`. El password se toma de `REDIS_PASSWORD`/`REDIS_PASSWORD_FILE`. Rollback instantáneo: `SSE_ADAPTER=memory`.

**Verificar 2 réplicas sin pérdida (F5 criterio):**

```bash
docker compose up -d --scale svc-obs=2
# Abre 2 streams SSE (simulan 100 clientes)
curl -N http://localhost/api/v1/obs/events/stream &  # cliente A (réplica 1)
curl -N http://localhost/api/v1/obs/events/stream &  # cliente B (réplica 2)
# Crear orden que genera 3 eventos (orden.creada → stock.reservado → orden.confirmada)
curl -X POST http://localhost/api/v1/ordenes -H "Content-Type: application/json" \
  -d '{"lineas":[{"productoId":"11111111-1111-4111-8111-111111111001","sku":"SKU-SEED-001","cantidad":1,"precioUnitario":89.99}]}'
# Ambos streams deben ver los 3 eventos con mismo correlationId (fan-out Redis)
docker compose logs svc-obs | grep "sse:broker.*redis"
curl -s http://localhost:3004/health | jq .sseAdapter # debe ser "redis"
```

Para k6 con 100 VUs:

```bash
docker compose up --scale svc-obs=2 -d
k6 run tests/load/order-flow.js  # 50 VUs; usar dos clientes SSE en paralelo para verificar fan-out
# Criterio: 0 eventos perdidos, p95 <2s (order-flow)
```

### Recursos y hardening

`docker-compose.yml` para los 4 servicios Node añade:

```yaml
read_only: true
tmpfs: ["/tmp:rw,noexec,nosuid,size=100m"]
security_opt: ["no-new-privileges:true"]
stop_grace_period: 15s
deploy:
  resources:
    limits: { cpus: "1.0", memory: 512M }
    reservations: { cpus: "0.25", memory: 256M }
mem_limit: 512m
cpus: 1.0
healthcheck:
  test: ["CMD-SHELL", "curl -f http://127.0.0.1:300X/health || exit 1"]
```

Ver `docs/adr/008-resiliencia-escalabilidad.md`.

---

## 11. Graceful shutdown y circuit breaker

### Cierre controlado (10s drain)

Cada servicio maneja `SIGTERM`/`SIGINT`/`SIGUSR2`:

1. `setShuttingDown(true)` → `/health/ready` devuelve 503 (K8s deja de enviar tráfico).
2. `stopOutboxRelay()` / `stopRetentionJob()` / `stopSlaChecker()` (obs) + `closeSseBroker()` (obs).
3. `app.close()` (Fastify stop accepting) + `closeAllConnections()`.
4. `eventBus.close()` (Worker + Queues) y `pool.end()`.
5. `forced exit` a los 10s si no termina.

`docker-compose.yml` `stop_grace_period:15s` da 5s de margen sobre los 10s de app.

```bash
docker compose restart svc-obs --timeout 15
docker compose logs -f svc-obs | grep shutdown
curl -i http://localhost:3004/health/ready  # 503 durante draining, 200 tras reinicio
```

### Circuit breaker y jitter

`packages/resilience` expone `CircuitBreaker` y `retryWithJitter`.

- `pool.ts` usa `waitForWithJitter(async () => pool.connect SELECT 1, retries, 500, 5000)` con jitter 0.25 y `dbBreaker` (`failureThreshold:5`).
- `getPoolMetrics()` incluye `breakerState: closed|open|half_open`.

```bash
curl -s http://localhost:3001/health | jq .pool.breakerState
# "closed" normal, "open" si DB caída 5 fallos seguidos → se abre 10s, luego half_open
```

Ver `packages/resilience/src/index.ts`.

### Health agregado

- `GET /health` (nginx) → `svc-obs GET /health/aggregate` (fan-out paralelo a los 4 servicios, timeout 2s).
- `GET /health/ready` → solo self DB+Redis + `!isShuttingDown` (K8s readiness).
- `GET /health/live` → `{status, uptime, isShuttingDown}` (liveness).

```bash
curl -s http://localhost/health | jq .        # agregado (200 si todos ok, 503 si alguno error)
curl -s http://localhost/health/ready | jq .  # readiness solo obs
curl -s http://localhost:3001/health/ready | jq . # readiness por servicio
curl -s http://localhost:3001/health/live | jq .
for SVC in productos ordenes stock obs; do curl -s http://localhost/health/$SVC | jq .status; done
```

Ver `services/svc-obs/src/routes/health-aggregate.ts` y `nginx/nginx.conf` (bloque `/health`).

---

## 12. Chaos y resiliencia

### Chaos manual (F5.6)

```bash
# Mata svc-stock 8s mid-saga, verifica compensación.
# JWT_SECRET es obligatorio: el script recrea svc-stock y los servicios validan
# el entorno al arrancar (fail-closed).
export ADMIN_API_KEY=... JWT_SECRET=...
ERP_BASE_URL=https://localhost ERP_CA_CERT=nginx/certs/ca.crt \
  ./tests/chaos/kill-stock.sh
# o make chaos (con ADMIN_API_KEY y JWT_SECRET exportados)
make chaos
# Debe terminar con ✓ PASS y orden en estado confirmada o cancelada (nunca pending)
```

El script (`tests/chaos/kill-stock.sh`) crea orden, hace `docker compose kill svc-stock`, espera 8s, levanta, y hace polling `GET /api/v1/ordenes/:id` 20s. El `outbox` relay con `SELECT FOR UPDATE SKIP LOCKED` reintenta (<500ms) y la saga se recupera.

**Criterio F5:** `docker compose up --scale svc-obs=2` pasa E2E (`tests/e2e/flow.test.ts`) y `kill-stock.sh` pasa sin órdenes `pending` huérfanas.

### Verificación post-caos

```bash
docker compose logs svc-ordenes | grep "stock.reservado\|stock.insuficiente"
docker compose logs svc-obs | grep "sse:broker"
curl -s http://localhost/api/v1/obs/events?eventName=stock.reservado | jq '.data | length'
```

Ver `docs/adr/008-resiliencia-escalabilidad.md` y `.env.example:66` (`SSE_ADAPTER`, `HEALTH_AGGREGATE_TIMEOUT_MS`).

---

## 13. Observabilidad (metrics, traces, logs)

### Stack

```bash
# Levantar observabilidad (requiere stack base ya levantado)
export GRAFANA_ADMIN_PASSWORD="$(openssl rand -base64 24)"
make obs-up
# o
docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d

# Verificar
curl -s http://127.0.0.1:9090/-/healthy  # Prometheus
curl -s http://127.0.0.1:3005/api/health | jq .  # Grafana
curl -s http://127.0.0.1:3100/ready      # Loki
curl -s http://127.0.0.1:3200/status     # Tempo
curl -s http://127.0.0.1:4318/v1/traces -X POST -d '{}' -H "Content-Type: application/json" | head  # OTEL

# Logs de servicios (JSON con correlationId)
docker compose logs -f svc-obs | jq .
docker compose -f docker-compose.yml -f docker-compose.observability.yml logs -f prometheus grafana alertmanager
```

Servicios (host loopback): `prometheus:9090`, `grafana:3005`, `alertmanager:9093`, `loki:3100`, `tempo:3200`, `otel-collector:4317/4318`. Grafana exige `GRAFANA_ADMIN_PASSWORD` (no hay `admin/admin`).

### Métricas Prometheus

Cada servicio expone `GET /metrics` (sin auth, para scraper). Prometheus scrapea cada 15s (`observability/prometheus/prometheus.yml`).

```bash
curl -s http://localhost:3001/metrics | grep http_requests_total
curl -s http://localhost:3004/metrics | grep sse_clients
curl -s http://127.0.0.1:9090/api/v1/targets | jq '.data.activeTargets[] | {job: .labels.job, health: .health}'

# Queries útiles (Prometheus)
# p95 confirmación
# histogram_quantile(0.95, sum(rate(order_confirmation_latency_seconds_bucket[5m])) by (le))
# lag del bus
# outbox_pending{service="svc-ordenes"}
# outbox_lag_seconds
```

**Criterio Fase 6:** `order_confirmation_latency_seconds p95 <2s` y `outbox_lag_seconds <1s`.

### Logs JSON estructurados

`packages/logger` (`pino` + `AsyncLocalStorage`): cada log incluye `level`, `service`, `correlationId`, `requestId`, `msg`, `time` ISO. En prod JSON puro, en dev `pino-pretty`.

```bash
# Ver logs con correlationId
docker compose logs svc-obs | grep correlationId
curl -s http://localhost:3001/metrics | head

# Loki: Alloy (docker-compose.observability.yml) envía el stdout de los
# contenedores del stack con la etiqueta `service`; no hace falta Promtail.
curl -s "http://127.0.0.1:3100/loki/api/v1/label/service/values" | jq .
curl -G -s "http://127.0.0.1:3100/loki/api/v1/query_range" --data-urlencode 'query={service="svc-obs"}' | jq .
# Grafana Explore → Loki → {service="svc-obs"} |= "error" | json

# Si el panel está vacío: comprobar que Alloy está arriba y siguiendo targets.
docker compose -f docker-compose.yml -f docker-compose.observability.yml logs --tail=50 alloy
curl -s http://127.0.0.1:12345/api/v0/web/components | jq '.[] | select(.name=="loki.source.docker") | .health'
```

### Traces OTEL

`packages/tracing` (`@opentelemetry/sdk-node` + `auto-instrumentations` + `OTLPTraceExporter`) instrumenta `pg`, `redis`, `fastify`, `bullmq`. Activo solo si `OTEL_EXPORTER_OTLP_ENDPOINT` está seteado y `OTEL_ENABLED=true` (ver `.env.example`).

```bash
# Habilitar tracing (dev)
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318/v1/traces OTEL_ENABLED=true docker compose up -d svc-obs

# Ver traces
# 1. Crear orden y capturar correlationId
curl -i -X POST http://localhost/api/v1/ordenes -H "Content-Type: application/json" -d '{"lineas":[...]}' | grep -i correlation
# 2. Grafana Explore → Tempo → buscar traceId = correlationId (propagado como baggage)
# 3. Ver spans: POST /api/v1/ordenes → orden.creada → stock.reservado → orden.confirmada
open http://127.0.0.1:3005/explore
```

### Grafana dashboards

- **ERP — Overview** (`observability/grafana/dashboards/erp-overview.json`, uid `erp-overview`): HTTP Rate/Error/Duration p95, Order p95 (<2s), Outbox Pending/Lag, SSE Clients, SLA Warnings, DB Pool, Logs.
- **Event Bus** (`event-bus.json`, uid `event-bus`): Published/Consumed/Failed rate, by event_name, DLQ, lag <1s, queue depth, Tempo traces.

```bash
open http://127.0.0.1:3005  # usuario admin + GRAFANA_ADMIN_PASSWORD
# Dashboards → ERP — Overview
# Verificar: p95 <2s y lag <1s en carga 50 VUs (k6)
```

### Alertas

`observability/prometheus/rules.yml` (8 reglas):

- `HighDLQGrowth` (`increase(events_dlq_total[5m])>5`). `events_failed_total` cuenta fallos del
  bus (reintentos), no mensajes muertos; es otra serie.
- `SLABreach` (`increase(sla_warnings_total[5m])>3`; contador instrumentado en el checker de `svc-obs`)
- `OutboxLag` (`outbox_pending>100 or outbox_lag_seconds>30`)
- `HighHttpErrorRate` (>5% 5xx)
- `HighLatencyP95` (>500ms)
- `SSECientsDrop` (<1)
- `ServiceDown` (`up{job=~"svc-.*"} == 0`)
- `ServiceTargetAbsent` (`absent(up{job="svc-..."})`)

Alertmanager escucha en `127.0.0.1:9093` con receiver local (sin integraciones externas):
las alertas se consultan en su UI/API.

```bash
open http://127.0.0.1:9090/alerts
open http://127.0.0.1:9093
curl -s http://127.0.0.1:9090/api/v1/rules | jq .
curl -s http://127.0.0.1:9093/api/v2/alerts | jq .
```

Ver `docs/slo.md` y `docs/adr/009-observabilidad.md` y `.env.example` (`OTEL_*`).

## 14. Autenticación, sesiones y TLS

### Modelo

| Superficie                       | Credencial                       | Rol mínimo |
| -------------------------------- | -------------------------------- | ---------- |
| Dashboard (`https://localhost/`) | cookie `erp_session` + CSRF      | lector     |
| API lecturas y SSE               | cookie, Bearer JWT o `X-Api-Key` | lector     |
| API escrituras                   | cookie, Bearer JWT o `X-Api-Key` | operador   |
| `/admin/*`, Swagger, Bull Board  | cookie, Bearer JWT o `X-Api-Key` | admin      |
| `/metrics`                       | ninguna (solo red interna)       | —          |

`GET /health*` sigue en HTTP:80 para probes; el resto de HTTP:80 responde 308 a HTTPS.

### Crear o rotar usuarios del dashboard

```bash
npm run build:packages
node scripts/hash-password.mjs 'password-larga'
# Pegar el hash en AUTH_USERS (o AUTH_USERS_FILE) y recrear svc-auth:
docker compose up -d --no-deps --force-recreate svc-auth
```

Si `AUTH_USERS` queda vacío, `svc-auth` arranca pero `POST /api/v1/auth/login`
responde 503. Los intentos están limitados a 5/minuto por IP.

### Rotar API keys sin downtime

1. Agregue la clave nueva a `API_KEYS` con un `kid` nuevo y el mismo/lower scope.
2. Recreate los servicios (`docker compose up -d`).
3. Migre los clientes a la clave nueva.
4. Elimine la entrada vieja de `API_KEYS` y vuelva a recrear.

Use `scopes: ["read"]` para integraciones de solo lectura. `ADMIN_API_KEY` sigue
siendo una clave legacy con todos los scopes; no la use para nuevos clientes.

### Diagnosticar 401/403

```bash
# 401: falta credencial, cookie expirada o JWT mal firmado.
curl -k -i https://localhost/api/v1/productos
# 403 en mutación con cookie: falta X-CSRF-Token (lea la cookie erp_csrf).
# 403 en /admin: la API key no tiene scope/role admin.
curl -k -H "X-Api-Key: $ADMIN_API_KEY" https://localhost/admin/productos/dlq
```

Si cambió `JWT_SECRET`, todas las sesiones existentes quedan inválidas por diseño.

### Certificados

El servicio `certgen` genera CA + certificado autofirmado en el volumen
`nginx-certs` (SAN `localhost`, `nginx`, `127.0.0.1`). Para confiar en la CA:

```bash
bash scripts/export-dev-ca.sh
export NODE_EXTRA_CA_CERTS="$PWD/nginx/certs/ca.crt"
```

Regenerar (p. ej. tras cambiar el SAN):

```bash
docker compose down
docker volume rm inventory-erp_nginx-certs
docker compose up -d certgen nginx
bash scripts/export-dev-ca.sh
```

En producción monte `server.crt`/`server.key` reales en `/etc/nginx/certs` y
retire el servicio `certgen`. Verifique con:

```bash
curl -k -I https://localhost/ | grep -i strict-transport-security
openssl s_client -connect localhost:443 -servername localhost </dev/null 2>/dev/null | openssl x509 -noout -dates
```

### E2E y chaos

```bash
ADMIN_API_KEY=... JWT_SECRET=... docker compose up --build -d
bash scripts/export-dev-ca.sh
ERP_BASE_URL=https://localhost ERP_API_KEY=... JWT_SECRET=... npm --prefix tests/e2e run test:e2e
ERP_BASE_URL=https://localhost ERP_API_KEY=... JWT_SECRET=... bash tests/chaos/kill-stock.sh
```

Los scripts aceptan `ERP_CA_CERT`; si no existe la CA, usan `--insecure`/TLS sin
verificación solo para el entorno local.
