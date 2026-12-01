# Stockwright

ERP de inventario y órdenes orientado a eventos, construido con Node.js, TypeScript, Fastify,
PostgreSQL, Redis y BullMQ. Gestiona catálogo de productos, órdenes, reservas de stock, un registro
de eventos, un dashboard en tiempo real y un stack de observabilidad funcional.

[Read in English](README.md)

![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-339933)
![License MIT](https://img.shields.io/badge/license-MIT-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6)

Es una implementación de referencia, no un producto listo para usar. Resulta útil para estudiar o
extender un sistema de servicios pequeño con outbox transaccional, una máquina de estados explícita
para órdenes, entrega de eventos al menos una vez y un stack local que funciona de verdad. Lee el
[estado actual](#estado-actual) y el [estado de producción](#estado-de-producción) antes de
desplegarlo.

## Estado actual

Foto de `main` al 2026-12-01. El histórico detallado está en [CHANGELOG.md](CHANGELOG.md); las notas
de auditoría y verificación están en [docs/testing.md](docs/testing.md) y el
[runbook](docs/runbook.md).

| Área             | Estado                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime          | Stack Compose de un solo host (base + overlays de desarrollo y de producción)                                                                                |
| Aplicación       | 5 servicios, dashboard y nginx; una base PostgreSQL por servicio de datos y Redis/BullMQ                                                                     |
| Verificación     | 186 unit + 21 contract, 28 de integración con Testcontainers, 21 E2E por nginx, dashboard 29/29, chaos de stock y de Redis                                   |
| Observabilidad   | Métricas y alertas de Prometheus, dashboards de Grafana, logs en Loki vía Alloy, trazas OTLP opcionales en Tempo                                             |
| Entrega          | CI ejecuta lint, type-check, unit, integración, Compose, E2E, Kubernetes, carga (nocturno) y auditoría; release publica imágenes GHCR con SBOM y procedencia |
| Release          | **Sin release etiquetado todavía.** `main` es la referencia soportada; las imágenes no están firmadas                                                        |
| Despliegue       | Compose para demo/dev/un solo host; la base y los overlays Kustomize se validan en CI pero no se han aplicado a un clúster real                              |
| Dependencias     | 0 high/critical. 7 moderadas en producción, 12 en el árbol completo, 2 en el dashboard (snapshot; ver [SECURITY.md](SECURITY.md))                            |
| Huecos conocidos | TTL de reservas, scopes por ruta, multi-almacén/lotes, OIDC, PITR; ver [Límites y no objetivos](#límites-y-no-objetivos)                                     |

## Qué hace

- Catálogo de productos con SKU único, precio, unidad y snapshot de moneda ISO 4217.
- Órdenes con máquina de estados en el servidor, validación de precio contra una proyección local
  del catálogo y totales calculados en el servidor en centavos enteros.
- Reservas de stock, alertas de stock bajo, historial de movimientos y eventos de ciclo de vida
  idempotentes.
- Ciclo de la orden `pendiente -> confirmada -> enviada -> entregada`, con cancelación antes del
  envío y auditoría tanto para cancelaciones HTTP como del sistema.
- Dashboard con vistas de órdenes, stock real, alertas de stock bajo, vista de SLA, flujo de eventos
  en vivo por SSE e idiomas ES/EN.
- Outbox transaccional con entregas por destino, leases, reintentos y DLQ de outbox.
- Métricas de Prometheus, dashboards de Grafana, logs en Loki enviados por Alloy, trazas opcionales
  con OpenTelemetry y un correlation ID en cada petición.
- Login del dashboard con cookie de sesión httpOnly y protección CSRF; los clientes máquina usan
  API keys con scopes.

## Qué no es

- No es multi-tenant. Un despliegue atiende a una sola organización.
- No es multi-moneda. Una moneda ISO 4217 por despliegue, sin conversión, impuestos ni listas de
  precios.
- No es un sistema contable. No hay libro mayor, facturación ni procesamiento de pagos.
- No es un sistema de gestión de almacenes. Una fila lógica de stock por producto, cantidades
  enteras, sin lotes, números de serie ni unidades fraccionarias.
- No es un proveedor de identidad. `AUTH_USERS` es una lista de usuarios en el entorno; no hay OIDC,
  SSO, registro por autoservicio ni recuperación de contraseña.
- No es una plataforma de Kubernetes. Hay una base Kustomize y overlays en
  [`deploy/k8s`](deploy/k8s); no hay Helm ni operator. Ver la
  [guía de Kubernetes](docs/kubernetes.md).
- No es un servicio gestionado. El repositorio no aprovisiona bases de datos, certificados, DNS ni
  backups por ti.

La lista completa está en [Límites y no objetivos](#límites-y-no-objetivos).

## Inicio rápido

Requisitos: Node.js 22 o superior, npm 10 o superior, Docker con Compose v2, `make` y `curl`.

```bash
npm ci
cp .env.example .env
make demo
```

Esa es toda la configuración local. El demo construye y levanta el stack base, espera el health,
siembra cinco productos con su stock, crea una orden y espera a que quede confirmada. Si `AUTH_USERS`
está vacío, genera un usuario local del dashboard e imprime las credenciales una vez. Abre
<https://localhost> y acepta el aviso del certificado local.

Los valores de `.env.example` son solo para desarrollo y son públicos en este repositorio. No los
reutilices en un entorno compartido. El pedido de demostración se puede volver a ejecutar porque usa
una Idempotency-Key fija. Si los puertos 80/443 están ocupados, define `ERP_HTTP_PORT` y
`ERP_HTTPS_PORT` antes de `make demo`.

Comandos útiles:

```bash
make doctor    # revisa herramientas, .env, certificados, puertos y configuración de Compose
make demo      # construye, levanta, siembra y crea una orden
make down      # baja el stack y conserva los volúmenes
make down-v    # baja el stack y borra los volúmenes de PostgreSQL y Redis
```

Para el stack de desarrollo con hot reload, ejecuta `make dev`. Para una explicación paso a paso de
los stacks, secretos y TLS, lee [docs/deployment.md](docs/deployment.md).

## Arquitectura

```mermaid
flowchart LR
  Client["Navegador / cliente de API"] -->|"https :443"| Nginx["nginx"]
  Nginx --> Dashboard["dashboard :3000"]
  Nginx --> Productos["svc-productos :3001"]
  Nginx --> Ordenes["svc-ordenes :3002"]
  Nginx --> Stock["svc-stock :3003"]
  Nginx --> Obs["svc-obs :3004"]
  Nginx --> Auth["svc-auth :3005"]

  Productos --> PG1[("productos_db")]
  Ordenes --> PG2[("ordenes_db")]
  Stock --> PG3[("stock_db")]
  Obs --> PG4[("obs_db")]

  Productos --> Redis[("Redis / BullMQ")]
  Ordenes --> Redis
  Stock --> Redis
  Obs --> Redis
  Redis -->|"events-svc-ordenes"| Ordenes
  Redis -->|"events-svc-stock"| Stock
  Redis -->|"events-svc-obs"| Obs
```

Cada servicio es dueño de su base de datos. No hay JOINs entre bases ni transacción distribuida. La
escritura de dominio y su evento se confirman en la misma transacción de PostgreSQL mediante un
outbox. Un relay publica las filas del outbox en BullMQ. Cada consumidor registra el ID del evento y
aplica el efecto una sola vez, así que la entrega es al menos una vez con efectos idempotentes.

| Servicio        | Puerto  | Base de datos  | Responsabilidad                                                                               |
| --------------- | ------- | -------------- | --------------------------------------------------------------------------------------------- |
| `svc-productos` | 3001    | `productos_db` | Catálogo, snapshot de moneda y unidad, eventos `producto.*`. Solo publica.                    |
| `svc-ordenes`   | 3002    | `ordenes_db`   | Órdenes, líneas, máquina de estados, idempotencia, proyección de catálogo, eventos `orden.*`. |
| `svc-stock`     | 3003    | `stock_db`     | Stock, reservas, movimientos, alertas, eventos `stock.*`.                                     |
| `svc-obs`       | 3004    | `obs_db`       | Registro de eventos, proyección de SLA, health agregado, stream SSE, checker de SLA.          |
| `svc-auth`      | 3005    | ninguna        | Login del dashboard y cookies de sesión.                                                      |
| `dashboard`     | 3000    | ninguna        | SPA de React, servida a través de nginx en el stack base.                                     |
| `nginx`         | 80, 443 | ninguna        | TLS, enrutamiento, límites de tasa, headers de correlación.                                   |

Los flujos completos, la propiedad de datos, los modos de fallo y las decisiones están en
[docs/architecture.md](docs/architecture.md).

### Estructura del repositorio

| Ruta             | Contenido                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `services/`      | Los cinco servicios Fastify, sus migraciones, tests y Dockerfiles                                                         |
| `packages/`      | Workspaces TypeScript compartidos: auth, env, event bus, db, outbox relay, metrics, tracing, logger, resilience, migrador |
| `dashboard/`     | SPA React + Vite con su propio lockfile                                                                                   |
| `tests/`         | E2E (Jest), contrato (Vitest), carga (k6) y scripts de chaos                                                              |
| `deploy/k8s/`    | Base Kustomize y overlays `local`/`prod`                                                                                  |
| `observability/` | Reglas de Prometheus, provisioning de Grafana, Loki, Tempo, colector OTel y Alloy                                         |
| `docs/`          | Arquitectura, configuración, despliegue, runbook, SLOs, threat model y ADRs                                               |
| `scripts/`       | Doctor, demo, backup/restore, certificados, migraciones y comprobaciones de consistencia                                  |

### Flujo de una orden

1. `POST /api/v1/ordenes` valida el body y la proyección local del catálogo. El servidor calcula el
   total en centavos enteros, toma un snapshot de `moneda` y escribe la orden, sus líneas y
   `orden.creada` en el outbox dentro de una transacción.
2. `svc-stock` consume `orden.creada` y reserva cada línea. Publica `stock.reservado` y, si alguna
   línea no tiene stock, `stock.insuficiente`.
3. `svc-ordenes` pasa la orden a `confirmada` o `cancelada` cuando consume el resultado de stock.
   Una cancelación causada por la saga guarda el mismo motivo, actor y fecha que el endpoint HTTP.
4. `POST /api/v1/ordenes/:id/enviar` pasa una orden confirmada a `enviada`. `svc-stock` consume las
   reservas activas, descuenta `reservado` y escribe un movimiento de `consumo`.
5. `POST /api/v1/ordenes/:id/entregar` pasa una orden enviada a `entregada`.
6. La cancelación se permite mientras la orden está `pendiente` o `confirmada`. Después del envío
   el stock ya se consumió y la cancelación se rechaza con 409.
7. `svc-obs` registra cada evento, proyecta el estado de SLA y empuja los eventos al dashboard por
   SSE. El checker de SLA marca como `sla_warning` las órdenes pendientes que superan el umbral
   configurado.

## Configuración

La referencia completa está en [docs/configuration.md](docs/configuration.md). Las variables más
importantes son:

| Variable                     | Default                         | Producción                                       |
| ---------------------------- | ------------------------------- | ------------------------------------------------ |
| `NODE_ENV`                   | `development`                   | Obligatorio: `production`                        |
| `ERP_CURRENCY`               | `USD`                           | Opcional; código ISO 4217 del despliegue         |
| `DATABASE_URL`               | ninguna                         | Obligatorio por servicio de datos                |
| `REDIS_HOST` / `REDIS_PORT`  | `redis` / `6379`                | Obligatorio si no se usa el default              |
| `REDIS_PASSWORD`             | vacío                           | Obligatorio con el overlay de producción         |
| `ADMIN_API_KEY` o `API_KEYS` | vacío                           | Obligatorio: al menos 32 caracteres por clave    |
| `JWT_SECRET`                 | vacío                           | Obligatorio: al menos 32 caracteres              |
| `AUTH_USERS`                 | vacío                           | Obligatorio para el login del dashboard          |
| `ALLOW_DEV_AUTH`             | `false`                         | Debe quedarse en `false`; dev lo pone en `true`  |
| `SESSION_COOKIE_SECURE`      | `true` en producción            | Mantener `true` detrás de TLS                    |
| `EVENT_BUS_SERVICES`         | `svc-ordenes,svc-stock,svc-obs` | Cambiar solo con un worker que consuma           |
| `SSE_ADAPTER`                | `memory`                        | `redis` con más de una réplica de `svc-obs`      |
| `STOCK_ALERTA_UMBRAL`        | `10`                            | Umbral de stock bajo; global, no por SKU         |
| `RETENTION_DAYS`             | `90`                            | Ventana de retención de eventos y outbox         |
| `CATALOG_MAX_STALENESS_MS`   | `0`                             | `0` desactiva el límite de frescura              |
| `OTEL_ENABLED`               | vacío                           | `true` con un endpoint OTLP para exportar trazas |

Los servicios aceptan `DATABASE_URL_FILE`, `ADMIN_API_KEY_FILE`, `API_KEYS_FILE`, `AUTH_USERS_FILE`,
`JWT_SECRET_FILE` y `REDIS_PASSWORD_FILE` cuando la variable plana está vacía. Así el overlay de
secretos externos evita poner valores en el archivo de Compose.

`ERP_CURRENCY` es una configuración de una sola moneda. Los archivos de Compose la interpolan como
`${ERP_CURRENCY:-USD}`, así que el default es `USD`. Un despliegue con otra moneda define
`ERP_CURRENCY` en su entorno o en su manifiesto de despliegue.

Los puertos internos de los servicios son fijos 3001-3005 porque los healthchecks y los upstreams de
nginx los usan. `PORT` solo aplica cuando un servicio corre fuera de Compose. PostgreSQL y Redis
publican en loopback los puertos 5433-5436 y 6379 para herramientas locales.

El nombre del proyecto Compose, el workspace npm, el namespace de Kubernetes y el default de
`ERP_SECRET_PREFIX` siguen siendo `inventory-erp`. Son identificadores de despliegue, no la marca
del proyecto; renombrarlos dejaría huérfanos volúmenes, namespaces y secretos externos existentes.

## API

Todas las rutas salvo el login están detrás de autenticación. Usa `X-Api-Key` en scripts, o la cookie
de sesión más `X-CSRF-Token` en el dashboard. Los roles son `admin`, `operador` y `lector`. Las rutas
de lectura requieren autenticación; las escrituras requieren `admin` u `operador`; las superficies
de administración requieren `admin`.

| Método   | Ruta                                    | Propósito                                                   |
| -------- | --------------------------------------- | ----------------------------------------------------------- |
| `POST`   | `/api/v1/auth/login`                    | Valida `AUTH_USERS` y fija las cookies de sesión y CSRF.    |
| `POST`   | `/api/v1/auth/logout`                   | Borra las cookies de sesión.                                |
| `GET`    | `/api/v1/auth/session`                  | Devuelve la sesión actual del dashboard.                    |
| `GET`    | `/api/v1/productos`                     | Lista los productos activos.                                |
| `GET`    | `/api/v1/productos/:id`                 | Obtiene un producto.                                        |
| `POST`   | `/api/v1/productos`                     | Crea un producto.                                           |
| `PATCH`  | `/api/v1/productos/:id`                 | Actualiza un producto.                                      |
| `DELETE` | `/api/v1/productos/:id`                 | Borrado lógico de un producto.                              |
| `GET`    | `/api/v1/ordenes`                       | Lista órdenes con filtros `estado`, `page` y `pageSize`.    |
| `GET`    | `/api/v1/ordenes/:id`                   | Obtiene una orden con el contrato camelCase canónico.       |
| `POST`   | `/api/v1/ordenes`                       | Crea una orden. Acepta `Idempotency-Key` opcional.          |
| `POST`   | `/api/v1/ordenes/:id/enviar`            | Pasa `confirmada -> enviada`; consume la reserva.           |
| `POST`   | `/api/v1/ordenes/:id/entregar`          | Pasa `enviada -> entregada`.                                |
| `POST`   | `/api/v1/ordenes/:id/cancelar`          | Cancela `pendiente` o `confirmada`; acepta `motivo`.        |
| `GET`    | `/api/v1/stock`                         | Lista las filas de stock.                                   |
| `GET`    | `/api/v1/stock/:productoId`             | Obtiene el stock de un producto.                            |
| `GET`    | `/api/v1/stock/:productoId/movimientos` | Historial de movimientos de un producto.                    |
| `POST`   | `/api/v1/stock/:productoId/ajustar`     | Ajusta el stock con un `delta` distinto de 0 y un `motivo`. |
| `GET`    | `/api/v1/stock/alertas`                 | Lista las alertas de stock bajo sin resolver.               |
| `PATCH`  | `/api/v1/stock/alertas/:id/resolver`    | Resuelve una alerta; 409 si el nivel sigue bajo.            |
| `GET`    | `/api/v1/obs/events/stream`             | Stream SSE de eventos.                                      |
| `GET`    | `/api/v1/obs/events`                    | Registro de eventos paginado con filtros.                   |
| `GET`    | `/api/v1/obs/sla/alerts`                | Alertas de SLA actuales.                                    |
| `GET`    | `/api/v1/obs/sla/ordenes`               | Filas de SLA de las órdenes.                                |

Existen alias en inglés para productos y órdenes: `/api/v1/products` y `/api/v1/orders` registran los
mismos handlers bajo el prefijo inglés. Los campos del payload de una orden son camelCase
(`creadaEn`, `lineas`, `moneda`, `total`); los valores de estado siguen siendo los del enum en
español.

Reglas de validación que conviene conocer: los precios tienen como máximo dos decimales y un tope
acotado, las monedas deben ser tres letras mayúsculas ISO 4217, las cantidades son enteros positivos
y los ajustes de stock con `delta=0` se rechazan. `Idempotency-Key` está scopeada por
`(operación, actor, clave)`: la misma clave se puede reutilizar para otra operación, dos clientes no
colisionan, un reintento con un body distinto devuelve 422 y un reintento con el mismo body devuelve
la respuesta guardada.

Rutas de administración y operación, todas proxeadas por nginx:

| Método | Ruta                                  | Propósito                                  |
| ------ | ------------------------------------- | ------------------------------------------ |
| `GET`  | `/admin/ordenes/dlq`                  | Jobs fallidos de `svc-ordenes`.            |
| `GET`  | `/admin/ordenes/dlq/stats`            | Conteo de jobs fallidos por tipo de error. |
| `POST` | `/admin/ordenes/dlq/:jobId/retry`     | Reintenta un job fallido.                  |
| `GET`  | `/admin/ordenes/outbox-dlq`           | Entregas fallidas del outbox.              |
| `POST` | `/admin/ordenes/outbox-dlq/:id/retry` | Reintenta una entrega del outbox.          |

Las mismas rutas `/admin/<servicio>/dlq` y `/admin/<servicio>/outbox-dlq` existen para `productos`,
`stock` y `obs`. Bull Board se registra en cada servicio en `/admin/queues`, pero la configuración de
nginx incluida no enruta esa ruta. Llega a ella con un port-forward o añade una location explícita de
nginx si necesitas la interfaz.

Health y documentación:

| Método | Ruta                                                                   | Propósito                                                    |
| ------ | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `GET`  | `/health`                                                              | Health agregado de `svc-obs` (consulta tres servicios).      |
| `GET`  | `/health/productos`, `/health/ordenes`, `/health/stock`, `/health/obs` | Health por servicio.                                         |
| `GET`  | `/health/ready`, `/health/live`                                        | Readiness y liveness de `svc-obs` a través de nginx.         |
| `GET`  | `/health/nginx`                                                        | Health de nginx.                                             |
| `GET`  | `/productos/docs`, `/ordenes/docs`, `/stock/docs`                      | Swagger UI, solo admin.                                      |
| `GET`  | `/metrics`                                                             | Métricas de Prometheus por servicio, solo en la red interna. |

Los probes de readiness están acotados a un segundo, así que una base o Redis caídos devuelven 503
en lugar de colgar la petición hasta el timeout del proxy.

## Seguridad

- nginx termina TLS, redirige HTTP a HTTPS y mantiene `/health*` en el puerto 80 para los probes.
- Las cookies de sesión son httpOnly, `SameSite=Strict` y `Secure` en producción. Las escrituras con
  sesión requieren el valor de doble envío `X-CSRF-Token`.
- Las API keys se comparan en tiempo constante y llevan scopes `read`, `write` o `admin`. Un `role`
  explícito no puede reclamar más privilegios que sus scopes; una clave de solo lectura no puede
  llegar a las rutas de administración ni a Swagger.
- El bypass de autenticación de desarrollo exige `NODE_ENV=development` **y**
  `ALLOW_DEV_AUTH=true`; el default falla cerrado.
- El arranque de producción falla cerrado si no hay API key ni `JWT_SECRET`. El overlay de producción
  también exige `REDIS_PASSWORD`.
- PostgreSQL y Redis están ligados a loopback en el stack local y los servicios de aplicación no los
  publican.
- El TLS interno de PostgreSQL y Redis no está implementado. Usa una red privada o un proveedor que
  termine TLS delante de esos servicios.

Consulta [SECURITY.md](SECURITY.md) para reportar y para la lista de endurecimiento, y
[docs/threat-model.md](docs/threat-model.md) para el análisis STRIDE.

## Observabilidad

- **Métricas**: cada servicio expone métricas de Prometheus en el endpoint interno `/metrics`. Las
  etiquetas de request usan la ruta registrada, nunca la URL cruda, para evitar explosiones de
  cardinalidad. Se exportan outbox pendiente/lag, totales de DLQ, errores del bus, clientes SSE,
  estado del pool y latencia de confirmación de órdenes.
- **Alertas**: `HighDLQGrowth`, `SLABreach`, `OutboxPending`, `OutboxLag`, `HighHttpErrorRate`,
  `HighLatencyP95`, `ServiceDown` y `ServiceTargetAbsent`, con tests unitarios de las reglas
  (`observability/prometheus/rules.test.yml`).
- **Logs**: Grafana Alloy descubre el stack Compose por el socket de Docker y envía stdout a Loki con
  las etiquetas `service`, `container` y `project`. Los paneles de logs de Grafana y el runbook usan
  esas etiquetas.
- **Trazas**: el colector OTel recibe OTLP y escribe en Tempo; activa `OTEL_ENABLED` y apunta
  `OTEL_EXPORTER_OTLP_ENDPOINT` al colector.
- **UI**: `make obs-up` levanta Prometheus, Alertmanager, Grafana, Loki, Alloy, Tempo y el colector.
  Requiere `GRAFANA_ADMIN_PASSWORD` y expone todo en loopback.

## Testing

```bash
npm ci
npm run build:packages

# Unit y contract, sin Docker (186 + 21 comprobaciones)
npm run test:unit

# Integración con testcontainers, requiere Docker (28 comprobaciones)
npm run test:integration --workspace=@erp/svc-ordenes
npm run test:integration --workspace=@erp/svc-stock
npm run test:integration --workspace=@erp/svc-productos
npm run test:integration --workspace=@erp/svc-obs

# Dashboard (29 comprobaciones)
npm --prefix dashboard ci
npm --prefix dashboard test
npm --prefix dashboard run build

# Todo lo anterior que puede correr en una máquina
make test-all
```

Los tests E2E necesitan un stack levantado:

```bash
docker compose up -d --build
bash scripts/export-dev-ca.sh
export ERP_BASE_URL=https://localhost
export ERP_API_KEY="$(grep '^ADMIN_API_KEY=' .env | cut -d= -f2-)"
npm run test:e2e
```

Los tests de chaos requieren el mismo stack y verifican que una caída de stock no pierde la orden y
que una caída de Redis no tumba los procesos:

```bash
bash tests/chaos/kill-stock.sh
bash tests/chaos/kill-redis.sh
```

El workflow de CI en [.github/workflows/ci.yml](.github/workflows/ci.yml) ejecuta lint, formato,
type-check, unit, contrato, integración, validación de Compose y observabilidad, E2E, tests del
dashboard, validación de manifiestos de Kubernetes, un job de carga nocturno y una auditoría de
dependencias. La suite y sus conteos actuales están en [docs/testing.md](docs/testing.md).

## Operación

```bash
make up            # stack base, en segundo plano
make prod-up       # overlay de producción; requiere REDIS_PASSWORD y certificados reales
make logs          # sigue los logs
make seed          # cinco productos determinísticos y sus filas de stock
make migrate       # aplica migraciones en los cuatro servicios de datos
make migrate-validate
make backup        # pg_dump de cada base y verificación del dump
make restore-drill BACKUP_DIR=./backups/<timestamp>
make compose-check # las siete combinaciones documentadas de Compose
```

El [runbook](docs/runbook.md) cubre reintento de DLQ, reintento del outbox DLQ, rollback de
migraciones, inspección de SLA, retención, backup y restore, escalado, pruebas de caos y
observabilidad. La [guía de despliegue](docs/deployment.md) cubre secretos, TLS y requisitos de un
orquestador.

## Límites y no objetivos

- Multi-tenancy, aislamiento por fila y configuración por tenant.
- OIDC, SSO, refresh tokens, registro por autoservicio y recuperación de contraseña.
- Conversión multi-moneda, tipos de cambio, impuestos y listas de precios por cliente.
- Múltiples almacenes, lotes, números de serie y cantidades fraccionarias.
- Event sourcing con reconstrucción de agregados. El proyecto mantiene outbox y registro de eventos,
  no un modelo event-sourced completo.
- Envíos parciales, devoluciones y pedidos pendientes de reposición.
- Un TTL para reservas activas. Una orden confirmada y nunca enviada mantiene su stock reservado;
  liberarlo requiere una decisión de producto y un evento nuevo.
- Scopes aplicados por ruta. Hoy los roles gobiernan las escrituras; los scopes solo derivan el rol.
- Point-in-time recovery en el repositorio. Usa snapshots del proveedor o archivado de WAL.
- Helm, un operator y una plataforma de Kubernetes gestionada. La base Kustomize y los overlays de
  [`deploy/k8s`](deploy/k8s) son un punto de partida, no una plataforma soportada; ver la
  [guía de Kubernetes](docs/kubernetes.md).
- Un directorio de usuarios de producción para el dashboard. `AUTH_USERS` es una lista en el
  entorno.
- Firma de imágenes y release etiquetado. El
  [workflow de release](.github/workflows/release.yml) publica imágenes en GHCR con SBOM y
  procedencia al crear un tag, pero no se ha cortado ningún release y las imágenes no están
  firmadas; ver [release](docs/release.md).
- Una topología multi-host o con bases gestionadas en el repositorio. El overlay de producción sigue
  siendo de un solo host.

## Estado de producción

El proyecto no está listo para producción tal como se entrega. El runtime soportado es un stack de
Compose de un solo host. El overlay de producción elimina el generador de certificados de desarrollo,
deja de publicar PostgreSQL y Redis en el host, exige secretos externos y `REDIS_PASSWORD`, y monta
certificados reales, pero el stack sigue usando contenedores locales de PostgreSQL y Redis y ejecuta
migraciones al arrancar. Eso sirve para una demo, una revisión o un despliegue pequeño de un solo
host, no para tráfico de clientes sin la lista de abajo.

Antes de un despliegue de producción, como mínimo:

1. Reemplaza todas las credenciales por defecto y define `NODE_ENV=production`; mantén
   `ALLOW_DEV_AUTH=false`.
2. Usa PostgreSQL 16 y Redis gestionados, una base por servicio de datos, con backups y un restore
   probado.
3. Usa `docker-compose.prod.yml`, monta un certificado TLS real en
   `${ERP_TLS_CERTS_DIR:-./certs}`, define `REDIS_PASSWORD` y mantén `certgen` fuera del perfil por
   defecto.
4. Guarda los secretos en un gestor de secretos o en un archivo referenciado por `*_FILE`.
5. Define `JWT_SECRET`, una de `ADMIN_API_KEY` o `API_KEYS`, y `AUTH_USERS` con hashes scrypt.
6. Define `ERP_CURRENCY` si no es USD.
7. Ejecuta las migraciones como job previo al despliegue y usa probes de readiness por servicio.
   El overlay de producción no añade ese job.
8. Configura el scraping de Prometheus, el pipeline Alloy/Loki y un endpoint OTLP si necesitas
   trazas.
9. Ejecuta los tests de integración, E2E, chaos y carga contra un entorno parecido a producción.
10. Revisa [ADR 016](docs/adr/016-despliegue-portable.md) y [SECURITY.md](SECURITY.md).

Los manifiestos Kustomize se renderizan y validan contra esquemas en CI, y su ruta de imágenes
coincide con el workflow de release, pero no se han aplicado a un clúster real. El workflow de
release todavía no se ha ejecutado en GitHub Actions.

## Documentación

- [Índice de documentación](docs/README.md)
- [Configuración](docs/configuration.md)
- [Arquitectura](docs/architecture.md)
- [Despliegue](docs/deployment.md)
- [Kubernetes](docs/kubernetes.md)
- [Release](docs/release.md)
- [Desarrollo](docs/development.md)
- [Testing](docs/testing.md)
- [Runbook](docs/runbook.md)
- [SLOs](docs/slo.md)
- [Threat model](docs/threat-model.md)
- [ADRs](docs/adr/)

## Contribuir

Lee [CONTRIBUTING.md](CONTRIBUTING.md) y [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Los problemas de
seguridad se reportan por [SECURITY.md](SECURITY.md), no en un issue público. Para dudas de uso y
soporte acotado, consulta [SUPPORT.md](SUPPORT.md). Los cambios se registran en
[CHANGELOG.md](CHANGELOG.md).

El proyecto tiene licencia MIT. Consulta [LICENSE](LICENSE).
