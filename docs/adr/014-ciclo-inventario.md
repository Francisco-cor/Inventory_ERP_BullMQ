# ADR 014: Inventory lifecycle and reservation consumption

- **Status:** Proposed
- **Date:** 2026-11-28
- **Deciders:** Project maintainers
- **Related:** [ADR 002](002-state-machine-ordenes.md), [ADR 006](006-outbox-pattern.md), [ADR 013](013-dinero-y-moneda.md)

## Context

An order originally moved through `pendiente`, `confirmada`, and `cancelada`. `svc-stock`
reserved quantity when it consumed `orden.creada`, wrote a row in `reservas` with
`estado = 'activa'`, incremented `stock.reservado`, and decremented `stock.disponible`. Nothing
consumed the reservation when an order was confirmed, so `reservado` never returned to zero for a
successful order and the ledger did not record the sale. There was also no shipping step, no
uniqueness constraint on reservations, and the stock movement history was readable without
authentication.

The domain workstream merged a corrected lifecycle into `main` on 2026-11-28. The state machine in
[`services/svc-ordenes/src/domain/orden.statemachine.ts`](../../services/svc-ordenes/src/domain/orden.statemachine.ts)
now permits:

```text
pendiente  -> confirmada | cancelada
confirmada -> enviada | cancelada
enviada    -> entregada
entregada  -> terminal
cancelada  -> terminal
```

## Decision

1. Keep the extended order lifecycle: `pendiente -> confirmada -> enviada -> entregada`.
   Cancellation is allowed from `pendiente` and `confirmada`, and not after shipping. The state
   machine remains the only place that lists valid transitions.
2. Reserve on order creation, consume the reservation when the order is marked as shipped, and
   release it when the order is cancelled before shipping. A consumed reservation decreases
   `reservado` and records a `consumo` movement in the stock ledger. A released reservation returns
   the quantity to `disponible` and records a `liberacion` movement. The reservation state becomes
   `consumida` or `liberada`.
3. Enforce one active reservation per `(orden_id, producto_id)` and make the consume and release
   operations idempotent. A repeated event must not decrement or increment stock twice.
4. Add explicit ship and deliver endpoints with the same role checks as the other write endpoints.
   This ADR does not add partial shipments, returns, or backorders.
5. Persist cancellation metadata: reason, actor, and timestamp. The actor comes from the
   authenticated principal, not from the request body.
6. Keep stock quantities as integers and one logical stock row per product. Multiple warehouses,
   lots, serial numbers, and fractional quantities remain out of scope.
7. Require authentication on the stock movement history. It is internal inventory data, not a
   public read surface.

## API contract

The lifecycle endpoints are:

| Method | Path                           | Allowed from              | Effect                                                                                 |
| ------ | ------------------------------ | ------------------------- | -------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/ordenes/:id/enviar`   | `confirmada`              | Sets `enviada_en`; publishes `orden.enviada`; stock consumes the reservation.          |
| `POST` | `/api/v1/ordenes/:id/entregar` | `enviada`                 | Sets `entregada_en`; publishes `orden.entregada`.                                      |
| `POST` | `/api/v1/ordenes/:id/cancelar` | `pendiente`, `confirmada` | Stores reason, actor, and `cancelada_en`; publishes `orden.cancelada`; stock releases. |

All three accept an optional `Idempotency-Key` scoped by `(operation, actor, key)`. A transition
from the wrong state returns 409. The canonical order response includes `estado`, `lineas`,
`total`, `moneda`, `creadaEn`, `actualizadaEn`, and the timestamps that apply to the state.

## Implementation status

Status after the domain update merged on 2026-11-28:

| Item                                      | Status                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------- |
| `enviada` and `entregada` states          | Implemented                                                                       |
| Ship and deliver endpoints                | Implemented                                                                       |
| Cancellation only before shipping         | Implemented                                                                       |
| Reservation consumption on shipment       | Implemented; `stock.reservado` is decremented and a `consumo` movement is written |
| Reservation release on cancellation       | Implemented                                                                       |
| One active reservation per order/product  | Implemented; partial unique index                                                 |
| Cancellation reason, actor, timestamp     | Implemented; `motivo_cancelacion`, `cancelada_por`, `cancelada_en`                |
| Auth on movement history                  | Implemented; `requireAuth`                                                        |
| Idempotency scoped by actor and operation | Implemented for create, ship, deliver, cancel, and stock adjustments              |
| Partial shipments and returns             | Not planned; deferred                                                             |
| Warehouse, lot, and fractional quantities | Not planned; deferred                                                             |

Status verified against `main` at `14c6d95`, the merge of the domain workstream. The code and its
tests are authoritative if this table and the implementation diverge.

## Consequences

- The order enum gained `enviada` and `entregada`, and `ordenes` gained `enviada_en`,
  `entregada_en`, `cancelada_en`, `motivo_cancelacion`, `cancelada_por`, `moneda`, and line
  `unidad`. The reservation table gained `consumida_en` and a partial unique index.
- `svc-ordenes`, `svc-stock`, the event schemas in
  [`packages/event-bus/src/schemas.ts`](../../packages/event-bus/src/schemas.ts), and
  [`packages/shared-types`](../../packages/shared-types/src/index.ts) changed together.
- `stock.consumido` is a new event. Consumers that switch on event names must handle it.
- The dashboard needs actions for ship, deliver, and cancel, with state-aware buttons and role
  checks. That work is separate.
- E2E tests cover the full lifecycle, including stock consumption and cancellation before and after
  shipment. Chaos tests should verify that a repeated event does not consume twice.
- Reports built on `movimientos_stock` now see `consumo` entries. Retention must keep the ledger,
  as described in [ADR 007](007-retencion-datos.md).

## Alternatives considered

- **Consume the reservation when the order is confirmed.** Simpler, but it treats confirmation as
  shipment and loses the time between packing and dispatch. The stock would look sold before it
  leaves. Rejected.
- **Drop reservations and decrement stock directly on order creation.** This avoids the state but
  removes the ability to release without compensating arithmetic. Rejected.
- **Add partial shipments now.** The current line model has no shipment entity, no carrier, and no
  package tracking. A correct implementation is larger than this increment. Deferred.
- **Support multiple warehouses and lots.** This changes the stock primary key and the reservation
  model. It is a separate product decision. Deferred.
