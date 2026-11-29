#!/usr/bin/env bash
set -euo pipefail
umask 077

# Backup de las cuatro bases — pg_dump custom + verificación de contenido.
#
# Uso: ./scripts/backup.sh [out_dir]
# Requiere: stack levantado (o pg_dump/psql locales) y pg_restore para verificar.
#
# Además de validar la estructura con `pg_restore --list`, el backup se
# considera bueno solo si:
#   - el TOC contiene TABLE DATA para cada tabla clave del servicio;
#   - se pueden leer los conteos reales de esas tablas (manifest.tsv);
#   - queda un SHA256 de cada dump (SHA256SUMS).
# `restore.sh` compara los conteos restaurados con manifest.tsv y
# `restore-drill.sh` reutiliza ambos ficheros contra un Postgres efímero.
#
# El PITR/WAL/offsite sigue siendo deuda conocida: esto es un pg_dump lógico.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/db-targets.sh
source "$SCRIPT_DIR/lib/db-targets.sh"

OUT_DIR="${1:-./backups/$(date +%Y%m%d_%H%M%S)}"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

COMPOSE=(docker compose)
PG_DUMP_LOCAL=0
PG_RESTORE_LOCAL=0
PSQL_LOCAL=0
command -v pg_dump >/dev/null 2>&1 && PG_DUMP_LOCAL=1
command -v pg_restore >/dev/null 2>&1 && PG_RESTORE_LOCAL=1
command -v psql >/dev/null 2>&1 && PSQL_LOCAL=1

fail() {
  echo "[backup] ERROR: $*" >&2
  exit 1
}

if [ "$PG_DUMP_LOCAL" -eq 0 ] && ! command -v docker >/dev/null 2>&1; then
  fail "pg_dump no está instalado y docker no está disponible"
fi

dump_toc() {
  local svc="$1" file="$2"
  if [ "$PG_RESTORE_LOCAL" -eq 1 ]; then
    pg_restore --list "$file"
  else
    "${COMPOSE[@]}" exec -T "postgres-${svc}" pg_restore --list <"$file"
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

# Valida estructura y contenido (TABLE DATA de cada tabla esperada) sin
# restaurar: un TOC correcto pero sin datos no sirve como backup.
verify_dump() {
  local svc="$1" dump="$2" toc=""
  [ -s "$dump" ] || fail "$svc produjo un dump vacío ($dump)"
  toc="$(dump_toc "$svc" "$dump")" || fail "no se pudo leer el TOC de $dump"
  grep -q 'TABLE DATA' <<<"$toc" || fail "$svc: el dump no contiene datos de tablas ($dump)"
  for table in $(erp_db_tables "$svc"); do
    grep -q "TABLE DATA.* ${table} " <<<"$toc" ||
      fail "$svc: el dump no contiene TABLE DATA de $table ($dump)"
  done
  echo "[backup] ✓ $svc verificado (TOC + datos de $(erp_db_tables "$svc" | wc -w) tablas)"
}

MANIFEST="$OUT_DIR/manifest.tsv"
: >"$MANIFEST"
printf '# service\ttable\trows\n' >>"$MANIFEST"

echo "[backup] Destino: $OUT_DIR"

for svc in "${ERP_SERVICES[@]}"; do
  db="$(erp_db_name "$svc")"
  user="$(erp_db_user "$svc")"
  pass="$(erp_db_pass "$svc")"
  port="$(erp_db_port "$svc")"
  dump="$OUT_DIR/${svc}.dump"

  echo "[backup] $svc ($db)..."
  if [ "$PG_DUMP_LOCAL" -eq 1 ]; then
    if ! PGPASSWORD="$pass" pg_dump -h 127.0.0.1 -p "$port" -U "$user" -d "$db" -Fc -f "$dump"; then
      rm -f "$dump"
      echo "[backup] pg_dump local falló para $svc; probando dentro del contenedor..." >&2
    fi
  fi
  if [ ! -s "$dump" ]; then
    "${COMPOSE[@]}" exec -T "postgres-${svc}" pg_dump -U "$user" -d "$db" -Fc >"$dump" ||
      fail "$svc falló (¿stack levantado y credenciales correctas?)"
  fi

  verify_dump "$svc" "$dump"

  # Conteos reales por tabla: son el contrato que restore.sh verifica después.
  for table in $(erp_db_tables "$svc"); do
    rows="$(query_count "$svc" "$user" "$db" "$pass" "$port" "SELECT count(*) FROM ${table}")" ||
      fail "$svc: no se pudo contar $table; el backup no sería verificable"
    [[ "$rows" =~ ^[0-9]+$ ]] || fail "$svc.$table: conteo inesperado '$rows'"
    printf '%s\t%s\t%s\n' "$svc" "$table" "$rows" >>"$MANIFEST"
  done

  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$dump" >>"$OUT_DIR/SHA256SUMS"
  else
    shasum -a 256 "$dump" >>"$OUT_DIR/SHA256SUMS"
  fi
done

chmod 600 "$OUT_DIR"/*.dump "$MANIFEST" "$OUT_DIR/SHA256SUMS" 2>/dev/null || true

echo "[backup] Listo."
echo "[backup]   manifest: $MANIFEST (conteos para restore.sh)"
echo "[backup]   hashes:   $OUT_DIR/SHA256SUMS"
echo "[backup] Simulacro sin tocar el stack: bash scripts/restore-drill.sh $OUT_DIR"
echo "[backup] PITR/WAL/offsite sigue siendo deuda conocida (ver docs/runbook.md)."
ls -lh "$OUT_DIR"
