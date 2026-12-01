#!/usr/bin/env bash
set -euo pipefail

# Chaos test — Redis down (W4-5)
#
# Comprueba que una caída de Redis no tumba los servicios (los listeners de
# `error` de BullMQ/ioredis deben evitar el crash del proceso), que
# `/health/ready` falla cerrado con 503 mientras Redis está caído y que, tras
# restaurarlo, la readiness vuelve y un evento de dominio vuelve a fluir.
#
# Requisitos: stack Compose levantado, curl, jq.
# Uso: ERP_API_KEY=... tests/chaos/kill-redis.sh
#      ERP_API_KEY=... COMPOSE_PROJECT_NAME=inventory-erp tests/chaos/kill-redis.sh
#
# No se ejecuta contra el stack del lead en CI: la ejecución es manual (ver
# docs/chaos o el README de tests) porque detiene Redis a propósito.
#
# El proyecto Compose se detecta por label de Docker, nunca por nombre fijo de
# contenedor; COMPOSE_PROJECT_NAME permite forzarlo si hay varios stacks.

API="${ERP_BASE_URL:-https://localhost}"
API_KEY="${ERP_API_KEY:-${ADMIN_API_KEY:-}}"
CA="${ERP_CA_CERT:-nginx/certs/ca.crt}"
CURL_BIN="$(command -v curl || true)"
if [ -z "$CURL_BIN" ]; then
  echo "[chaos] curl es obligatorio"
  exit 1
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "[chaos] jq es obligatorio"
  exit 1
fi
if [ -z "$API_KEY" ]; then
  echo "[chaos] ERP_API_KEY o ADMIN_API_KEY es obligatorio"
  exit 1
fi

curl_api() {
  if [ -f "$CA" ]; then
    "$CURL_BIN" --cacert "$CA" "$@"
  else
    "$CURL_BIN" --insecure "$@"
  fi
}

http_code() {
  local code
  code="$(curl_api -s -o /dev/null -w "%{http_code}" --max-time 10 "$@")" || code="000"
  printf '%s' "$code"
}

fail() {
  echo "[chaos] ✗ FAIL — $*"
  exit 1
}

discover_project() {
  if [ -n "${COMPOSE_PROJECT_NAME:-}" ]; then
    printf '%s' "$COMPOSE_PROJECT_NAME"
    return 0
  fi
  local redis_id
  redis_id="$(docker ps -q --filter "label=com.docker.compose.service=redis" | head -n1)"
  if [ -z "$redis_id" ]; then
    return 1
  fi
  docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$redis_id"
}

PROJECT="${COMPOSE_PROJECT_NAME:-}"
if [ -z "$PROJECT" ]; then
  PROJECT="$(discover_project || true)"
fi
if [ -z "$PROJECT" ]; then
  fail "no se pudo detectar el proyecto Compose (define COMPOSE_PROJECT_NAME)"
fi
echo "[chaos] proyecto Compose: $PROJECT"

# Identifica los contenedores por label del proyecto detectado.
container_for_service() {
  local service="$1"
  docker ps -aq \
    --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=$service" | head -n1
}

REDIS_CTR="$(container_for_service redis)"
if [ -z "$REDIS_CTR" ]; then
  fail "no se encontró el contenedor de redis en el proyecto $PROJECT"
fi
REDIS_NAME="$(docker inspect -f '{{.Name}}' "$REDIS_CTR" | sed 's#^/##')"
echo "[chaos] redis: $REDIS_NAME"

SERVICES=(svc-productos svc-ordenes svc-stock svc-obs)
declare -A BASELINE_RESTARTS=()
for svc in "${SERVICES[@]}"; do
  ctr="$(container_for_service "$svc")"
  [ -n "$ctr" ] || fail "servicio $svc no está corriendo (proyecto $PROJECT)"
  status="$(docker inspect -f '{{.State.Status}}' "$ctr")"
  [ "$status" = "running" ] || fail "$svc no está running antes del caos (estado: $status)"
  BASELINE_RESTARTS["$svc"]="$(docker inspect -f '{{.RestartCount}}' "$ctr")"
done

REDIS_STOPPED="false"
restore_redis() {
  local code=$?
  if [ "$REDIS_STOPPED" = "true" ] && [ -n "${REDIS_CTR:-}" ]; then
    echo "[chaos] restaurando Redis ($REDIS_NAME)..."
    docker start "$REDIS_CTR" >/dev/null 2>&1 || true
    REDIS_STOPPED="false"
  fi
  if [ "$code" -ne 0 ]; then
    echo "[chaos] salida con error; Redis restaurado por el trap"
  fi
}
trap restore_redis EXIT

echo "[chaos] sanity: /health/ready"
READY_CODE="$(http_code "$API/health/ready")"
[ "$READY_CODE" = "200" ] || fail "/health/ready devolvió $READY_CODE antes del caos (esperado 200)"

echo "[chaos] deteniendo Redis..."
docker stop -t 10 "$REDIS_CTR" >/dev/null
REDIS_STOPPED="true"

# Los servicios deben sobrevivir: procesos Up y sin reinicios nuevos.
echo "[chaos] verificando que los servicios siguen Up sin reiniciar..."
sleep 5
for svc in "${SERVICES[@]}"; do
  ctr="$(container_for_service "$svc")"
  [ -n "$ctr" ] || fail "$svc desapareció con Redis caído"
  status="$(docker inspect -f '{{.State.Status}}' "$ctr")"
  restarts="$(docker inspect -f '{{.RestartCount}}' "$ctr")"
  if [ "$status" != "running" ]; then
    fail "$svc no sigue Up con Redis caído (estado: $status) — ¿crash por EventEmitter?"
  fi
  if [ "$restarts" -ne "${BASELINE_RESTARTS[$svc]}" ]; then
    fail "$svc reinició con Redis caído (restarts: ${BASELINE_RESTARTS[$svc]} → $restarts)"
  fi
  echo "  ✓ $svc Up (restarts=$restarts)"
done

# Readiness debe fallar cerrado mientras Redis está caído.
echo "[chaos] esperando /health/ready = 503 con Redis caído..."
READY_CODE="000"
for _ in $(seq 1 30); do
  READY_CODE="$(http_code "$API/health/ready")"
  if [ "$READY_CODE" = "503" ]; then break; fi
  sleep 1
done
if [ "$READY_CODE" != "503" ]; then
  fail "/health/ready devolvió $READY_CODE con Redis caído (esperado 503)"
fi
echo "  ✓ /health/ready 503"

# La liveness (proceso vivo) no debe depender de Redis.
LIVE_CODE="$(http_code "$API/health")"
if [ "$LIVE_CODE" != "503" ] && [ "$LIVE_CODE" != "200" ]; then
  fail "/health devolvió $LIVE_CODE con Redis caído (esperado 200/503 degradado, no 502)"
fi

echo "[chaos] reiniciando Redis..."
docker start "$REDIS_CTR" >/dev/null
REDIS_STOPPED="false"

READY_CODE="000"
for _ in $(seq 1 60); do
  READY_CODE="$(http_code "$API/health/ready")"
  if [ "$READY_CODE" = "200" ]; then break; fi
  sleep 1
done
if [ "$READY_CODE" != "200" ]; then
  fail "/health/ready no se recuperó tras reiniciar Redis (último: $READY_CODE)"
fi
echo "  ✓ /health/ready 200 tras restaurar Redis"

# Un evento de dominio debe volver a fluir: producto.creado → outbox → Redis →
# consumer de svc-obs (visible en /api/v1/obs/events).
SKU="CHAOS-REDIS-$(date +%s)"
echo "[chaos] creando producto $SKU para comprobar el flujo de eventos..."
PRODUCTO_RESP="$(curl_api -sS -X POST "$API/api/v1/productos" \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: $API_KEY" \
  -d "{\"sku\":\"$SKU\",\"nombre\":\"Producto Chaos Redis\",\"precio\":7.5,\"unidad\":\"pza\"}")"
PRODUCTO_ID="$(printf '%s' "$PRODUCTO_RESP" | jq -r '.data.id // .id // empty')"
if [ -z "$PRODUCTO_ID" ] || [ "$PRODUCTO_ID" = "null" ]; then
  printf '%s\n' "$PRODUCTO_RESP"
  fail "no se pudo crear el producto de comprobación"
fi
echo "  producto: $PRODUCTO_ID"

EVENT_SEEN="false"
for _ in $(seq 1 30); do
  RESP="$(curl_api -sS -H "X-Api-Key: $API_KEY" \
    "$API/api/v1/obs/events?eventName=producto.creado&pageSize=100" || true)"
  if printf '%s' "$RESP" | jq -e --arg id "$PRODUCTO_ID" \
    '[.data[] | select(.payload.producto.id == $id)] | length > 0' >/dev/null 2>&1; then
    EVENT_SEEN="true"
    break
  fi
  sleep 1
done
if [ "$EVENT_SEEN" != "true" ]; then
  fail "producto.creado no llegó a svc-obs tras restaurar Redis (event flow roto)"
fi
echo "  ✓ producto.creado fluyó hasta svc-obs"

echo "[chaos] ✓ PASS — Redis caído sin crash, readiness 503 y recuperación completa"
