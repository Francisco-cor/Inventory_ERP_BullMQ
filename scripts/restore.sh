#!/usr/bin/env bash
set -euo pipefail

# Restore transaccional de los cuatro dumps — pg_restore
#
# Uso: ./scripts/restore.sh <backup_dir>
#
# CUIDADO: borra y restaura las bases. Requiere los servicios de aplicación
# PARADOS (nginx, dashboard, svc-*) para evitar conexiones activas durante los
# DROP del restore; Postgres y Redis pueden seguir levantados.
#
# Garantías:
#   1. Preflight: los CUATRO dumps se validan con `pg_restore --list` antes de
#      tocar ninguna base. Si uno falta o está corrupto, no se restaura nada.
#   2. Cada base se restaura en UNA transacción (`--single-transaction`, que
#      implica `--exit-on-error`): un fallo deja esa base como estaba, sin
#      objetos a medio borrar.
#   3. Verificación post-restore: `schema_migrations` tiene filas y las tablas
#      clave de cada servicio responden. Si backup.sh dejó `manifest.tsv`, los
#      conteos restaurados deben coincidir exactamente con los del backup.
#
# La guía operativa completa vive en docs/runbook.md (W5). Este script es
# deliberadamente autocontenido; `scripts/restore-drill.sh` valida los mismos
# dumps contra un Postgres efímero sin tocar el stack real.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/db-targets.sh
source "$SCRIPT_DIR/lib/db-targets.sh"

if [ -z "${1:-}" ]; then
  echo "Uso: $0 <backup_dir>" >&2
  exit 1
fi
BACKUP_DIR="$1"

if [ ! -d "$BACKUP_DIR" ]; then
  echo "[restore] ERROR: $BACKUP_DIR no es un directorio" >&2
  exit 1
fi

COMPOSE=(docker compose)
PG_RESTORE_LOCAL=0
PSQL_LOCAL=0
command -v pg_restore >/dev/null 2>&1 && PG_RESTORE_LOCAL=1
command -v psql >/dev/null 2>&1 && PSQL_LOCAL=1

fail() {
  echo "[restore] ERROR: $*" >&2
  exit 1
}

if [ "$PG_RESTORE_LOCAL" -eq 0 ] && ! command -v docker >/dev/null 2>&1; then
  fail "pg_restore no está instalado y docker no está disponible"
fi
if [ "$PSQL_LOCAL" -eq 0 ] && ! command -v docker >/dev/null 2>&1; then
  fail "psql no está instalado y docker no está disponible"
fi

# ── Comandos: host si está instalado, si no el contenedor de cada Postgres ──
dump_toc() {
  local svc="$1" file="$2"
  if [ "$PG_RESTORE_LOCAL" -eq 1 ]; then
    pg_restore --list "$file"
  else
    "${COMPOSE[@]}" exec -T "postgres-${svc}" pg_restore --list <"$file"
  fi
}

restore_dump() {
  local svc="$1" user="$2" db="$3" pass="$4" port="$5" file="$6"
  if [ "$PG_RESTORE_LOCAL" -eq 1 ]; then
    PGPASSWORD="$pass" pg_restore -h 127.0.0.1 -p "$port" -U "$user" -d "$db" \
      --clean --if-exists --single-transaction --exit-on-error "$file"
  else
    "${COMPOSE[@]}" exec -T "postgres-${svc}" pg_restore -U "$user" -d "$db" \
      --clean --if-exists --single-transaction --exit-on-error <"$file"
  fi
}

query_count() {
  local svc="$1" user="$2" db="$3" pass="$4" port="$5" sql="$6"
  if [ "$PSQL_LOCAL" -eq 1 ]; then
    PGPASSWORD="$pass" psql -h 127.0.0.1 -p "$port" -U "$user" -d "$db" -tAc "$sql"
  else
    "${COMPOSE[@]}" exec -T "postgres-${svc}" psql -U "$user" -d "$db" -tAc "$sql"
  fi
}

# ── 0. Los servicios de aplicación deben estar parados ──────────────────────
if command -v docker >/dev/null 2>&1; then
  running="$("${COMPOSE[@]}" ps --services --status running 2>/dev/null || true)"
  for svc in nginx dashboard svc-productos svc-ordenes svc-stock svc-obs svc-auth; do
    if printf '%s\n' "$running" | grep -qx "$svc"; then
      fail "$svc sigue corriendo. Páralo antes de restaurar:
  docker compose stop nginx dashboard svc-productos svc-ordenes svc-stock svc-obs svc-auth"
    fi
  done
fi

# ── 1. Preflight de los cuatro dumps ANTES de tocar ninguna base ────────────
echo "[restore] Preflight: validando los ${#ERP_SERVICES[@]} dumps con pg_restore --list..."
for svc in "${ERP_SERVICES[@]}"; do
  dump="$BACKUP_DIR/${svc}.dump"
  [ -s "$dump" ] || fail "falta $dump o está vacío; no se restaura nada"
  toc="$(dump_toc "$svc" "$dump")" || fail "pg_restore --list falló para $dump (¿dump corrupto?)"
  grep -q 'TABLE DATA' <<<"$toc" || fail "$dump no contiene TABLE DATA (backup vacío)"
  grep -q 'TABLE DATA.* schema_migrations' <<<"$toc" ||
    fail "$dump no contiene la tabla schema_migrations"
  echo "  ✓ $svc"
done

echo "[restore] ATENCIÓN: pg_restore --clean --if-exists borra los objetos actuales."
echo "[restore] Los servicios de aplicación deben estar parados. Continúa en 3 s (Ctrl-C aborta)..."
sleep 3

# ── 2. Restore atómico por base ─────────────────────────────────────────────
for svc in "${ERP_SERVICES[@]}"; do
  db="$(erp_db_name "$svc")"
  user="$(erp_db_user "$svc")"
  pass="$(erp_db_pass "$svc")"
  port="$(erp_db_port "$svc")"
  dump="$BACKUP_DIR/${svc}.dump"

  echo "[restore] $svc ← $dump"
  restore_dump "$svc" "$user" "$db" "$pass" "$port" "$dump" ||
    fail "$svc falló; --single-transaction dejó esa base intacta (las anteriores ya se restauraron)"
done

# ── 3. Verificación post-restore ────────────────────────────────────────────
MANIFEST="$BACKUP_DIR/manifest.tsv"
if [ -f "$MANIFEST" ]; then
  echo "[restore] Verificando schema_migrations y conteos contra $MANIFEST..."
else
  echo "[restore] Verificando schema_migrations y conteos (sin manifest.tsv no hay comparación)..."
fi

for svc in "${ERP_SERVICES[@]}"; do
  db="$(erp_db_name "$svc")"
  user="$(erp_db_user "$svc")"
  pass="$(erp_db_pass "$svc")"
  port="$(erp_db_port "$svc")"

  migrations="$(query_count "$svc" "$user" "$db" "$pass" "$port" "SELECT count(*) FROM schema_migrations")" ||
    fail "$svc: no se pudo consultar schema_migrations tras el restore"
  [[ "$migrations" =~ ^[0-9]+$ ]] || fail "$svc: respuesta inesperada de schema_migrations: '$migrations'"
  [ "$migrations" -ge 1 ] || fail "$svc: schema_migrations quedó vacía"

  for table in $(erp_db_tables "$svc"); do
    count="$(query_count "$svc" "$user" "$db" "$pass" "$port" "SELECT count(*) FROM ${table}")" ||
      fail "$svc: la tabla $table no existe o no se puede consultar tras el restore"
    [[ "$count" =~ ^[0-9]+$ ]] || fail "$svc.$table: conteo inesperado: '$count'"

    if [ -f "$MANIFEST" ]; then
      expected="$(awk -F'\t' -v s="$svc" -v t="$table" '$1 == s && $2 == t { print $3; exit }' "$MANIFEST")"
      if [ -n "$expected" ] && [ "$expected" != "$count" ]; then
        fail "$svc.$table: el backup tenía $expected filas y tras restaurar hay $count"
      fi
    fi
    printf '  ✓ %-9s %-20s %s filas\n' "$svc" "$table" "$count"
  done
done

echo "[restore] Hecho. Vuelve a levantar el stack y comprueba salud:"
echo "  docker compose up -d && curl -kfsS https://localhost/health/ready"
