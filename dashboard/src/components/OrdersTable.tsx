import { useNavigate } from "react-router-dom";
import { useOrdersSla } from "../hooks/useOrders.js";
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card.js";
import { Badge } from "./ui/badge.js";
import { TableSkeleton } from "./ui/skeleton.js";
import { cn } from "../lib/utils.js";
import { useI18n, type TranslationKey } from "../i18n/index.js";
import { formatTime } from "../lib/format.js";

const ESTADO_COLOR: Record<string, string> = {
  pendiente: "text-[#e3b341] border-[#e3b341]",
  confirmada: "text-[#3fb950] border-[#3fb950]",
  enviada: "text-[#79c0ff] border-[#79c0ff]",
  entregada: "text-[#7ee787] border-[#7ee787]",
  cancelada: "text-[#f85149] border-[#f85149]",
  sla_warning: "text-[#ff6b6b] border-[#ff6b6b]",
};

const ESTADO_KEY: Record<string, TranslationKey> = {
  pendiente: "order.state.pendiente",
  confirmada: "order.state.confirmada",
  enviada: "order.state.enviada",
  entregada: "order.state.entregada",
  cancelada: "order.state.cancelada",
  sla_warning: "sla.state.warning",
};

interface Props {
  apiBase: string;
  slaWarningIds?: Set<string>;
}

export function OrdersTable({ apiBase, slaWarningIds }: Props) {
  const { data: ordenes = [], isLoading, error, refetch } = useOrdersSla(apiBase);
  const navigate = useNavigate();
  const { t, locale } = useI18n();

  const displayed = ordenes.map((o) => ({
    ...o,
    estadoSla:
      slaWarningIds?.has(o.ordenId) && o.estadoSla === "pendiente"
        ? ("sla_warning" as const)
        : o.estadoSla,
  }));

  if (error) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("orders.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-red-400">
            {t("orders.error")}: {(error as Error).message}
          </p>
          <button onClick={() => refetch()} className="mt-2 text-xs text-primary underline">
            {t("common.retry")}
          </button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-row items-baseline justify-between border-b bg-[#0d1117] py-3">
        <CardTitle>{t("orders.title")}</CardTitle>
        <span className="text-xs text-muted-foreground">{t("orders.subtitle")}</span>
      </CardHeader>
      <CardContent className="p-0">
        {isLoading ? (
          <TableSkeleton rows={5} ariaLabel={t("orders.loadingAria")} />
        ) : displayed.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("orders.empty")}</p>
        ) : (
          <div className="max-h-[340px] overflow-y-auto">
            <table className="w-full border-collapse">
              <caption className="sr-only">{t("orders.tableCaption")}</caption>
              <thead className="sticky top-0 bg-card">
                <tr className="border-b">
                  {[
                    t("orders.column.id"),
                    t("orders.column.state"),
                    t("orders.column.created"),
                    t("orders.column.duration"),
                  ].map((h) => (
                    <th
                      key={h}
                      scope="col"
                      className="px-4 py-2 text-left text-xs text-muted-foreground"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayed.map((o) => {
                  const isSla = o.estadoSla === "sla_warning";
                  return (
                    <tr
                      key={o.ordenId}
                      role="link"
                      tabIndex={0}
                      aria-label={t("orders.openAria", { id: o.ordenId })}
                      onClick={() => navigate(`/ordenes/${o.ordenId}`)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          navigate(`/ordenes/${o.ordenId}`);
                        }
                      }}
                      className={cn(
                        "cursor-pointer border-b border-[#21262d] hover:bg-accent/50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                        isSla && "bg-red-950/20"
                      )}
                    >
                      <td className="px-4 py-2 text-xs">
                        <code className="text-xs">{o.ordenId.slice(0, 13)}…</code>
                      </td>
                      <td className="px-4 py-2">
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[10px] font-bold tracking-wider",
                            (isSla && ESTADO_COLOR.sla_warning) ??
                              ESTADO_COLOR[o.estadoSla] ??
                              "text-foreground",
                            isSla && "animate-pulse"
                          )}
                        >
                          {ESTADO_KEY[o.estadoSla] ? t(ESTADO_KEY[o.estadoSla]) : o.estadoSla}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 text-xs text-muted-foreground">
                        {formatTime(o.creadaEn, locale)}
                      </td>
                      <td
                        className={cn(
                          "px-4 py-2 text-xs",
                          isSla ? "text-red-400" : "text-muted-foreground"
                        )}
                      >
                        {o.duracionSegundos}s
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
  );
}
