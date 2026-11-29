# ADR 013: Money representation and currency

- **Status:** Proposed
- **Date:** 2026-11-28
- **Deciders:** Project maintainers
- **Related:** [ADR 002](002-state-machine-ordenes.md), [ADR 006](006-outbox-pattern.md)

## Context

Before the domain contract update that merged on 2026-11-28, the order domain used JavaScript
numbers for prices and totals without an explicit currency. The database stored `total` and
`precio_unitario` as `NUMERIC(14,2)` and computed `subtotal` as `cantidad * precio_unitario` in
PostgreSQL. The HTTP schema accepted a unit price up to 100,000,000 and a quantity up to
1,000,000, so a valid request could exceed the range of `NUMERIC(14,2)` and fail with a 500 instead
of a validation error. The dashboard formatted amounts with a fixed dollar sign, and an order line
snapshotted the SKU and price but not the product unit or currency.

The project is single-currency by design. Multi-currency conversion, taxes, and price lists per
customer are out of scope. The merged contract keeps that scope while making the currency explicit
and the money bounds enforceable.

The relevant code is:

- [`services/svc-ordenes/src/domain/money.ts`](../../services/svc-ordenes/src/domain/money.ts)
- [`services/svc-ordenes/src/domain/orden.mapper.ts`](../../services/svc-ordenes/src/domain/orden.mapper.ts)
- [`services/svc-ordenes/src/routes/ordenes.ts`](../../services/svc-ordenes/src/routes/ordenes.ts)
- [`services/svc-ordenes/migrations/011_order_lifecycle.sql`](../../services/svc-ordenes/migrations/011_order_lifecycle.sql)
- [`services/svc-ordenes/migrations/012_catalog_currency_unit.sql`](../../services/svc-ordenes/migrations/012_catalog_currency_unit.sql)
- [`services/svc-productos/migrations/008_currency.sql`](../../services/svc-productos/migrations/008_currency.sql)
- [`packages/env/src/index.ts`](../../packages/env/src/index.ts)
- [`packages/shared-types/src/index.ts`](../../packages/shared-types/src/index.ts)

## Decision

1. Perform money arithmetic in integer minor units with `BigInt` in the domain. Persist amounts as
   `NUMERIC(14,2)`, which keeps the database portable and the values inside the safe integer range
   when read back. Do not use binary floating point for arithmetic or validation.
2. Add a currency code to every monetary value that crosses a boundary. The code is an ISO 4217
   alpha-3 string supplied by `ERP_CURRENCY`, defaulting to `USD`. Validate it at startup, accept
   lowercase input by uppercasing it, and snapshot the result per product and per order.
3. Snapshot `moneda` and `unidad` on each order line. The order keeps the values that were quoted
   when it was created, even if the product changes later.
4. Define explicit limits for line subtotal and order total and reject out-of-range values with 400
   before the database is called. The maximum is the largest value that fits `NUMERIC(14,2)`:
   `999999999999.99`.
5. Serialize an order with one mapper: camelCase fields, ISO timestamps, `total` as a major-unit
   JSON number, and `moneda` as the ISO 4217 code. Each line carries numeric `precioUnitario` and
   `subtotal`, plus the unit snapshot. List, detail, create, and lifecycle responses share the same
   shape.
6. Do not add currency conversion, exchange rates, or multi-currency orders in this iteration. A
   deployment sets one currency through `ERP_CURRENCY`.

## Implementation status

Status after the domain update merged on 2026-11-28:

| Item                                      | Status                                                         |
| ----------------------------------------- | -------------------------------------------------------------- |
| Integer minor units and explicit bounds   | Implemented in `money.ts`                                      |
| `ERP_CURRENCY` ISO 4217 validation        | Implemented; default `USD`                                     |
| Currency snapshot on products             | Implemented; `productos.moneda`                                |
| Currency and unit snapshot on order lines | Implemented; `ordenes.moneda` and `lineas_orden.unidad`        |
| Bounds that produce 400, not 500          | Implemented; `MoneyOverflowError` maps to a validation error   |
| One HTTP serializer for orders            | Implemented in `orden.mapper.ts`; camelCase and ISO dates      |
| Dashboard locale formatting               | Not implemented; the UI still prints a fixed dollar sign       |
| `ERP_CURRENCY` passed by Compose          | Not implemented; the Compose stack runs with the `USD` default |
| Multi-currency conversion                 | Not planned; deferred                                          |

Status verified against `main` at `14c6d95`, the merge of the domain workstream. The code and its
tests are authoritative if this table and the implementation diverge.

## Consequences

- The schema migrations add `moneda` to `productos` and `ordenes`, and `unidad` to order lines.
  Existing rows backfill to `USD` and `unidad`.
- The order event payloads changed. `orden.creada` carries `moneda` and the unit snapshot.
  Consumers that read prices were updated in the same release.
- The order response shape changed from database rows to camelCase `Orden` objects. Clients that
  parsed `creada_en` or `lineas` from the old response must migrate. The changelog must call this
  out as a breaking change.
- The dashboard still needs `Intl.NumberFormat` and the currency from the API instead of a
  hardcoded symbol. That is a follow-up.
- Tests cover rounding, bounds, and serialization at the edges. Do not rely on floating point
  equality.
- A deployment that uses a non-USD currency must inject `ERP_CURRENCY` into each service
  environment. The Compose files do not interpolate it yet.

## Alternatives considered

- **Keep JavaScript numbers and widen the columns.** This hides the floating point problem and
  leaves rounding undefined. Rejected.
- **Use a decimal library.** Correct, but it adds a runtime dependency to every service and still
  needs a storage and serialization decision. Integer minor units are simpler for this domain.
- **Store formatted strings.** This makes arithmetic and validation worse and pushes parsing to
  every consumer. Rejected.
- **Add multi-currency now.** The product has no exchange-rate source, no price lists, and no
  accounting requirements. A single deployment currency is enough. Deferred.
