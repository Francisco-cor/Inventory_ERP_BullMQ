/// <reference types="vite/client" />
import { useProducts } from "../hooks/useStock.js";
import { Card, CardHeader, CardTitle, CardContent } from "../components/ui/card.js";
import { TableSkeleton } from "../components/ui/skeleton.js";
import { Badge } from "../components/ui/badge.js";
import { useI18n } from "../i18n/index.js";
import { formatMoney } from "../lib/format.js";
import type { Product } from "../types.js";

const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";

export function ProductsPage() {
  const {
    data: products = [],
    isLoading,
    error,
  } = useProducts(API_BASE) as {
    data: Product[];
    isLoading: boolean;
    error: Error | null;
  };
  const { t, locale } = useI18n();

  return (
    <div className="p-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("products.title", { count: products.length })}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <TableSkeleton rows={6} ariaLabel={t("products.loadingAria")} />
          ) : error ? (
            <p className="p-4 text-sm text-red-400">
              {t("products.error")}: {error.message}
            </p>
          ) : products.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">{t("products.empty")}</p>
          ) : (
            <div className="max-h-[500px] overflow-auto">
              <table className="w-full">
                <thead className="sticky top-0 bg-card">
                  <tr className="border-b">
                    {[
                      t("products.column.sku"),
                      t("products.column.name"),
                      t("products.column.price"),
                      t("products.column.unit"),
                    ].map((h) => (
                      <th key={h} className="px-4 py-2 text-left text-xs text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => (
                    <tr key={p.id} className="border-b hover:bg-accent/30">
                      <td className="px-4 py-2 text-xs font-mono">{p.sku}</td>
                      <td className="px-4 py-2 text-xs">{p.nombre}</td>
                      <td className="px-4 py-2 text-xs">
                        {formatMoney(Number(p.precio), p.moneda, locale)}
                      </td>
                      <td className="px-4 py-2">
                        <Badge variant="secondary">{p.unidad}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
