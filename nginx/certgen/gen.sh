#!/bin/sh
# Certificado autofirmado para el Compose local. NO usar en producción:
# monte certificados reales en /etc/nginx/certs.
set -eu

OUT="${CERT_DIR:-/certs}"
mkdir -p "$OUT"

if [ -s "$OUT/ca.crt" ] && [ -s "$OUT/server.crt" ] && [ -s "$OUT/server.key" ] &&
  openssl x509 -checkend 86400 -noout -in "$OUT/server.crt" >/dev/null 2>&1; then
  echo "[certgen] certificados válidos en $OUT"
  exit 0
fi

echo "[certgen] generando CA y certificado de servidor en $OUT"
openssl genrsa -out "$OUT/ca.key" 4096 >/dev/null 2>&1
openssl req -x509 -new -nodes -key "$OUT/ca.key" -sha256 -days 825 \
  -subj "/CN=Inventory ERP Local Dev CA/O=Inventory ERP" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$OUT/ca.crt"

openssl genrsa -out "$OUT/server.key" 2048 >/dev/null 2>&1
openssl req -new -key "$OUT/server.key" \
  -subj "/CN=localhost/O=Inventory ERP" \
  -out "$OUT/server.csr"

cat >"$OUT/server.ext" <<'EOF'
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,DNS:nginx,IP:127.0.0.1,IP:::1
EOF

openssl x509 -req -in "$OUT/server.csr" -CA "$OUT/ca.crt" -CAkey "$OUT/ca.key" \
  -CAcreateserial -out "$OUT/server.crt" -days 825 -sha256 -extfile "$OUT/server.ext" \
  >/dev/null 2>&1

rm -f "$OUT/server.csr" "$OUT/server.ext" "$OUT/ca.srl"
chmod 600 "$OUT/ca.key" "$OUT/server.key"
echo "[certgen] listo"
