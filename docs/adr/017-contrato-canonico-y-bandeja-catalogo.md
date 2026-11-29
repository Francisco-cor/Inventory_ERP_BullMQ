# ADR 017: Contrato canónico de recursos y bandeja de eventos de catálogo

- **Estado:** Aceptado
- **Fecha:** 2026-11-29
- **Decisores:** Mantenedores del proyecto
- **Relacionados:** [ADR 006](006-outbox-pattern.md), [ADR 013](013-dinero-y-moneda.md)

## Contexto

Órdenes ya devolvía un contrato camelCase único, pero productos y stock seguían exponiendo las
filas de PostgreSQL: `creado_en`, `actualizado_en`, `producto_id`, `nivel_actual` y precios como
cadena. El dashboard consumía `productoId`/`creadaEn` en las alertas y mostraba campos
`undefined`; cualquier cliente tipado con `@erp/shared-types` tampoco podía validar las respuestas.

En paralelo, la proyección de catálogo de órdenes aplicaba `producto.creado`,
`producto.actualizado` y `producto.eliminado` sin orden garantizado. Si un `actualizado` llegaba
antes que el `creado`, el consumidor lanzaba una excepción, agotaba los reintentos y acababa en la
DLQ. El cambio se perdía y la proyección conservaba precio o `activo` antiguos indefinidamente.

## Decisión

1. **Un mapper por recurso.** `mapProducto`, `mapStockItem`, `mapMovimientoStock` y
   `mapStockAlerta` producen las formas de `@erp/shared-types` (`Producto`, `StockItem`,
   `MovimientoStock`, `StockAlerta`): camelCase, fechas ISO y dinero numérico. Las rutas de lista,
   detalle, creación y actualización comparten el mapper; las columnas de la base no cruzan el
   borde HTTP.
2. **Timestamp del productor en los eventos.** `producto.creado`, `producto.actualizado` y
   `producto.eliminado` incluyen `actualizadoEn`, el instante de la fila que originó el evento. La
   proyección lo guarda en `source_updated_at` y descarta entregas anteriores al snapshot aplicado.
3. **Bandeja de entrada para eventos tempranos.** Si un `actualizado`/`eliminado` llega antes que
   el `creado`, se guarda en `catalogo_eventos_pendientes` dentro de la misma transacción que marca
   el evento como recibido. Cuando llega el `creado`, la proyección se crea y la bandeja se
   reproduce en orden de timestamp; los eventos inválidos se descartan con log en vez de bloquear
   la creación.
4. **Frescura opcional y versión de precio.** `CATALOG_MAX_STALENESS_MS` limita la antigüedad de
   `synced_at` (`0` lo desactiva, para no declarar obsoleto un producto sin cambios). El cliente
   puede enviar `versionPrecio` por línea: si la proyección avanzó a otra versión, la orden se
   rechaza con 409 en lugar de usarse con un precio distinto al cotizado.
5. **Retención acotada.** El job de retención borra entradas de la bandeja con más de siete días:
   o su `creado` nunca llegará, o el evento es irrecuperable.

## Consecuencias

- El contrato HTTP de productos y stock cambia de forma incompatible. El dashboard se actualiza en
  el mismo release y el CHANGELOG lo declara. Es un cambio MAJOR según la política de versiones.
- La proyección converge ante reordenaciones normales de BullMQ sin intervención manual. Sigue
  siendo at-least-once: la bandeja y `eventos_recibidos` evitan dobles efectos, no garantizan
  exactamente-una-vez.
- La antigüedad global no se puede medir sin un latido del productor; por eso el límite de frescura
  es opt-in y su docstring explica cuándo activarlo. Queda como mejora futura un heartbeat o una
  comprobación síncrona de versión.
- Una versión de precio repetida en dos actualizaciones del mismo instante se resuelve por
  `source_updated_at`; el orden exacto dentro de la misma transacción no está garantizado.
