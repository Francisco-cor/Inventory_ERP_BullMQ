/// <reference types="vite/client" />
import { useMemo, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { performOrderAction, useOrderDetail, useOrdersSla } from "../hooks/useOrders.js";
import { useSse } from "../hooks/useSse.js";
import { useAuth } from "../auth/AuthContext.js";
import { Card, CardHeader, CardTitle, CardContent } from "../components/ui/card.js";
import { Badge } from "../components/ui/badge.js";
import { Skeleton } from "../components/ui/skeleton.js";
import { Button } from "../components/ui/button.js";
import { Input } from "../components/ui/input.js";
import { useToast } from "../components/ui/toast.js";
import { useI18n, type TranslationKey } from "../i18n/index.js";
import { formatDateTime, formatMoney, formatNumber } from "../lib/format.js";
import { ApiError } from "../lib/api.js";
import type { OrderAction, OrderState } from "../types.js";

const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";
const SSE_URL = `${API_BASE}/api/v1/obs/events/stream`;

const STATE_KEY: Record<OrderState, TranslationKey> = {
  pendiente: "order.state.pendiente",
  confirmada: "order.state.confirmada",
  enviada: "order.state.enviada",
  entregada: "order.state.entregada",
  cancelada: "order.state.cancelada",
};

const STATE_COLOR: Record<OrderState, string> = {
  pendiente: "text-[#e3b341] border-[#e3b341]",
  confirmada: "text-[#3fb950] border-[#3fb950]",
  enviada: "text-[#79c0ff] border-[#79c0ff]",
  entregada: "text-[#7ee787] border-[#7ee787]",
  cancelada: "text-[#f85149] border-[#f85149]",
};

export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: order, isLoading, error } = useOrderDetail(API_BASE, id ?? null);
  const { data: slaRows = [] } = useOrdersSla(API_BASE);
  const { events } = useSse({ sseUrl: SSE_URL });
  const { user } = useAuth();
  const { toast } = useToast();
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<OrderAction | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");

  const relatedEvents = useMemo(
    () =>
      events.filter((e) => {
        const payload = e.payload as Record<string, unknown>;
        return (
          payload.ordenId === id ||
          (payload.orden as Record<string, unknown>)?.id === id ||
          payload.id === id
        );
      }),
    [events, id]
  );
  const sla = slaRows.find((row) => row.ordenId === id);

  const canOperate = user?.role === "admin" || user?.role === "operador";
  const canCancel =
    canOperate && order && (order.estado === "pendiente" || order.estado === "confirmada");
  const canShip = canOperate && order?.estado === "confirmada";
  const canDeliver = canOperate && order?.estado === "enviada";

  function actionErrorMessage(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.status === 401) return t("errors.sessionExpired");
      if (err.status === 403) return t("errors.forbidden");
      if (err.status === 404) return t("errors.notFound");
      if (err.status === 409) return t("errors.conflict");
      if (err.status === 422) return t("orderActions.error.idempotency");
      if (err.status >= 500) return t("errors.unavailable");
      return t("errors.invalidRequest");
    }
    return err instanceof Error ? err.message : t("errors.generic");
  }

  async function runAction(action: OrderAction) {
    if (!order) return;
    setBusy(action);
    try {
      await performOrderAction(
        API_BASE,
        order.id,
        action,
        action === "cancelar" ? reason.trim() || undefined : undefined
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["order-detail", order.id] }),
        queryClient.invalidateQueries({ queryKey: ["orders-sla"] }),
        queryClient.invalidateQueries({ queryKey: ["stock-alerts"] }),
        queryClient.invalidateQueries({ queryKey: ["stock-levels"] }),
      ]);
      toast({
        title: t("orderActions.successTitle"),
        description: t(`orderActions.success.${action}` as TranslationKey),
      });
      setCancelOpen(false);
      setReason("");
    } catch (err) {
      toast({
        title: t("orderActions.errorTitle"),
        description: actionErrorMessage(err),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  }

  if (isLoading) {
    return (
      <div className="p-4 space-y-3" role="status" aria-label={t("orderDetail.loadingAria")}>
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4">
        <Card className="border-red-900 bg-red-950/20">
          <CardContent className="p-4">
            <p className="text-sm text-red-400">
              {t("orderDetail.loadError")}: {(error as Error).message}
            </p>
            <Link to="/">
              <Button variant="outline" size="sm" className="mt-2">
                {t("common.back")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!order) {
    return <div className="p-4 text-sm text-muted-foreground">{t("orderDetail.notFound")}</div>;
  }

  const state = STATE_KEY[order.estado] ? t(STATE_KEY[order.estado]) : t("order.state.unknown");

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/">
          <Button variant="ghost" size="sm">
            {t("common.back")}
          </Button>
        </Link>
        <h2 className="text-lg font-semibold">
          {t("orderDetail.title", { id: order.id.slice(0, 8) })}
        </h2>
        <Badge variant="outline" className={`ml-2 ${STATE_COLOR[order.estado]}`}>
          {state}
        </Badge>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle>{t("orderDetail.detail")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("orderDetail.id")}</span>
              <code className="text-xs break-all">{order.id}</code>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("orderDetail.state")}</span>
              <span>{state}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("orderDetail.currency")}</span>
              <span>{order.moneda ?? t("common.notAvailable")}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("orderDetail.total")}</span>
              <span className="font-semibold">
                {formatMoney(order.total, order.moneda, locale)}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("orderDetail.created")}</span>
              <span>{formatDateTime(order.creadaEn, locale)}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("orderDetail.updated")}</span>
              <span>{formatDateTime(order.actualizadaEn, locale)}</span>
            </div>
            {order.enviadaEn ? (
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">{t("orderDetail.shipped")}</span>
                <span>{formatDateTime(order.enviadaEn, locale)}</span>
              </div>
            ) : null}
            {order.entregadaEn ? (
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">{t("orderDetail.delivered")}</span>
                <span>{formatDateTime(order.entregadaEn, locale)}</span>
              </div>
            ) : null}
            {order.canceladaEn ? (
              <div className="mt-2 space-y-1 border-t pt-2">
                <p className="text-xs font-semibold">{t("orderDetail.cancellationTitle")}</p>
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">{t("orderDetail.cancelledAt")}</span>
                  <span>{formatDateTime(order.canceladaEn, locale)}</span>
                </div>
                {order.motivoCancelacion ? (
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">
                      {t("orderDetail.cancellationReason")}
                    </span>
                    <span className="text-right">{order.motivoCancelacion}</span>
                  </div>
                ) : null}
                {order.canceladaPor ? (
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">{t("orderDetail.cancelledBy")}</span>
                    <code className="text-xs">{order.canceladaPor}</code>
                  </div>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("orderActions.title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div
              role="group"
              aria-label={t("orderActions.regionLabel", { id: order.id })}
              className="flex flex-wrap gap-2"
            >
              {canShip ? (
                <Button size="sm" disabled={busy !== null} onClick={() => void runAction("enviar")}>
                  {busy === "enviar" ? t("orderActions.busy") : t("orderActions.ship")}
                </Button>
              ) : null}
              {canDeliver ? (
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void runAction("entregar")}
                >
                  {busy === "entregar" ? t("orderActions.busy") : t("orderActions.deliver")}
                </Button>
              ) : null}
              {canCancel ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy !== null || cancelOpen}
                  onClick={() => setCancelOpen(true)}
                >
                  {t("orderActions.cancel")}
                </Button>
              ) : null}
            </div>

            {!canShip && !canDeliver && !canCancel ? (
              <p className="text-xs text-muted-foreground">
                {canOperate ? t("orderActions.noActions") : t("orderActions.readOnly")}
              </p>
            ) : null}

            {cancelOpen ? (
              <div className="space-y-2 rounded-md border border-red-900/50 p-3">
                <label htmlFor="cancel-reason" className="text-xs font-medium">
                  {t("orderActions.reasonLabel")}
                </label>
                <Input
                  id="cancel-reason"
                  value={reason}
                  maxLength={500}
                  placeholder={t("orderActions.reasonPlaceholder")}
                  onChange={(event) => setReason(event.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy !== null}
                    onClick={() => void runAction("cancelar")}
                  >
                    {busy === "cancelar" ? t("orderActions.busy") : t("orderActions.confirmCancel")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => {
                      setCancelOpen(false);
                      setReason("");
                    }}
                  >
                    {t("orderActions.dismiss")}
                  </Button>
                </div>
              </div>
            ) : null}

            {sla ? (
              <div className="space-y-1 border-t pt-2 text-xs">
                <p className="font-semibold">{t("orderDetail.slaTitle")}</p>
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">{t("orderDetail.slaState")}</span>
                  <span>{sla.estadoSla}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-muted-foreground">{t("orderDetail.slaDuration")}</span>
                  <span>{formatNumber(sla.duracionSegundos, locale)}s</span>
                </div>
                {sla.resueltaEn ? (
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">{t("orderDetail.slaResolvedAt")}</span>
                    <span>{formatDateTime(sla.resueltaEn, locale)}</span>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="border-t pt-2 text-xs text-muted-foreground">
                {t("orderDetail.slaEmpty")}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("orderDetail.lines")}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {order.lineas.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t("orderDetail.linesEmpty")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-card">
                  <tr className="border-b">
                    {[
                      t("orderDetail.line.sku"),
                      t("orderDetail.line.product"),
                      t("orderDetail.line.quantity"),
                      t("orderDetail.line.unit"),
                      t("orderDetail.line.unitPrice"),
                      t("orderDetail.line.subtotal"),
                      t("orderDetail.line.priceVersion"),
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
                  {order.lineas.map((linea) => (
                    <tr key={`${linea.productoId}-${linea.sku}`} className="border-b text-xs">
                      <td className="px-4 py-2 font-mono">{linea.sku}</td>
                      <td className="px-4 py-2 font-mono text-muted-foreground">
                        {linea.productoId.slice(0, 8)}…
                      </td>
                      <td className="px-4 py-2">{formatNumber(linea.cantidad, locale)}</td>
                      <td className="px-4 py-2">{linea.unidad ?? t("common.notAvailable")}</td>
                      <td className="px-4 py-2">
                        {formatMoney(linea.precioUnitario, order.moneda, locale)}
                      </td>
                      <td className="px-4 py-2">
                        {formatMoney(
                          linea.subtotal ?? linea.cantidad * linea.precioUnitario,
                          order.moneda,
                          locale
                        )}
                      </td>
                      <td className="px-4 py-2">
                        {linea.versionPrecio === undefined
                          ? t("common.notAvailable")
                          : formatNumber(linea.versionPrecio, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("orderDetail.timeline")}</CardTitle>
        </CardHeader>
        <CardContent>
          {relatedEvents.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("orderDetail.timelineEmpty")}</p>
          ) : (
            <div className="space-y-2">
              {relatedEvents.slice(-20).map((e) => (
                <div
                  key={e.eventId}
                  className="flex gap-2 border-l-2 border-primary/30 py-1 pl-3 text-xs"
                >
                  <span className="font-semibold">{e.eventName}</span>
                  <span className="text-muted-foreground">
                    {formatDateTime(e.timestamp, locale)}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="mt-4">
            <p className="text-xs text-muted-foreground">
              {t("orderDetail.eventsBuffered", { count: events.length })}
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
