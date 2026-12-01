# SLOs — Inventory ERP BullMQ

**Versión:** 1.1.0
**Fecha:** 2026-11-13
**Alcance:** métricas realmente emitidas por `packages/metrics`, dashboards y k6.

---

## 1. SLOs y fuentes reales

| SLO                           | SLI / medida                                                                                                                         | Objetivo                     | Ventana | Fuente real                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- | ------- | ---------------------------------------------------------------------------- |
| **Latencia HTTP**             | `histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le, service))`                                     | p95 <500ms, p99 <1s          | 5m      | Prometheus (`http_request_duration_seconds_bucket{service}`)                 |
| **Disponibilidad HTTP**       | `sum(rate(http_requests_total{status!~"5.."}[5m])) / sum(rate(http_requests_total[5m]))`                                             | 99.9%                        | 30d     | Prometheus (`http_requests_total{status,service}`)                           |
| **Lag/pending del outbox**    | `outbox_lag_seconds`, `outbox_pending`                                                                                               | p95 lag <1s, pending <10     | 5m      | Prometheus, gauges por `service` (actualizados cada 5s)                      |
| **DLQ de eventos**            | `increase(events_failed_total[5m])`                                                                                                  | <1% de publicados            | 5m      | Prometheus (`events_failed_total{event_name,service,error_type}`)            |
| **Confirmación de orden**     | `histogram_quantile(0.95, sum(rate(order_confirmation_latency_seconds_bucket[5m])) by (le, service, result))` y Trend k6 equivalente | p95 <2s                      | 5m      | Prometheus (`svc-ordenes`) + `tests/load/order-flow.js`                      |
| **Entrega SSE**               | Trend k6 `sse_delivery_seconds` (evento visto en `event_log` tras confirmar)                                                         | p95 <1s                      | por run | `tests/load/order-flow.js`; en Prometheus solo existe el gauge `sse_clients` |
| **SLA de órdenes pendientes** | `increase(sla_warnings_total[5m])`, `GET /api/v1/obs/sla/alerts` y tabla `ordenes_sla`                                               | 0 warnings en estado estable | 5m      | Prometheus + API/DB de svc-obs                                               |

> `order_confirmation_latency_seconds` se observa en `svc-ordenes` al confirmar o cancelar una
> orden por la saga, y `sla_warnings_total` se incrementa en el checker de `svc-obs` por cada
> warning realmente emitido. k6 sigue midiendo la latencia de extremo a extremo desde el cliente
> como contraste independiente.

### Detalle por flujo

- **Flujo feliz:** `POST /api/v1/ordenes` → outbox → `orden.creada` → `stock.reservado` →
  `orden.confirmada`. k6 mide la latencia total (p95 <2s con 50 VUs).
- **Flujo con error:** `stock.insuficiente` → `orden.cancelada`; el script k6 lo acepta como
  resultado válido (no suma `failed_orders`).
- **SLA warning:** job repeatable de svc-obs (`SLA_CHECK_INTERVAL_MS`, `SLA_THRESHOLD_SECONDS`);
  visible en `ordenes_sla` y `/api/v1/obs/sla/alerts`.

---

## 2. Queries reales (Prometheus)

```promql
# p95 HTTP por servicio
histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le, service))

# Error rate 5xx por servicio
sum(rate(http_requests_total{status=~"5.."}[5m])) by (service)
  /
sum(rate(http_requests_total[5m])) by (service)

# Outbox
outbox_pending{service="svc-ordenes"}
outbox_lag_seconds{service="svc-ordenes"}

# DLQ / errores de eventos
increase(events_failed_total[5m])
events_dlq_total

# SSE: solo clientes conectados (no latencia)
sse_clients{service="svc-obs"}

# Disponibilidad de targets
up{job=~"svc-(productos|ordenes|stock|obs)"}
```

### Logs (Loki)

Grafana Alloy (in the observability overlay) tails the stdout of every container on the stack
network and writes it to Loki with a `service` label derived from the Compose service name.

```logql
{service=~"svc-.*"} |= "error" | json | line_format "{{.time}} {{.service}} {{.msg}} correlation={{.correlationId}}"
{service="svc-obs"} |= "orden.creada" | json | correlationId="..."
```

### Traces (Tempo)

- `service.name` lo fija cada servicio con `initTracing(serviceName)`; el collector ya **no**
  hace `upsert` de `service.name`.
- Buscar `{resource.service.name="svc-stock" && span.http.method="POST"}` o el `trace_id`
  correlacionado con `X-Correlation-Id`.

---

## 3. Error budgets

| SLO                  | Budget mensual (99.9%) | Acción si se quema 50% en 7d                                           |
| -------------------- | ---------------------- | ---------------------------------------------------------------------- |
| Disponibilidad 99.9% | ~43m                   | Revisar `db_breaker_state`, `up` y logs de arranque                    |
| Latencia p95 <500ms  | ~43m                   | Revisar pool/DB y outbox; comparar con `http_request_duration_seconds` |
| Confirmación p95 <2s | por run k6             | Revisar `stock.reservado`, `FOR UPDATE` y relay del outbox             |
| Outbox lag <1s (p95) | ~43m                   | Revisar Redis, workers y `outbox_lag_seconds`                          |

---

## 4. Dashboards, reglas y runbooks

- **Grafana:** `observability/grafana/dashboards/erp-overview.json` y `event-bus.json`.
  Grafana requiere `GRAFANA_ADMIN_PASSWORD` (no hay `admin/admin`).
- **Prometheus:** `observability/prometheus/prometheus.yml` + `rules.yml` (8 reglas, incluye
  `ServiceDown` y `ServiceTargetAbsent`).
- **Alertmanager:** `observability/alertmanager/alertmanager.yml`, receiver local en
  `127.0.0.1:9093`.
- **Runbook:** `docs/runbook.md#13-observabilidad-metrics-traces-logs`.
- **ADR:** `docs/adr/009-observabilidad.md`.

---

## 5. Cómo verificar localmente

```bash
# 1. Stack base + sellado de password de Grafana
export GRAFANA_ADMIN_PASSWORD="$(openssl rand -base64 24)"
docker compose -f docker-compose.yml -f docker-compose.observability.yml up -d

# 2. Generar carga (requiere seed y proyección de catálogo; ver docs/testing.md)
npm run seed:large --workspace=@erp/svc-productos
k6 run tests/load/order-flow.js --env ERP_BASE_URL=http://localhost:80 --env ERP_API_KEY="$ADMIN_API_KEY"

# 3. Métricas reales
curl -s http://127.0.0.1:3001/metrics | grep -E 'http_requests_total|outbox_pending|outbox_lag_seconds'
curl -s http://127.0.0.1:9090/api/v1/query --data-urlencode \
  'query=histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le, service))'

# 4. Grafana / Tempo / Alertmanager
open http://127.0.0.1:3005/explore
open http://127.0.0.1:9093
```

**Criterio de carga:** k6 `order-flow` debe terminar con `order_confirmation_latency_seconds`
p95 <2s y `failed_orders == 0`; el límite de nginx es 50 r/s para ese escenario.

---

## 6. Roadmap

- Añadir `redis_exporter` si se quieren métricas de Redis en Prometheus (hoy no se scrapea).
- Migrar Loki/Tempo a object storage para retención >24h (Tempo hoy retiene 24h).
