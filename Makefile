# Inventory ERP — Makefile
# Uso: make help

COMPOSE_BASE := docker compose
COMPOSE_DEV  := docker compose -f docker-compose.yml -f docker-compose.dev.yml
COMPOSE_OBS  := docker compose -f docker-compose.yml -f docker-compose.observability.yml
COMPOSE_PROD := docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.external-secrets.yml

.PHONY: help dev dev-watch up prod-up prod-down down down-v restart logs logs-obs ps build type-check lint lint-fix format format-check test test-unit test-all doctor demo seed seed-large backup restore migrate compose-check chaos chaos-scale restore-drill obs-up obs-down obs-logs clean

help: ## Muestra esta ayuda
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-20s\033[0m %s\n", $$1, $$2}'

dev: ## Levanta stack en modo desarrollo con hot-reload (usa docker-compose.dev.yml)
	$(COMPOSE_DEV) up --build

dev-watch: ## Como dev pero con --watch (compose v2.22+)
	$(COMPOSE_DEV) up --build --watch

up: ## Levanta el stack demo/base en detached (sin overlay prod; usa prod-up)
	$(COMPOSE_BASE) up --build -d

prod-up: ## Levanta base+prod+external-secrets (requiere REDIS_PASSWORD y certificados reales)
	@test -n "$$REDIS_PASSWORD" || (echo "REDIS_PASSWORD es obligatoria para el overlay prod"; exit 1)
	@test -f "$${ERP_TLS_CERTS_DIR:-./certs}/server.crt" || (echo "Falta $${ERP_TLS_CERTS_DIR:-./certs}/server.crt (certificado real); ver docs/deployment.md"; exit 1)
	$(COMPOSE_PROD) up -d

prod-down: ## Baja el stack de producción (conserva volúmenes)
	@REDIS_PASSWORD=$${REDIS_PASSWORD:-unused-during-down} $(COMPOSE_PROD) down

down: ## Baja stack conservando volúmenes
	$(COMPOSE_BASE) down

down-v: ## Baja stack y destruye volúmenes (reset total DB+Redis)
	$(COMPOSE_BASE) down -v

restart: ## Reinicia todos los servicios
	$(COMPOSE_BASE) restart

logs: ## Sigue logs de todos los servicios
	$(COMPOSE_BASE) logs -f

logs-obs: ## Logs solo de svc-obs
	$(COMPOSE_BASE) logs -f svc-obs

ps: ## Lista contenedores
	$(COMPOSE_BASE) ps

build: ## Build de todos los servicios (sin levantar)
	$(COMPOSE_BASE) build

type-check: ## Type-check en todos los workspaces
	npm run type-check

lint: ## Lint (eslint) en todo el repo
	npm run lint

lint-fix: ## Lint con --fix
	npm run lint:fix

format: ## Formateo con Prettier
	npm run format

format-check: ## Verifica formateo (CI)
	npm run format:check

test: ## Tests unitarios + contract por workspace
	npm run test:unit

test-unit: ## Alias de make test
	npm run test:unit

test-all: ## Full local suite: type-check, lint, format, unit, integration, dashboard
	@test -d dashboard/node_modules || (echo "Run 'npm --prefix dashboard ci' before make test-all"; exit 1)
	@docker info >/dev/null 2>&1 || (echo "Docker is required for the integration tests"; exit 1)
	@npm run build:packages
	@npm run type-check
	@npm run lint
	@npm run format:check
	@npm run test:unit
	@npm run test:integration --workspace=@erp/svc-ordenes
	@npm run test:integration --workspace=@erp/svc-stock
	@npm run test:integration --workspace=@erp/svc-productos
	@npm --prefix dashboard test
	@npm --prefix dashboard run build

doctor: ## Check toolchain, .env, certificates, ports and Compose config
	@bash scripts/doctor.sh

demo: ## Build and start the core stack, seed data and create one order
	@bash scripts/demo.sh

seed: ## Ejecuta seeds determinísticos (requiere stack levantado)
	@bash scripts/seed.sh

seed-large: ## Seed de 100 productos sintéticos para load tests
	npm run seed:large --workspace=@erp/svc-productos
	@echo "Seed large completado (100 productos SKU-LARGE-*)"

backup: ## Backup de todas las DBs (pg_dump + pg_restore --list)
	@bash scripts/backup.sh

restore: ## Restore desde backup (uso: make restore BACKUP_DIR=./backups/...; requiere servicios parados)
	@bash scripts/restore.sh $(BACKUP_DIR)

migrate: ## Ejecuta migraciones en todos los servicios (DATABASE_URL por servicio)
	@bash scripts/migrate.sh up

migrate-validate: ## Valida checksums de migraciones aplicadas
	@bash scripts/migrate.sh validate

compose-check: ## Valida las 7 combinaciones documentadas de Compose (incluye prod)
	@$(COMPOSE_BASE) -f docker-compose.yml config --quiet
	@$(COMPOSE_BASE) -f docker-compose.yml -f docker-compose.dev.yml config --quiet
	@GRAFANA_ADMIN_PASSWORD=$${GRAFANA_ADMIN_PASSWORD:-ci-check-password} $(COMPOSE_OBS) config --quiet
	@$(COMPOSE_BASE) -f docker-compose.yml -f docker-compose.external-secrets.yml config --quiet
	@GRAFANA_ADMIN_PASSWORD=$${GRAFANA_ADMIN_PASSWORD:-ci-check-password} $(COMPOSE_BASE) -f docker-compose.yml -f docker-compose.observability.yml -f docker-compose.observability.external-secrets.yml config --quiet
	@REDIS_PASSWORD=$${REDIS_PASSWORD:-ci-check-password} $(COMPOSE_BASE) -f docker-compose.yml -f docker-compose.prod.yml config --quiet
	@REDIS_PASSWORD=$${REDIS_PASSWORD:-ci-check-password} $(COMPOSE_PROD) config --quiet
	@echo "Compose OK: base, base+dev, base+obs, base+external-secrets, base+obs+obs-external-secrets, base+prod, base+prod+external-secrets"

chaos: ## Chaos test — mata svc-stock mid-saga y verifica recuperación
	@bash tests/chaos/kill-stock.sh

restore-drill: ## Restore drill en Postgres efímero (uso: make restore-drill BACKUP_DIR=./backups/...)
	@bash scripts/restore-drill.sh $(BACKUP_DIR)

chaos-scale: ## Verifica escalado horizontal y health de svc-obs (2 réplicas)
	@test -n "$(ERP_API_KEY)" || (echo "ERP_API_KEY es obligatorio"; exit 1)
	@echo "Escalando svc-obs a 2 réplicas..."
	ADMIN_API_KEY="$(ERP_API_KEY)" docker compose up -d --scale svc-obs=2
	@for i in $$(seq 1 30); do \
		if curl -kfsS https://localhost/health | jq -e '.status == "ok" and .services["svc-obs"].sseAdapter == "redis"' >/dev/null; then exit 0; fi; \
		if [ "$$i" -eq 30 ]; then echo "Health agregado no llegó a OK"; exit 1; fi; \
		sleep 2; \
	done
	@replicas=$$(docker compose ps --format '{{.Name}}' svc-obs | wc -l); \
		test "$$replicas" -eq 2 || (echo "Se esperaban 2 réplicas de svc-obs, se encontraron $$replicas"; exit 1)
	@echo "PASS: 2 réplicas healthy con SSE_ADAPTER=redis"
	@echo "Para probar fan-out SSE entre clientes, sigue docs/runbook.md#10-escalado-horizontal."

obs-up: ## Levanta observabilidad (requiere GRAFANA_ADMIN_PASSWORD en el entorno)
	@test -n "$$GRAFANA_ADMIN_PASSWORD" || (echo "GRAFANA_ADMIN_PASSWORD es obligatoria (mín. 8 caracteres)"; exit 1)
	$(COMPOSE_OBS) up -d
	@echo "Prometheus: http://127.0.0.1:9090  Grafana: http://127.0.0.1:3005  Loki: http://127.0.0.1:3100  Tempo: http://127.0.0.1:3200"

obs-down: ## Baja observabilidad
	@GRAFANA_ADMIN_PASSWORD=$${GRAFANA_ADMIN_PASSWORD:-unused-during-down} $(COMPOSE_OBS) down

obs-logs: ## Logs de observabilidad
	@GRAFANA_ADMIN_PASSWORD=$${GRAFANA_ADMIN_PASSWORD:-unused-during-logs} $(COMPOSE_OBS) logs -f

clean: ## Limpia dist, coverage y tsbuildinfo
	rm -rf packages/*/dist services/*/dist dashboard/dist
	rm -rf coverage
	find . -name "*.tsbuildinfo" -delete
