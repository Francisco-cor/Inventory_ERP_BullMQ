#!/usr/bin/env bash
# Build and start the core stack, seed deterministic data, and create one order.
#
# Usage: ./scripts/demo.sh  or  make demo
#
# The script is safe to rerun. It reuses the same Idempotency-Key for the demo
# order and the seed scripts use fixed primary keys. It does not modify .env.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Compose reads .env, so the URL must honor a port set there too, not only in
# the environment. Shell variables keep precedence over .env (Compose rule).
env_value() {
  local key="$1"
  [[ -f .env ]] || return 0
  grep -E "^[[:space:]]*${key}=" .env 2>/dev/null |
    head -n 1 |
    cut -d= -f2- |
    sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

is_port() {
  [[ "$1" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535))
}

HTTP_PORT="${ERP_HTTP_PORT:-$(env_value ERP_HTTP_PORT)}"
HTTP_PORT="${HTTP_PORT:-80}"
HTTPS_PORT="${ERP_HTTPS_PORT:-$(env_value ERP_HTTPS_PORT)}"
HTTPS_PORT="${HTTPS_PORT:-443}"
if ! is_port "$HTTP_PORT" || ! is_port "$HTTPS_PORT"; then
  printf '[demo] ERROR: invalid published ports (ERP_HTTP_PORT=%s, ERP_HTTPS_PORT=%s); use 1-65535.\n' \
    "$HTTP_PORT" "$HTTPS_PORT" >&2
  exit 1
fi

BASE_URL="https://localhost:${HTTPS_PORT}"
DEMO_ORDER_KEY="demo-order-0001"
DEMO_PRODUCT_ID="11111111-1111-4111-8111-111111111001"
DEMO_SKU="SKU-SEED-001"
DEMO_PRICE="89.99"
DEMO_PASSWORD=""
GENERATED_AUTH="0"
tmp_response="$(mktemp)"

cleanup() {
  rm -f "$tmp_response"
}
trap cleanup EXIT

log() {
  printf '[demo] %s\n' "$*"
}

die() {
  printf '[demo] ERROR: %s\n' "$*" >&2
  printf '[demo] Run make doctor, or read docs/deployment.md for the port, TLS, and secret checks.\n' >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || die "docker is not installed"
docker info >/dev/null 2>&1 || die "the Docker daemon is not reachable; start Docker and retry"
docker compose version >/dev/null 2>&1 || die "docker compose (v2) is not available"
command -v node >/dev/null 2>&1 || die "node is not installed"
command -v curl >/dev/null 2>&1 || die "curl is not installed"

[[ -d node_modules ]] ||
  die "node_modules is missing. Run npm ci at the repository root before make demo."

if [[ ! -f .env ]]; then
  cp .env.example .env
  log "Created .env from .env.example. The values are development-only."
fi

# The base stack runs the data services with NODE_ENV=production, so these are
# required by the environment validator even for a local demo.
grep -Eq '^ADMIN_API_KEY=.+' .env || grep -Eq '^API_KEYS=.+' .env ||
  die "Set ADMIN_API_KEY or API_KEYS in .env (see .env.example)."
grep -Eq '^JWT_SECRET=.+' .env ||
  die "Set JWT_SECRET in .env (see .env.example)."

# A dashboard user is optional for the API flow, but the demo promises a usable
# dashboard. Generate one only when the operator has not configured AUTH_USERS.
if [[ -n "${AUTH_USERS:-}" ]] || grep -Eq '^AUTH_USERS=.+' .env; then
  log "Using the AUTH_USERS value from your environment or .env."
else
  DEMO_PASSWORD="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(9).toString("base64url"))')"
  AUTH_USERS="$(
    node -e '
      const { randomBytes, scryptSync } = require("node:crypto");
      const password = process.argv[1];
      const salt = randomBytes(16);
      const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
      const passwordHash = ["scrypt", 16384, 8, 1, salt.toString("base64url"), hash.toString("base64url")].join("$");
      process.stdout.write(JSON.stringify([{ username: "demo", role: "admin", passwordHash }]));
    ' "$DEMO_PASSWORD"
  )"
  export AUTH_USERS
  GENERATED_AUTH="1"
  log "Generated a local dashboard user for this run. AUTH_USERS is not written to .env."
fi

log "Starting the base stack (PostgreSQL, Redis, services, dashboard, nginx)..."
log "Published edge ports: HTTP ${HTTP_PORT}, HTTPS ${HTTPS_PORT}."
if ! docker compose up -d --build; then
  die "docker compose up failed. Check whether ports ${HTTP_PORT}, ${HTTPS_PORT}, 5433-5436, or 6379 are taken."
fi

log "Waiting for the aggregate health endpoint..."
healthy="0"
for _ in $(seq 1 120); do
  if curl -ksf "$BASE_URL/health" >/dev/null 2>&1; then
    healthy="1"
    break
  fi
  sleep 2
done
if [[ "$healthy" != "1" ]]; then
  docker compose ps >&2 || true
  docker compose logs --tail=40 >&2 || true
  die "the stack did not become healthy within 240 seconds."
fi

log "Waiting for svc-auth..."
auth_ready="0"
for _ in $(seq 1 60); do
  auth_id="$(docker compose ps -q svc-auth 2>/dev/null || true)"
  if [[ -n "$auth_id" ]]; then
    auth_status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$auth_id" 2>/dev/null || true)"
    if [[ "$auth_status" == "healthy" || "$auth_status" == "none" ]]; then
      auth_ready="1"
      break
    fi
  fi
  sleep 2
done
[[ "$auth_ready" == "1" ]] || die "svc-auth did not become healthy; check docker compose logs svc-auth"
curl -ksf "$BASE_URL/health/nginx" >/dev/null 2>&1 || die "nginx is not healthy; check docker compose logs nginx"

log "Seeding products and stock..."
if ! bash scripts/seed.sh; then
  die "the seed failed. Check that PostgreSQL is reachable on ports 5433-5436 and that node_modules is installed."
fi

# The order service validates the price and SKU against its local catalog
# projection, which is updated asynchronously from the seed outbox events.
log "Creating one order through the public API..."
api_key="$(docker compose exec -T svc-ordenes printenv ADMIN_API_KEY 2>/dev/null | tr -d '\r' || true)"
if [[ -z "$api_key" ]]; then
  api_key="$(
    docker compose exec -T svc-ordenes printenv API_KEYS 2>/dev/null |
      node -e '
        let data = "";
        process.stdin.on("data", (chunk) => (data += chunk));
        process.stdin.on("end", () => {
          try {
            const keys = JSON.parse(data);
            const key = keys.find(
              (entry) =>
                entry &&
                Array.isArray(entry.scopes) &&
                (entry.scopes.includes("write") || entry.scopes.includes("admin"))
            );
            if (key && typeof key.key === "string") process.stdout.write(key.key);
          } catch {
            process.exit(0);
          }
        });
      ' || true
  )"
fi
[[ -n "$api_key" ]] ||
  die "No write API key found in the running stack. Set ADMIN_API_KEY in .env or add a write-scoped API_KEYS entry."

body="{\"lineas\":[{\"productoId\":\"${DEMO_PRODUCT_ID}\",\"sku\":\"${DEMO_SKU}\",\"cantidad\":1,\"precioUnitario\":${DEMO_PRICE}}]}"
http_code="000"
for attempt in $(seq 1 30); do
  http_code="$(
    curl -ksS -o "$tmp_response" -w '%{http_code}' \
      -X POST "$BASE_URL/api/v1/ordenes" \
      -H "X-Api-Key: $api_key" \
      -H "Idempotency-Key: $DEMO_ORDER_KEY" \
      -H "Content-Type: application/json" \
      -H "X-Correlation-Id: demo-order-$(date +%s)" \
      --data "$body" 2>/dev/null || true
  )"
  case "$http_code" in
    200 | 201) break ;;
    409 | 503)
      if [[ "$attempt" -eq 30 ]]; then
        printf '[demo] Last response:\n' >&2
        sed 's/^/         /' "$tmp_response" >&2 || true
        die "the order could not be created after 30 attempts (HTTP ${http_code}). The catalog projection may still be behind; check docker compose logs svc-ordenes."
      fi
      sleep 2
      ;;
    401 | 403)
      printf '[demo] Last response:\n' >&2
      sed 's/^/         /' "$tmp_response" >&2 || true
      die "the API rejected the key (HTTP ${http_code}). Use an admin or operator key."
      ;;
    422)
      printf '[demo] Last response:\n' >&2
      sed 's/^/         /' "$tmp_response" >&2 || true
      die "the Idempotency-Key was reused with a different payload. Reset the local volumes with make down-v and retry."
      ;;
    *)
      printf '[demo] Last response:\n' >&2
      sed 's/^/         /' "$tmp_response" >&2 || true
      die "POST /api/v1/ordenes returned HTTP ${http_code}."
      ;;
  esac
done

order_id="$(
  node -e '
    const fs = require("node:fs");
    try {
      const body = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (body && body.data && typeof body.data.id === "string") process.stdout.write(body.data.id);
    } catch {
      process.exit(0);
    }
  ' "$tmp_response"
)"
[[ -n "$order_id" ]] || die "the order response did not contain data.id."

log "Waiting for the order to be confirmed..."
final_state=""
for _ in $(seq 1 30); do
  final_state="$(
    curl -ksS -H "X-Api-Key: $api_key" "$BASE_URL/api/v1/ordenes/$order_id" 2>/dev/null |
      node -e '
        let data = "";
        process.stdin.on("data", (chunk) => (data += chunk));
        process.stdin.on("end", () => {
          try {
            const body = JSON.parse(data);
            if (body && body.data && typeof body.data.estado === "string") process.stdout.write(body.data.estado);
          } catch {
            process.exit(0);
          }
        });
      ' || true
  )"
  case "$final_state" in
    confirmada) break ;;
    cancelada)
      die "the order was cancelled. Check docker compose logs svc-stock svc-ordenes; the seeded stock may have been exhausted."
      ;;
  esac
  sleep 2
done
[[ "$final_state" == "confirmada" ]] ||
  die "the order ${order_id} stayed in '${final_state:-unknown}' instead of 'confirmada'. Check docker compose logs svc-ordenes svc-stock redis."

printf '\n'
printf 'Demo ready.\n'
printf '  Dashboard: %s\n' "$BASE_URL"
printf '  API:       %s/api/v1\n' "$BASE_URL"
printf '  Order:     %s (confirmada)\n' "$order_id"
printf '  Health:    %s/health\n' "$BASE_URL"
if [[ "$GENERATED_AUTH" == "1" ]]; then
  printf '  Login:     demo / %s\n' "$DEMO_PASSWORD"
  printf '             This user exists only in the running container and the password is regenerated on each run.\n'
else
  printf '  Login:     use the AUTH_USERS configured in .env\n'
fi
printf '\nThe certificate is self-signed. For a trusted local CA:\n'
printf '  bash scripts/export-dev-ca.sh\n'
printf '  export NODE_EXTRA_CA_CERTS="$PWD/nginx/certs/ca.crt"\n'
printf 'Stop the stack with: make down\n'
if [[ "$HTTP_PORT" != "80" || "$HTTPS_PORT" != "443" ]]; then
  printf '\nAlternate host ports are active (HTTP %s, HTTPS %s). To reproduce:\n' "$HTTP_PORT" "$HTTPS_PORT"
  printf '  ERP_HTTP_PORT=%s ERP_HTTPS_PORT=%s bash scripts/demo.sh\n' "$HTTP_PORT" "$HTTPS_PORT"
  printf '  curl -k %s/health\n' "$BASE_URL"
fi
