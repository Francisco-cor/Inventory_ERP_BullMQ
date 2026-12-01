import { CatalogProjectionMismatchError } from "./catalog-policy.js";

/**
 * Una orden tiene una sola moneda. Si las líneas no traen moneda (proyección
 * antigua, evento de un productor previo, fixture) se usa la moneda configurada
 * del despliegue, nunca un `"USD"` fijo.
 */
export function resolveCurrency(
  monedas: ReadonlyArray<string | null | undefined>,
  fallback: string
): string {
  const currencies = new Set(monedas.filter((value): value is string => Boolean(value)));
  if (currencies.size > 1) {
    throw new CatalogProjectionMismatchError(
      "Las líneas usan monedas distintas; una orden debe tener una sola moneda"
    );
  }
  return [...currencies][0] ?? fallback;
}
