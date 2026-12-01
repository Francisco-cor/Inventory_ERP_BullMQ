/// <reference types="vite/client" />
import { useMemo, useState, useCallback } from "react";
import { useSse } from "../hooks/useSse.js";
import { useOrdersSla } from "../hooks/useOrders.js";
import { useStockAlerts, useStockLevels } from "../hooks/useStock.js";
import { EventLog } from "../components/EventLog.js";
import { OrdersTable } from "../components/OrdersTable.js";
import { StockAlerts } from "../components/StockAlerts.js";
import { SlaChart } from "../components/SlaChart.js";
import { StockLevelChart } from "../components/StockLevelChart.js";
import { useToast } from "../components/ui/toast.js";
import { useI18n } from "../i18n/index.js";

const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";
const SSE_URL = `${API_BASE}/api/v1/obs/events/stream`;

export function DashboardPage() {
  const [slaWarningIds, setSlaWarningIds] = useState<Set<string>>(new Set());
  const { toast } = useToast();
  const { t } = useI18n();

  const handleSlaWarning = useCallback(
    (alert: { ordenId: string; creadaEn: string; segundosPendiente: number }) => {
      setSlaWarningIds((prev) => new Set([...prev, alert.ordenId]));
      toast({
        title: t("dashboard.slaWarningTitle"),
        description: t("dashboard.slaWarningDescription", {
          id: alert.ordenId.slice(0, 8),
          seconds: alert.segundosPendiente,
        }),
        variant: "destructive",
      });
    },
    [toast, t]
  );

  const { events, connected, clear } = useSse({ sseUrl: SSE_URL, onSlaWarning: handleSlaWarning });
  const { data: ordenes = [] } = useOrdersSla(API_BASE);
  const { data: alerts = [] } = useStockAlerts(API_BASE);
  const { data: stockPage } = useStockLevels(API_BASE, 1, 100);
  const thresholdByProduct = useMemo(
    () => new Map(alerts.map((alert) => [alert.productoId, alert.umbral])),
    [alerts]
  );
  const levels = useMemo(
    () =>
      (stockPage?.data ?? []).map((row) => {
        const umbral = thresholdByProduct.get(row.productoId);
        return umbral === undefined ? row : { ...row, umbral };
      }),
    [stockPage, thresholdByProduct]
  );

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="w-full">
        <EventLog events={events} connected={connected} onClear={clear} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SlaChart ordenes={ordenes} />
        <StockLevelChart levels={levels} limit={10} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_360px]">
        <OrdersTable apiBase={API_BASE} slaWarningIds={slaWarningIds} />
        <StockAlerts apiBase={API_BASE} />
      </div>
    </div>
  );
}
