/// <reference types="vite/client" />
import { useMemo, useState } from "react";
import { useStockAlerts, useStockLevels, type StockLevelItem } from "../hooks/useStock.js";
import { Card, CardHeader, CardTitle, CardContent } from "../components/ui/card.js";
import { StockLevelChart } from "../components/StockLevelChart.js";
import { StockAlerts } from "../components/StockAlerts.js";
import { TableSkeleton } from "../components/ui/skeleton.js";
import { useI18n } from "../i18n/index.js";
import { formatTime } from "../lib/format.js";

const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";
const PAGE_SIZE = 50;

export function StockPage() {
  const [page, setPage] = useState(1);
  const { t, locale } = useI18n();
  const levelsQuery = useStockLevels(API_BASE, page, PAGE_SIZE);
  const alertsQuery = useStockAlerts(API_BASE);
  const meta = levelsQuery.data?.meta;
  const rows = levelsQuery.data?.data ?? [];

  // The stock endpoint returns quantities; the threshold belongs to the active
  // alert. Merge it here so the table and the chart can flag low rows.
  const thresholdByProduct = useMemo(
    () => new Map((alertsQuery.data ?? []).map((alert) => [alert.productoId, alert.umbral])),
    [alertsQuery.data]
  );
  const levels: StockLevelItem[] = useMemo(
    () =>
      rows.map((row) => {
        const umbral = thresholdByProduct.get(row.productoId);
        return umbral === undefined ? row : { ...row, umbral };
      }),
    [rows, thresholdByProduct]
  );

  return (
    <div className="space-y-4 p-4">
      <StockLevelChart levels={levels} />

      <Card>
        <CardHeader className="flex flex-row items-baseline justify-between">
          <CardTitle>
            {t("stock.title")}
            {meta ? (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {t("stock.total", { total: meta.total })}
              </span>
            ) : null}
          </CardTitle>
          {meta && meta.totalPages > 1 ? (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                className="rounded border px-2 py-1 disabled:opacity-40"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                disabled={page <= 1}
                aria-label={t("stock.prevAria")}
              >
                {t("stock.prev")}
              </button>
              <span className="text-muted-foreground">
                {t("stock.pageInfo", {
                  page: meta.page,
                  totalPages: meta.totalPages,
                })}
              </span>
              <button
                type="button"
                className="rounded border px-2 py-1 disabled:opacity-40"
                onClick={() => setPage((current) => Math.min(meta.totalPages, current + 1))}
                disabled={page >= meta.totalPages}
                aria-label={t("stock.nextAria")}
              >
                {t("stock.next")}
              </button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="p-0">
          {levelsQuery.isLoading ? (
            <TableSkeleton rows={6} ariaLabel={t("stock.loadingAria")} />
          ) : levelsQuery.error ? (
            <div className="p-4 text-sm text-red-400">
              <p>
                {t("stock.error")}: {(levelsQuery.error as Error).message}
              </p>
              <button
                type="button"
                className="mt-2 text-xs text-primary underline"
                onClick={() => void levelsQuery.refetch()}
              >
                {t("common.retry")}
              </button>
            </div>
          ) : levels.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">{t("stock.empty")}</p>
          ) : (
            <div className="max-h-[500px] overflow-auto">
              <table className="w-full">
                <caption className="sr-only">{t("stock.tableCaption")}</caption>
                <thead className="sticky top-0 bg-card">
                  <tr className="border-b">
                    {[
                      t("stock.column.sku"),
                      t("stock.column.available"),
                      t("stock.column.reserved"),
                      t("stock.column.threshold"),
                      t("stock.column.updated"),
                    ].map((header) => (
                      <th
                        key={header}
                        scope="col"
                        className="px-4 py-2 text-left text-xs text-muted-foreground"
                      >
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {levels.map((row) => {
                    const low = row.umbral !== undefined && row.disponible <= row.umbral;
                    return (
                      <tr key={row.productoId} className="border-b hover:bg-accent/30">
                        <td className="px-4 py-2 font-mono text-xs">{row.sku}</td>
                        <td
                          className={
                            low
                              ? "px-4 py-2 text-xs font-semibold text-red-400"
                              : "px-4 py-2 text-xs"
                          }
                        >
                          {row.disponible}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">{row.reservado}</td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">
                          {row.umbral ?? t("common.notAvailable")}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground">
                          {row.actualizadoEn
                            ? formatTime(row.actualizadoEn, locale)
                            : t("common.notAvailable")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <StockAlerts apiBase={API_BASE} />
    </div>
  );
}
