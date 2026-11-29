#!/usr/bin/env bash
# Local prerequisite check for the Inventory ERP stack.
#
# It verifies the toolchain, the development secrets, the local TLS material,
# the Compose configuration, and the host ports the project binds. Warnings do
# not fail the check; a failed check returns 1.
#
# Usage: ./scripts/doctor.sh  or  make doctor
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -t 1 ]]; then
  GREEN=$'\033[32m'
  YELLOW=$'\033[33m'
  RED=$'\033[31m'
  DIM=$'\033[2m'
  RESET=$'\033[0m'
else
  GREEN=""
  YELLOW=""
  RED=""
  DIM=""
  RESET=""
fi

passed=0
warned=0
failed=0

pass() {
  passed=$((passed + 1))
  printf '  %s[ok]%s   %s\n' "$GREEN" "$RESET" "$*"
}

warn() {
  warned=$((warned + 1))
  printf '  %s[warn]%s %s\n' "$YELLOW" "$RESET" "$*"
}

fail() {
  failed=$((failed + 1))
  printf '  %s[fail]%s %s\n' "$RED" "$RESET" "$*"
}

section() {
  printf '\n%s%s%s\n' "$DIM" "$*" "$RESET"
}

env_value() {
  local key="$1"
  [[ -f .env ]] || return 0
  grep -E "^[[:space:]]*${key}=" .env 2>/dev/null |
    head -n 1 |
    cut -d= -f2- |
    sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

# Shell environment wins over .env, matching Compose precedence.
env_or_file() {
  local key="$1" value
  value="${!key:-}"
  if [[ -z "$value" ]]; then
    value="$(env_value "$key")"
  fi
  printf '%s' "$value"
}

is_port() {
  [[ "$1" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535))
}

command_available() {
  command -v "$1" >/dev/null 2>&1
}

section "Toolchain"

if command_available node; then
  node_version="$(node -v 2>/dev/null | sed 's/^v//')"
  node_major="${node_version%%.*}"
  if [[ "$node_major" =~ ^[0-9]+$ ]] && ((node_major >= 22)); then
    pass "Node.js v${node_version} (requires 22 or newer)"
  else
    fail "Node.js v${node_version} is too old; install Node 22 or newer (.nvmrc)"
  fi
else
  fail "node is not installed; install Node 22 or newer (.nvmrc)"
fi

if command_available npm; then
  npm_version="$(npm --version 2>/dev/null)"
  npm_major="${npm_version%%.*}"
  if [[ "$npm_major" =~ ^[0-9]+$ ]] && ((npm_major >= 10)); then
    pass "npm ${npm_version} (requires 10 or newer)"
  else
    warn "npm ${npm_version} is older than 10; some scripts may fail"
  fi
else
  fail "npm is not installed"
fi

if command_available make; then
  pass "make is available"
else
  warn "make is not installed; run the scripts in scripts/ directly"
fi

if command_available curl; then
  pass "curl is available"
else
  fail "curl is required by scripts/demo.sh and the E2E tests"
fi

if command_available openssl; then
  pass "openssl is available"
else
  warn "openssl is not installed; scripts/gen-dev-certs.sh and certificate checks are unavailable"
fi

section "Repository"

if [[ -f package-lock.json ]]; then
  pass "package-lock.json is present"
else
  fail "package-lock.json is missing; run git status and restore it"
fi

if [[ -d node_modules ]]; then
  pass "node_modules is present"
else
  fail "node_modules is missing; run npm ci"
fi

if [[ -f Makefile ]]; then
  pass "Makefile is present"
else
  fail "Makefile is missing"
fi

section "Docker"

docker_ready=0
if command_available docker; then
  pass "docker CLI is available"
  if docker info >/dev/null 2>&1; then
    pass "Docker daemon is reachable"
    docker_ready=1
  else
    fail "Docker daemon is not reachable; start Docker and retry"
  fi
  if docker compose version >/dev/null 2>&1; then
    compose_version="$(docker compose version --short 2>/dev/null | head -n 1)"
    compose_major="${compose_version%%.*}"
    if [[ "$compose_major" =~ ^[0-9]+$ ]] && ((compose_major >= 2)); then
      pass "Docker Compose ${compose_version}"
    else
      fail "Docker Compose is too old (found ${compose_version}); install Compose v2 or newer"
    fi
  else
    fail "docker compose is not available; install the Compose plugin"
  fi
else
  fail "docker is not installed; install Docker with Compose v2"
fi

section "Configuration"

if [[ -f .env ]]; then
  pass ".env exists"
else
  warn ".env is missing; run cp .env.example .env and review the values"
fi

admin_key="$(env_value ADMIN_API_KEY)"
api_keys="$(env_value API_KEYS)"
jwt_secret="$(env_value JWT_SECRET)"
auth_users="$(env_value AUTH_USERS)"
cookie_secure="$(env_value SESSION_COOKIE_SECURE)"

if [[ -n "$admin_key" ]]; then
  if ((${#admin_key} >= 32)); then
    pass "ADMIN_API_KEY is set and has at least 32 characters"
  else
    warn "ADMIN_API_KEY is shorter than 32 characters; production validation will reject it"
  fi
elif [[ -n "$api_keys" ]]; then
  if command_available node && node -e 'JSON.parse(process.argv[1])' "$api_keys" >/dev/null 2>&1; then
    pass "API_KEYS is set and is valid JSON"
  else
    fail "API_KEYS is set but is not valid JSON"
  fi
else
  fail "Neither ADMIN_API_KEY nor API_KEYS is set; the services fail closed in production"
fi

if [[ -n "$jwt_secret" ]]; then
  if ((${#jwt_secret} >= 32)); then
    pass "JWT_SECRET is set and has at least 32 characters"
  else
    fail "JWT_SECRET is shorter than 32 characters; production validation will reject it"
  fi
else
  fail "JWT_SECRET is not set; production validation will reject every data service"
fi

if [[ -n "$auth_users" ]]; then
  if command_available node && node -e 'JSON.parse(process.argv[1])' "$auth_users" >/dev/null 2>&1; then
    pass "AUTH_USERS is set and is valid JSON"
  else
    fail "AUTH_USERS is set but is not valid JSON"
  fi
else
  warn "AUTH_USERS is empty; dashboard login is disabled (make demo can create a local user)"
fi

if [[ "$cookie_secure" == "false" ]]; then
  warn "SESSION_COOKIE_SECURE=false; use it only for local HTTP development"
fi

if [[ -n "$(env_value GRAFANA_ADMIN_PASSWORD)" ]]; then
  pass "GRAFANA_ADMIN_PASSWORD is set for the observability overlay"
else
  warn "GRAFANA_ADMIN_PASSWORD is empty; the observability overlay will not start Grafana"
fi

section "Local TLS"

cert_dir="nginx/certs"
if [[ -s "$cert_dir/server.crt" && -s "$cert_dir/server.key" ]]; then
  if command_available openssl; then
    if openssl x509 -in "$cert_dir/server.crt" -noout -checkend 0 >/dev/null 2>&1; then
      if openssl x509 -in "$cert_dir/server.crt" -noout -checkend 604800 >/dev/null 2>&1; then
        pass "nginx certificate is valid for at least 7 more days"
      else
        warn "nginx certificate expires within 7 days; run bash scripts/gen-dev-certs.sh --force"
      fi
    else
      fail "nginx certificate is expired; run bash scripts/gen-dev-certs.sh --force"
    fi

    cert_pub="$(mktemp)"
    key_pub="$(mktemp)"
    if openssl x509 -in "$cert_dir/server.crt" -noout -pubkey >"$cert_pub" 2>/dev/null &&
      openssl pkey -in "$cert_dir/server.key" -pubout >"$key_pub" 2>/dev/null &&
      cmp -s "$cert_pub" "$key_pub"; then
      pass "nginx certificate and key match"
    else
      fail "nginx certificate and key do not match; regenerate them"
    fi
    rm -f "$cert_pub" "$key_pub"
  else
    warn "cannot validate the nginx certificate without openssl"
  fi
else
  warn "nginx/certs is empty; certgen creates a local certificate on the first docker compose up"
fi

if [[ -s "$cert_dir/ca.crt" ]]; then
  pass "local CA is exported at nginx/certs/ca.crt"
else
  warn "local CA is not exported; run bash scripts/export-dev-ca.sh after the stack starts"
fi

section "Compose"

compose_output="$(mktemp)"
if ((docker_ready == 1)); then
  if docker compose config --quiet >"$compose_output" 2>&1; then
    pass "base Compose configuration is valid"
  else
    fail "base Compose configuration is invalid"
    sed 's/^/         /' "$compose_output" | tail -n 8
  fi

  if docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet \
    >"$compose_output" 2>&1; then
    pass "development Compose configuration is valid"
  else
    fail "development Compose configuration is invalid"
    sed 's/^/         /' "$compose_output" | tail -n 8
  fi
else
  warn "skipping Compose validation because the Docker daemon is unavailable"
fi
rm -f "$compose_output"

section "Host ports"

http_port="$(env_or_file ERP_HTTP_PORT)"
https_port="$(env_or_file ERP_HTTPS_PORT)"
http_port="${http_port:-80}"
https_port="${https_port:-443}"
ports_valid=1
if is_port "$http_port" && is_port "$https_port"; then
  pass "nginx publishes HTTP on host port ${http_port} and HTTPS on ${https_port} (ERP_HTTP_PORT/ERP_HTTPS_PORT)"
else
  fail "invalid published port (ERP_HTTP_PORT='${http_port}', ERP_HTTPS_PORT='${https_port}'); use 1-65535"
  ports_valid=0
fi

port_in_use() {
  local port="$1"
  if command_available ss; then
    ss -ltnH "sport = :${port}" 2>/dev/null | grep -q .
  elif command_available lsof; then
    lsof -nP -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1
  else
    return 2
  fi
}

stack_running=0
published_ports=""
if ((docker_ready == 1)); then
  if [[ -n "$(docker compose ps -q 2>/dev/null)" ]]; then
    stack_running=1
    published_ports="$(docker compose ps --format '{{.Ports}}' 2>/dev/null)"
  fi
fi

check_port() {
  local port="$1"
  local label="$2"
  local in_use_rc=0

  port_in_use "$port"
  in_use_rc=$?
  if ((in_use_rc == 2)); then
    warn "cannot check port ${port} (${label}); install ss or lsof"
    return
  fi
  if ((in_use_rc != 0)); then
    pass "port ${port} is free (${label})"
    return
  fi
  if ((stack_running == 1)) && [[ "$published_ports" == *":${port}->"* ]]; then
    pass "port ${port} is used by this Compose project (${label})"
    return
  fi
  fail "port ${port} is already in use (${label}); stop the other process or change the mapping"
}

port_entries=(
  "${http_port}:nginx HTTP"
  "${https_port}:nginx HTTPS"
  "3000:dashboard dev"
  "3001:svc-productos dev"
  "3002:svc-ordenes dev"
  "3003:svc-stock dev"
  "3004:svc-obs dev"
  "3005:svc-auth dev / Grafana"
  "5433:postgres-productos"
  "5434:postgres-ordenes"
  "5435:postgres-stock"
  "5436:postgres-obs"
  "6379:redis"
)
if ((ports_valid == 0)); then
  port_entries=("${port_entries[@]:2}")
fi
for entry in "${port_entries[@]}"; do
  check_port "${entry%%:*}" "${entry#*:}"
done

printf '\n'
if ((failed == 0)); then
  printf '%sDoctor: %d passed, %d warnings.%s\n' "$GREEN" "$passed" "$warned" "$RESET"
  if ((warned > 0)); then
    printf 'Review the warnings before starting the stack.\n'
  fi
  exit 0
fi

printf '%sDoctor: %d passed, %d warnings, %d failed.%s\n' "$RED" "$passed" "$warned" "$failed" "$RESET"
printf 'Fix the failures above and run make doctor again.\n'
exit 1
