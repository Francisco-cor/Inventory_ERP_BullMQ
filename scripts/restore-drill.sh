#!/usr/bin/env bash
set -euo pipefail

# Simulacro de restore sin tocar el stack real.
#
# Uso: ./scripts/restore-drill.sh <backup_dir>
#
# Para cada uno de los cuatro dumps:
#   1. valida el TOC con `pg_restore --list` (preflight de todos antes de nada);
#   2. arranca un Postgres efímero (postgres:16-alpine) con el usuario/base del
#      servicio;
#   3. restaura con `--single-transaction --exit-on-error --no-owner`;
#   4. verifica schema_migrations y los conteos de las tablas clave contra
#      manifest.tsv (si backup.sh lo generó).
#
# No publica puertos ni escribe en los volúmenes del stack: los contenedores
# son --rm y se eliminan al terminar, también si el script falla.
#
# Uso típico: bash scripts/backup.sh && bash scripts/restore-drill.sh ./backups/<ts>
# El target `make restore-drill` lo añadirá W2 (Makefile es suyo).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/db-targets.sh
source "$SCRIPT_DIR/lib/db-targets.sh"

if [ -z "${1:-}" ]; then
  echo "Uso: $0 <backup_dir>" >&2
  exit 1
fi
BACKUP_DIR="$1"
if [ ! -d "$BACKUP_DIR" ]; then
  echo "[drill] ERROR: $BACKUP_DIR no es un directorio" >&2
  exit 1
fi
# Docker bind mounts reject relative paths, and the documented invocation uses
# one (backups/<timestamp>). Canonicalize once so every mount is absolute.
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
command -v docker >/dev/null 2>&1 || {
  echo "[drill] ERROR: docker es obligatorio para el simulacro" >&2
  exit 1
}

POSTGRES_IMAGE="${POSTGRES_IMAGE:-postgres:16-alpine}"
MANIFEST="$BACKUP_DIR/manifest.tsv"
CONTAINERS=()

cleanup() {
  local name
  for name in "${CONTAINERS[@]}"; do
    docker rm -f "$name" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

fail() {
  echo "[drill] ERROR: $*" >&2
  exit 1
}

# ── 1. Preflight de los cuatro dumps ───────────────────────────────────────
echo "[drill] Preflight de los ${#ERP_SERVICES[@]} dumps..."
for svc in "${ERP_SERVICES[@]}"; do
  dump="$BACKUP_DIR/${svc}.dump"
  [ -s "$dump" ] || fail "falta $dump o está vacío"
  toc="$(docker run --rm -v "$dump:/tmp/drill.dump:ro" --entrypoint pg_restore \
    "$POSTGRES_IMAGE" --list /tmp/drill.dump)" ||
    fail "pg_restore --list falló para $dump"
  grep -q 'TABLE DATA' <<<"$toc" || fail "$dump no contiene TABLE DATA"
  grep -q 'TABLE DATA.* schema_migrations' <<<"$toc" ||
    fail "$dump no contiene la tabla schema_migrations"
  echo "  ✓ $svc"
done

# ── 2. Restore + verificación en Postgres efímeros ─────────────────────────
for svc in "${ERP_SERVICES[@]}"; do
  db="$(erp_db_name "$svc")"
  user="$(erp_db_user "$svc")"
  dump="$BACKUP_DIR/${svc}.dump"
  name="erp-restore-drill-${svc}-$$"
  CONTAINERS+=("$name")

  echo "[drill] $svc: arrancando $POSTGRES_IMAGE ($name)..."
  docker run -d --rm --name "$name" \
    -e POSTGRES_USER="$user" \
    -e POSTGRES_PASSWORD=drill-only \
    -e POSTGRES_DB="$db" \
    "$POSTGRES_IMAGE" >/dev/null

  # El entrypoint oficial levanta un servidor temporal durante initdb y luego
  # lo reinicia: `pg_isready` puede responder contra el temporal y el restore
  # chocaría con el shutdown ("the database system is shutting down"). La señal
  # fiable es la SEGUNDA línea "ready to accept connections" en el log.
  ready=0
  for _ in $(seq 1 60); do
    starts="$(docker logs "$name" 2>&1 | grep -c 'database system is ready to accept connections' || true)"
    if [ "$starts" -ge 2 ] &&
      docker exec "$name" psql -U "$user" -d "$db" -tAc "SELECT 1" >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 1
  done
  [ "$ready" -eq 1 ] || fail "$svc: el Postgres efímero no arrancó"

  docker cp "$dump" "$name:/tmp/drill.dump" >/dev/null
  echo "[drill] $svc: restaurando $dump..."
  docker exec "$name" pg_restore -U "$user" -d "$db" \
    --clean --if-exists --single-transaction --exit-on-error --no-owner --no-privileges \
    /tmp/drill.dump ||
    fail "$svc: pg_restore falló en el simulacro"

  migrations="$(docker exec "$name" psql -U "$user" -d "$db" -tAc "SELECT count(*) FROM schema_migrations")" ||
    fail "$svc: no se pudo leer schema_migrations tras el simulacro"
  migrations="$(tr -d '[:space:]' <<<"$migrations")"
  [[ "$migrations" =~ ^[0-9]+$ ]] || fail "$svc: respuesta inesperada de schema_migrations"
  [ "$migrations" -ge 1 ] || fail "$svc: schema_migrations quedó vacía"

  for table in $(erp_db_tables "$svc"); do
    rows="$(docker exec "$name" psql -U "$user" -d "$db" -tAc "SELECT count(*) FROM ${table}")" ||
      fail "$svc: la tabla $table no existe tras el simulacro"
    rows="$(tr -d '[:space:]' <<<"$rows")"
    [[ "$rows" =~ ^[0-9]+$ ]] || fail "$svc.$table: conteo inesperado '$rows'"

    if [ -f "$MANIFEST" ]; then
      expected="$(awk -F'\t' -v s="$svc" -v t="$table" '$1 == s && $2 == t { print $3; exit }' "$MANIFEST")"
      if [ -n "$expected" ] && [ "$expected" != "$rows" ]; then
        fail "$svc.$table: el backup declara $expected filas y el simulacro restauró $rows"
      fi
    fi
    printf '  ✓ %-9s %-20s %s filas\n' "$svc" "$table" "$rows"
  done

  echo "[drill] $svc: OK"
done

echo "[drill] PASS: los cuatro dumps restauran en Postgres efímero${MANIFEST:+ y los conteos cuadran}"
