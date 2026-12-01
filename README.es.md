# Inventory ERP

Sistema de inventario orientado a eventos, construido con Node.js, TypeScript, Fastify, PostgreSQL,
Redis y BullMQ. Gestiona catálogo de productos, órdenes, reservas de stock, un registro de eventos y
un dashboard en tiempo real.

[Read in English](README.md)

![Node >= 22](https://img.shields.io/badge/node-%3E%3D22-339933)
![License MIT](https://img.shields.io/badge/license-MIT-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6)

Es una implementación de referencia, no un producto listo para usar. Resulta útil para estudiar o
extender un sistema de servicios pequeño con outbox transaccional, una máquina de estados explícita
para órdenes, entrega de eventos al menos una vez y un stack local funcional. Lee
[Estado de producción](#estado-de-producción) antes de desplegarlo.

## Qué hace

- Catálogo de productos con SKU único, precio, unidad y snapshot de moneda ISO 4217.
- Órdenes con máquina de estados en el servidor, validación de precio contra una proyección local
  del catálogo y totales calculados en el servidor.
- Reservas de stock, alertas de stock bajo, historial de movimientos y eventos de ciclo de vida
  idempotentes.
- Ciclo de la orden `pendiente -> confirmada -> enviada -> entregada`, con cancelación antes del
  envío.
- Dashboard con vistas de órdenes, alertas de stock, vista de SLA y un flujo de eventos en vivo por
  SSE.
- Métricas de Prometheus, trazas opcionales con OpenTelemetry, un stack de Grafana de demostración y
  un correlation ID en cada petición.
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
una Idempotency-Key fija.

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

### Flujo de una orden

1. `POST /api/v1/ordenes` valida el body y la proyección local del catálogo. El servidor calcula el
   total en centavos enteros, toma un snapshot de `moneda` y escribe la orden, sus líneas y
   `orden.creada` en el outbox dentro de una transacción.
2. `svc-stock` consume `orden.creada` y reserva cada línea. Publica `stock.reservado` y, si alguna
   línea no tiene stock, `stock.insuficiente`.
3. `svc-ordenes` pasa la orden a `confirmada` o `cancelada` cuando consume el resultado de stock.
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
| `ADMIN_API_KEY` o `API_KEYS` | vacío                           | Obligatorio: al menos 32 caracteres por clave    |
| `JWT_SECRET`                 | vacío                           | Obligatorio: al menos 32 caracteres              |
| `AUTH_USERS`                 | vacío                           | Obligatorio para el login del dashboard          |
| `SESSION_COOKIE_SECURE`      | `true` en producción            | Mantener `true` detrás de TLS                    |
| `EVENT_BUS_SERVICES`         | `svc-ordenes,svc-stock,svc-obs` | Cambiar solo con un worker que consuma           |
| `SSE_ADAPTER`                | `memory`                        | `redis` con más de una réplica de `svc-obs`      |
| `STOCK_ALERTA_UMBRAL`        | `10`                            | Umbral de stock bajo; global, no por SKU         |
| `RETENTION_DAYS`             | `90`                            | Ventana de retención de eventos y outbox         |
| `OTEL_ENABLED`               | vacío                           | `true` con un endpoint OTLP para exportar trazas |

Los servicios aceptan `DATABASE_URL_FILE`, `ADMIN_API_KEY_FILE`, `API_KEYS_FILE`, `AUTH_USERS_FILE`,
`JWT_SECRET_FILE` y `REDIS_PASSWORD_FILE` cuando la variable plana está vacía. Así evita el overlay
de secretos externos poner valores en el archivo de Compose.

`ERP_CURRENCY` es una configuración de una sola moneda. Los archivos de Compose la interpolan como
`${ERP_CURRENCY:-USD}`, así que el default es `USD`. Un despliegue con otra moneda define
`ERP_CURRENCY` en su entorno o en su manifiesto de despliegue.

## API

Todas las rutas salvo el login están detrás de autenticación. Usa `X-Api-Key` en scripts, o la cookie
de sesión más `X-CSRF-Token` en el dashboard. Los roles son `admin`, `operador` y `lector`. Las rutas
de lectura requieren autenticación; las escrituras requieren `admin` u `operador`; las superficies
de administración requieren `admin`.

| Método   | Ruta                                    | Propósito                                                |
| -------- | --------------------------------------- | -------------------------------------------------------- |
| `POST`   | `/api/v1/auth/login`                    | Valida `AUTH_USERS` y fija las cookies de sesión y CSRF. |
| `POST`   | `/api/v1/auth/logout`                   | Borra las cookies de sesión.                             |
| `GET`    | `/api/v1/auth/session`                  | Devuelve la sesión actual del dashboard.                 |
| `GET`    | `/api/v1/productos`                     | Lista los productos activos.                             |
| `GET`    | `/api/v1/productos/:id`                 | Obtiene un producto.                                     |
| `POST`   | `/api/v1/productos`                     | Crea un producto.                                        |
| `PATCH`  | `/api/v1/productos/:id`                 | Actualiza un producto.                                   |
| `DELETE` | `/api/v1/productos/:id`                 | Borrado lógico de un producto.                           |
| `GET`    | `/api/v1/ordenes`                       | Lista órdenes con filtros `estado`, `page` y `pageSize`. |
| `GET`    | `/api/v1/ordenes/:id`                   | Obtiene una orden con el contrato camelCase canónico.    |
| `POST`   | `/api/v1/ordenes`                       | Crea una orden. Acepta `Idempotency-Key` opcional.       |
| `POST`   | `/api/v1/ordenes/:id/enviar`            | Pasa `confirmada -> enviada`; consume la reserva.        |
| `POST`   | `/api/v1/ordenes/:id/entregar`          | Pasa `enviada -> entregada`.                             |
| `POST`   | `/api/v1/ordenes/:id/cancelar`          | Cancela `pendiente` o `confirmada`; acepta `motivo`.     |
| `GET`    | `/api/v1/stock`                         | Lista las filas de stock.                                |
| `GET`    | `/api/v1/stock/:productoId`             | Obtiene el stock de un producto.                         |
| `GET`    | `/api/v1/stock/:productoId/movimientos` | Historial de movimientos de un producto.                 |
| `POST`   | `/api/v1/stock/:productoId/ajustar`     | Ajusta el stock con un `delta` y un `motivo`.            |
| `GET`    | `/api/v1/stock/alertas`                 | Lista las alertas de stock bajo sin resolver.            |
| `PATCH`  | `/api/v1/stock/alertas/:id/resolver`    | Marca una alerta como resuelta.                          |
| `GET`    | `/api/v1/obs/events/stream`             | Stream SSE de eventos.                                   |
| `GET`    | `/api/v1/obs/events`                    | Registro de eventos paginado con filtros.                |
| `GET`    | `/api/v1/obs/sla/alerts`                | Alertas de SLA actuales.                                 |
| `GET`    | `/api/v1/obs/sla/ordenes`               | Filas de SLA de las órdenes.                             |

Existen alias en inglés para productos y órdenes: `/api/v1/products` y `/api/v1/orders` registran los
mismos handlers bajo el prefijo inglés. Los campos del payload de una orden son camelCase
(`creadaEn`, `lineas`, `moneda`, `total`); los valores de estado siguen siendo los del enum en
español.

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

`Idempotency-Key` está scopeada por `(operación, actor, clave)`. La misma clave se puede reutilizar
para otra operación, y dos clientes no colisionan. Un reintento con un body distinto devuelve 422. Un
reintento con el mismo body devuelve la respuesta guardada.

## Seguridad

- nginx termina TLS, redirige HTTP a HTTPS y mantiene `/health*` en el puerto 80 para los probes.
- Las cookies de sesión son httpOnly, `SameSite=Strict` y `Secure` en producción. Las escrituras con
  sesión requieren el valor de doble envío `X-CSRF-Token`.
- Las API keys se comparan en tiempo constante y llevan scopes `read`, `write` o `admin`. Una clave
  de solo lectura no puede llegar a las rutas de administración ni a Swagger.
- El arranque de producción falla cerrado si no hay API key ni `JWT_SECRET`.
- PostgreSQL y Redis están ligados a loopback en el stack local y los servicios de aplicación no los
  publican.
- El TLS interno de PostgreSQL y Redis no está implementado. Usa una red privada o un proveedor que
  termine TLS delante de esos servicios.

Consulta [SECURITY.md](SECURITY.md) para reportar y para la lista de endurecimiento, y
[docs/threat-model.md](docs/threat-model.md) para el análisis STRIDE.

## Testing

```bash
npm ci
npm run build:packages

# Unit y contract, sin Docker
npm run test:unit

# Integración con testcontainers, requiere Docker
npm run test:integration --workspace=@erp/svc-ordenes
npm run test:integration --workspace=@erp/svc-stock
npm run test:integration --workspace=@erp/svc-productos

# Dashboard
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

El workflow de CI en [.github/workflows/ci.yml](.github/workflows/ci.yml) ejecuta lint y formato,
type-check, tests unitarios y de contrato, tests de integración, validación de Compose, E2E, tests
del dashboard, un job de carga nocturno y una auditoría de dependencias. La suite y sus conteos
actuales están en [docs/testing.md](docs/testing.md).

## Operación

```bash
make up            # stack base, en segundo plano
make logs          # sigue los logs
make seed          # cinco productos determinísticos y sus filas de stock
make migrate       # aplica migraciones en los cuatro servicios de datos
make migrate-validate
make backup        # pg_dump de cada base y verificación del dump
make restore-drill BACKUP_DIR=./backups/<timestamp>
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
Compose de un solo host con credenciales de desarrollo, una autoridad certificadora local y
migraciones en el proceso de arranque. Eso sirve para una demo, una revisión o un entorno de
desarrollo, no para tráfico de clientes.

Antes de un despliegue de producción, como mínimo:

1. Reemplaza todas las credenciales por defecto y define `NODE_ENV=production`.
2. Usa PostgreSQL 16 y Redis gestionados, una base por servicio de datos, con backups y un restore
   probado.
3. Usa `docker-compose.prod.yml`, monta un certificado TLS real en
   `${ERP_TLS_CERTS_DIR:-./certs}` y mantén `certgen` fuera del perfil por defecto.
4. Guarda los secretos en un gestor de secretos o en un archivo referenciado por `*_FILE`.
5. Define `JWT_SECRET`, una de `ADMIN_API_KEY` o `API_KEYS`, y `AUTH_USERS` con hashes scrypt.
6. Define `ERP_CURRENCY` si no es USD.
7. Ejecuta las migraciones como job previo al despliegue y usa probes de readiness por servicio.
   El overlay de producción no añade ese job.
8. Configura el scraping de Prometheus, la recolección de logs y un endpoint OTLP si necesitas
   trazas.
9. Ejecuta los tests de integración, E2E y carga contra un entorno parecido a producción.
10. Revisa [ADR 016](docs/adr/016-despliegue-portable.md) y [SECURITY.md](SECURITY.md).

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
