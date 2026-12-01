import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Cell,
} from "recharts";
import type { OrdenSla } from "../types.js";
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card.js";
import { useI18n } from "../i18n/index.js";

interface Bucket {
  label: string;
  min: number;
  max: number;
  count: number;
  fill: string;
}

export function SlaChart({ ordenes }: { ordenes: OrdenSla[] }) {
  const { t } = useI18n();
  // Histogram buckets: 0-5s, 5-15s, 15-30s, 30-60s, 60s+
  const buckets: Bucket[] = [
    { label: "0-5s", min: 0, max: 5, count: 0, fill: "#3fb950" },
    { label: "5-15s", min: 5, max: 15, count: 0, fill: "#58a6ff" },
    { label: "15-30s", min: 15, max: 30, count: 0, fill: "#e3b341" },
    { label: "30-60s", min: 30, max: 60, count: 0, fill: "#ffa657" },
    { label: ">60s", min: 60, max: Infinity, count: 0, fill: "#f85149" },
  ];

  for (const o of ordenes) {
    const d = o.duracionSegundos ?? 0;
    const b = buckets.find((bk) => d >= bk.min && d < bk.max);
    if (b) b.count += 1;
  }

  const slaWarnings = ordenes.filter((o) => o.estadoSla === "sla_warning").length;

  if (ordenes.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("sla.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="py-8 text-center text-sm text-muted-foreground">{t("sla.empty")}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          <span>{t("sla.title")}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {t("sla.summary", { orders: ordenes.length, warnings: slaWarnings })}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-[200px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={buckets} margin={{ top: 4, right: 8, bottom: 18, left: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#21262d" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "#8b949e" }}
                axisLine={false}
                tickLine={false}
                label={{
                  value: t("sla.axis.duration"),
                  position: "insideBottom",
                  offset: -8,
                  fill: "#8b949e",
                  fontSize: 10,
                }}
              />
              <YAxis
                tick={{ fontSize: 10, fill: "#8b949e" }}
                axisLine={false}
                tickLine={false}
                allowDecimals={false}
                width={46}
                label={{
                  value: t("sla.axis.orders"),
                  angle: -90,
                  position: "insideLeft",
                  fill: "#8b949e",
                  fontSize: 10,
                }}
              />
              <Tooltip
                contentStyle={{
                  background: "#0d1117",
                  border: "1px solid #30363d",
                  borderRadius: 6,
                  fontSize: 11,
                }}
                formatter={(value: number) => [
                  t("sla.tooltip.count", { count: value }),
                  t("sla.tooltip.orders"),
                ]}
              />
              <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                {buckets.map((b, i) => (
                  <Cell key={i} fill={b.fill} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div
          role="list"
          aria-label={t("sla.legendAria")}
          className="mt-2 flex flex-wrap gap-2 text-[10px] text-muted-foreground"
        >
          {buckets.map((bucket) => (
            <span key={bucket.label} role="listitem" className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ background: bucket.fill }} />{" "}
              {bucket.label} · {bucket.count}
            </span>
          ))}
        </div>
        <p className="mt-1 text-[10px] text-muted-foreground">{t("sla.axis.caption")}</p>
      </CardContent>
    </Card>
  );
}
