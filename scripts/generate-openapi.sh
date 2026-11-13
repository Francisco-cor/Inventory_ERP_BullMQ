#!/usr/bin/env bash
set -euo pipefail

# Genera specs OpenAPI desde los servicios en ejecución.
# Requiere stack levantado (make up / make dev) y ADMIN_API_KEY si Swagger está protegido.
# Uso: ADMIN_API_KEY=... npm run openapi:generate

OUT_DIR="openapi"
mkdir -p "$OUT_DIR"

SERVICES="productos:3001 ordenes:3002 stock:3003"
AUTH_HEADER=()
if [ -n "${ADMIN_API_KEY:-}" ]; then
  AUTH_HEADER=(-H "X-Api-Key: ${ADMIN_API_KEY}")
fi

generated=0
failed=0

echo "[openapi] Generando specs desde servicios locales..."

for SVC in $SERVICES; do
  NAME="${SVC%%:*}"
  PORT="${SVC##*:}"
  URL="http://127.0.0.1:${PORT}/docs/json"
  OUT="$OUT_DIR/${NAME}.json"
  echo "  → $NAME ($URL) → $OUT"
  rm -f "$OUT"
  if curl -sf "${AUTH_HEADER[@]}" "$URL" -o "$OUT"; then
    echo "    ✓ $NAME"
    generated=$((generated + 1))
  else
    echo "    ✗ $NAME no disponible (¿stack levantado y ADMIN_API_KEY correcta?)" >&2
    rm -f "$OUT"
    failed=$((failed + 1))
  fi
done

# También via nginx
for SVC in $SERVICES; do
  NAME="${SVC%%:*}"
  URL="http://127.0.0.1/${NAME}/docs/json"
  OUT="$OUT_DIR/${NAME}-via-nginx.json"
  rm -f "$OUT"
  if curl -sf "${AUTH_HEADER[@]}" "$URL" -o "$OUT"; then
    generated=$((generated + 1))
  else
    echo "  ✗ $NAME via nginx no disponible" >&2
    rm -f "$OUT"
    failed=$((failed + 1))
  fi
done

if [ "$generated" -eq 0 ]; then
  echo "[openapi] ERROR: no se generó ningún spec. ¿Está el stack levantado?" >&2
  exit 1
fi

echo "[openapi] ${generated} specs generados en $OUT_DIR/ (${failed} fallos)"
if command -v npx >/dev/null 2>&1; then
  echo "[openapi] Para generar cliente TypeScript:"
  echo "  npx openapi-typescript $OUT_DIR/productos.json -o openapi/productos.ts"
fi
