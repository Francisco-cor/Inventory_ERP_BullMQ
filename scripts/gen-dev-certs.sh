#!/usr/bin/env bash
# Genera una CA local y un certificado de servidor para nginx.
# Solo para desarrollo/E2E: en producción monte certificados reales en
# /etc/nginx/certs (server.crt/server.key) y no use esta CA.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${CERT_DIR:-$ROOT/nginx/certs}"
FORCE="${1:-}"

mkdir -p "$OUT"

if [[ "$FORCE" != "--force" ]] &&
  [[ -s "$OUT/ca.crt" ]] &&
  [[ -s "$OUT/server.crt" ]] &&
  [[ -s "$OUT/server.key" ]] &&
  openssl x509 -checkend 86400 -noout -in "$OUT/server.crt" >/dev/null 2>&1; then
  echo "Certificados válidos en $OUT (use --force para regenerar)"
  exit 0
fi

OPENSSL_BIN="${OPENSSL_BIN:-openssl}"
command -v "$OPENSSL_BIN" >/dev/null 2>&1 || {
  echo "openssl no está instalado" >&2
  exit 1
}

echo "Generando CA y certificado de servidor en $OUT"
"$OPENSSL_BIN" genrsa -out "$OUT/ca.key" 4096 >/dev/null 2>&1
"$OPENSSL_BIN" req -x509 -new -nodes -key "$OUT/ca.key" -sha256 -days 825 \
  -subj "/CN=Inventory ERP Local Dev CA/O=Inventory ERP" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$OUT/ca.crt"

"$OPENSSL_BIN" genrsa -out "$OUT/server.key" 2048 >/dev/null 2>&1
"$OPENSSL_BIN" req -new -key "$OUT/server.key" \
  -subj "/CN=localhost/O=Inventory ERP" \
  -out "$OUT/server.csr"

cat >"$OUT/server.ext" <<'EOF'
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,DNS:nginx,IP:127.0.0.1,IP:::1
EOF

"$OPENSSL_BIN" x509 -req -in "$OUT/server.csr" -CA "$OUT/ca.crt" -CAkey "$OUT/ca.key" \
  -CAcreateserial -out "$OUT/server.crt" -days 825 -sha256 -extfile "$OUT/server.ext" \
  >/dev/null 2>&1

rm -f "$OUT/server.csr" "$OUT/server.ext" "$OUT/ca.srl"
chmod 600 "$OUT/ca.key" "$OUT/server.key"

echo "Listo:"
echo "  CA:     $OUT/ca.crt"
echo "  Cert:   $OUT/server.crt"
echo "  Clave:  $OUT/server.key"
echo "Confíe en la CA solo en su máquina, p. ej.:"
echo "  export NODE_EXTRA_CA_CERTS=$OUT/ca.crt"
