#!/usr/bin/env bash
# Definiciones compartidas por backup.sh, restore.sh y restore-drill.sh.
# shellcheck shell=bash
#
# Las credenciales y nombres se pueden sobreescribir por entorno (el contrato
# documentado en .env.example usa *_DB_NAME/USER/PASS, con default de demo).
# Los puertos son los publicados en loopback por docker-compose.yml.

ERP_SERVICES=(productos ordenes stock obs)

erp_db_name() {
  case "$1" in
    productos) echo "${PRODUCTOS_DB_NAME:-productos_db}" ;;
    ordenes) echo "${ORDENES_DB_NAME:-ordenes_db}" ;;
    stock) echo "${STOCK_DB_NAME:-stock_db}" ;;
    obs) echo "${OBS_DB_NAME:-obs_db}" ;;
  esac
}

erp_db_user() {
  case "$1" in
    productos) echo "${PRODUCTOS_DB_USER:-productos_user}" ;;
    ordenes) echo "${ORDENES_DB_USER:-ordenes_user}" ;;
    stock) echo "${STOCK_DB_USER:-stock_user}" ;;
    obs) echo "${OBS_DB_USER:-obs_user}" ;;
  esac
}

erp_db_pass() {
  case "$1" in
    productos) echo "${PRODUCTOS_DB_PASS:-productos_pass}" ;;
    ordenes) echo "${ORDENES_DB_PASS:-ordenes_pass}" ;;
    stock) echo "${STOCK_DB_PASS:-stock_pass}" ;;
    obs) echo "${OBS_DB_PASS:-obs_pass}" ;;
  esac
}

erp_db_port() {
  case "$1" in
    productos) echo "5433" ;;
    ordenes) echo "5434" ;;
    stock) echo "5435" ;;
    obs) echo "5436" ;;
  esac
}

# Tablas que backup.sh fotografía y restore.sh/restore-drill.sh comprueban
# después de restaurar. schema_migrations siempre existe (lo crea @erp/db-migrate).
erp_db_tables() {
  case "$1" in
    productos) echo "productos outbox schema_migrations" ;;
    ordenes) echo "ordenes lineas_orden outbox schema_migrations" ;;
    stock) echo "stock reservas movimientos_stock schema_migrations" ;;
    obs) echo "event_log ordenes_sla outbox schema_migrations" ;;
  esac
}
