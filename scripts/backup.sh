#!/usr/bin/env bash
set -euo pipefail

# Backup PITR — pg_dump + verificación pg_restore --list
# Uso: ./scripts/backup.sh [out_dir]
# Requiere: stack levantado (o pg_dump local) y pg_restore para verificar.

OUT_DIR="${1:-./backups/$(date +%Y%m%d_%H%M%S)}"
mkdir -p "$OUT_DIR"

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

verify_dump() {
  local svc="$1" dump="$2"
  if [ ! -s "$dump" ]; then
    echo "[backup] ERROR: $svc produjo un dump vacío ($dump)" >&2
    exit 1
  fi
  if command -v pg_restore >/dev/null 2>&1; then
    pg_restore --list "$dump" >/dev/null
  elif docker compose exec -T "postgres-${svc}" pg_restore --list <"$dump" >/dev/null 2>&1; then
    : # verificado dentro del contenedor
  else
    echo "[backup] ERROR: no se pudo verificar $dump con pg_restore --list" >&2
    exit 1
  fi
  echo "[backup] ✓ $svc verificado (pg_restore --list)"
}

echo "[backup] Destino: $OUT_DIR"

for SVC in "${SERVICES[@]}"; do
  DB="$(db_name "$SVC")"
  USER="$(db_user "$SVC")"
  PASS="$(db_pass "$SVC")"
  PORT="$(db_port "$SVC")"
  DUMP="$OUT_DIR/${SVC}.dump"

  echo "[backup] $SVC ($DB)..."
  if ! PGPASSWORD="$PASS" pg_dump -h 127.0.0.1 -p "$PORT" -U "$USER" -d "$DB" -Fc -f "$DUMP"; then
    rm -f "$DUMP"
    if ! docker compose exec -T "postgres-${SVC}" pg_dump -U "$USER" -d "$DB" -Fc >"$DUMP"; then
      echo "[backup] ERROR: $SVC falló (¿stack levantado y credenciales correctas?)" >&2
      exit 1
    fi
  fi
  verify_dump "$SVC" "$DUMP"
done

echo "[backup] Listo. Para PITR, archiva WAL con archive_command en postgresql.conf"
echo "[backup] Ver docs/runbook.md#8-backup-y-restore-pitr"
ls -lh "$OUT_DIR"
