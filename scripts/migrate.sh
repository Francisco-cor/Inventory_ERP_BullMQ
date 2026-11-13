#!/usr/bin/env bash
set -euo pipefail

# Aplica migraciones (o valida checksums) en cada servicio con su DATABASE_URL.
# Uso: ./scripts/migrate.sh [up|validate]

COMMAND="${1:-up}"
if [ "$COMMAND" != "up" ] && [ "$COMMAND" != "validate" ]; then
  echo "Uso: $0 [up|validate]" >&2
  exit 2
fi

migrate_service() {
  local workspace="$1" url="$2"
  echo "[migrate] $workspace ($COMMAND)"
  DATABASE_URL="$url" npm run migrate --workspace="$workspace" -- "$COMMAND"
}

migrate_service "@erp/svc-productos" \
  "${PRODUCTOS_DATABASE_URL:-postgres://productos_user:productos_pass@127.0.0.1:5433/productos_db}"
migrate_service "@erp/svc-ordenes" \
  "${ORDENES_DATABASE_URL:-postgres://ordenes_user:ordenes_pass@127.0.0.1:5434/ordenes_db}"
migrate_service "@erp/svc-stock" \
  "${STOCK_DATABASE_URL:-postgres://stock_user:stock_pass@127.0.0.1:5435/stock_db}"
migrate_service "@erp/svc-obs" \
  "${OBS_DATABASE_URL:-postgres://obs_user:obs_pass@127.0.0.1:5436/obs_db}"
