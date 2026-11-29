/// <reference types="vite/client" />
import { useStockAlerts } from "../hooks/useStock.js";
import { Card, CardHeader, CardTitle, CardContent } from "../components/ui/card.js";
import { StockLevelChart } from "../components/StockLevelChart.js";
import { TableSkeleton } from "../components/ui/skeleton.js";
import { useI18n } from "../i18n/index.js";
import { formatTime } from "../lib/format.js";

const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";

export function StockPage() {
  const { data: alerts = [], isLoading } = useStockAlerts(API_BASE);
  const { t, locale } = useI18n();

  return (
    <div className="p-4 space-y-4">
      <StockLevelChart alerts={alerts} />
      <Card>
        <CardHeader>
          <CardTitle>{t("stock.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <TableSkeleton rows={4} ariaLabel={t("stock.loadingAria")} />
          ) : (
            <div className="space-y-2">
              {alerts.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{t("stock.empty")}</p>
              ) : (
                alerts.map((a) => (
                  <div key={a.id} className="flex justify-between border-b py-2 text-sm">
                    <span className="font-mono text-xs">{a.sku}</span>
                    <span className={a.nivelActual <= a.umbral ? "text-red-400" : "text-green-400"}>
                      {a.nivelActual} / {a.umbral}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {a.resuelta ? t("stock.resolved") : t("stock.active")} ·{" "}
                      {formatTime(a.creadaEn, locale)}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
