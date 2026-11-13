#!/usr/bin/env bash
set -euo pipefail

# Restore PITR — pg_restore
# Uso: ./scripts/restore.sh <backup_dir>
# CUIDADO: borra y restaura DBs. Requiere los servicios de aplicación PARADOS
# (nginx/svc-* y workers) para evitar conexiones activas durante el restore.

if [ -z "${1:-}" ]; then
  echo "Uso: $0 <backup_dir>" >&2
  exit 1
fi
BACKUP_DIR="$1"

SERVICES=(productos ordenes stock obs)

db_name() {
  case "$1" in
    productos) echo "${PRODUCTOS_DB_NAME:-productos_db}" ;;
    ordenes) echo "${ORDENES_DB_NAME:-ordenes_db}" ;;
    stock) echo "${STOCK_DB_NAME:-stock_db}" ;;
    obs) echo "${OBS_DB_NAME:-obs_db}" ;;
  esac
}

db_user() {
  case "$1" in
    productos) echo "${PRODUCTOS_DB_USER:-productos_user}" ;;
    ordenes) echo "${ORDENES_DB_USER:-ordenes_user}" ;;
    stock) echo "${STOCK_DB_USER:-stock_user}" ;;
    obs) echo "${OBS_DB_USER:-obs_user}" ;;
  esac
}

db_pass() {
  case "$1" in
    productos) echo "${PRODUCTOS_DB_PASS:-productos_pass}" ;;
    ordenes) echo "${ORDENES_DB_PASS:-ordenes_pass}" ;;
    stock) echo "${STOCK_DB_PASS:-stock_pass}" ;;
    obs) echo "${OBS_DB_PASS:-obs_pass}" ;;
  esac
}

db_port() {
  case "$1" in
    productos) echo "5433" ;;
    ordenes) echo "5434" ;;
    stock) echo "5435" ;;
    obs) echo "5436" ;;
  esac
}

# Preflight: o están todos los dumps o no se toca ninguna DB.
for SVC in "${SERVICES[@]}"; do
  if [ ! -f "$BACKUP_DIR/${SVC}.dump" ]; then
    echo "[restore] ERROR: falta $BACKUP_DIR/${SVC}.dump; no se restaura nada." >&2
    exit 1
  fi
done

echo "[restore] ATENCIÓN: este comando usa pg_restore --clean --if-exists y borra objetos existentes."
echo "[restore] Debes parar antes los servicios de aplicación (svc-*, nginx, dashboard):"
echo "          docker compose stop nginx dashboard svc-productos svc-ordenes svc-stock svc-obs"
echo "[restore] Continúa en 3 segundos; pulsa Ctrl-C para abortar..."
sleep 3

for SVC in "${SERVICES[@]}"; do
  DB="$(db_name "$SVC")"
  USER="$(db_user "$SVC")"
  PASS="$(db_pass "$SVC")"
  PORT="$(db_port "$SVC")"
  DUMP="$BACKUP_DIR/${SVC}.dump"

  echo "[restore] $SVC ← $DUMP"
  if ! PGPASSWORD="$PASS" pg_restore -h 127.0.0.1 -p "$PORT" -U "$USER" -d "$DB" --clean --if-exists "$DUMP"; then
    if ! docker compose exec -T "postgres-${SVC}" pg_restore -U "$USER" -d "$DB" --clean --if-exists <"$DUMP"; then
      echo "[restore] ERROR: $SVC falló (¿Postgres levantado y servicios parados?)" >&2
      exit 1
    fi
  fi
done

echo "[restore] Hecho. Verifica con make ps y curl /health"
