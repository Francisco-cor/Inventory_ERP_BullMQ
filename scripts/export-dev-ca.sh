#!/usr/bin/env bash
# Exporta la CA generada por el servicio `certgen` para que el E2E pueda
# verificar TLS. Es una CA local de desarrollo, no un secreto de producción.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${CERT_DIR:-$ROOT/nginx/certs}"
mkdir -p "$OUT"

docker compose -f "$ROOT/docker-compose.yml" run --rm --no-deps \
  --entrypoint cat certgen /certs/ca.crt >"$OUT/ca.crt"

echo "CA exportada en $OUT/ca.crt"
