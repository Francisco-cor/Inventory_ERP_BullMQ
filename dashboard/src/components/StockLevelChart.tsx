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
import { Card, CardHeader, CardTitle, CardContent } from "./ui/card.js";
import type { StockLevelItem } from "../hooks/useStock.js";
import { useI18n } from "../i18n/index.js";

interface Props {
  levels: StockLevelItem[];
  /**
   * Optional cap for summary cards. The Stock page renders every row of the
   * current page; the dashboard passes a small number to keep the tile legible.
   */
  limit?: number;
}

export function StockLevelChart({ levels, limit }: Props) {
  const { t } = useI18n();
  // Lowest stock first is the useful order for an operator.
  const ordered = [...levels].sort((a, b) => a.disponible - b.disponible);
  const rows = limit ? ordered.slice(0, limit) : ordered;
  const data = rows.map((row) => ({
    sku: row.sku.length > 14 ? `${row.sku.slice(0, 13)}…` : row.sku,
    disponible: row.disponible,
    reservado: row.reservado,
    umbral: row.umbral,
    low: row.umbral !== undefined && row.disponible <= row.umbral,
  }));

  if (data.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("stockChart.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="py-8 text-center text-sm text-muted-foreground">{t("stockChart.empty")}</p>
        </CardContent>
      </Card>
    );
  }

  const chartHeight = Math.max(180, data.length * 26);
  const summary =
    limit && levels.length > data.length
      ? t("stockChart.summaryLimited", { count: data.length, total: levels.length })
      : t("stockChart.summary", { count: data.length });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          <span>{t("stockChart.title")}</span>
          <span className="text-xs font-normal text-muted-foreground">{summary}</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="max-h-[360px] w-full overflow-y-auto pr-1">
          <div style={{ height: chartHeight }} className="w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout="vertical" margin={{ top: 4, right: 8, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#21262d" />
                <XAxis
                  type="number"
                  tick={{ fontSize: 10, fill: "#8b949e" }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  dataKey="sku"
                  type="category"
                  tick={{ fontSize: 10, fill: "#e6edf3" }}
                  axisLine={false}
                  tickLine={false}
                  width={100}
                />
                <Tooltip
                  contentStyle={{
                    background: "#0d1117",
                    border: "1px solid #30363d",
                    borderRadius: 6,
                    fontSize: 11,
                  }}
                  formatter={(value: number, name: string) => [
                    value,
                    name === "disponible" ? t("stockChart.available") : t("stockChart.reserved"),
                  ]}
                />
                <Bar dataKey="disponible" radius={[0, 4, 4, 0]} barSize={8}>
                  {data.map((d, i) => (
                    <Cell key={i} fill={d.low ? "#f85149" : "#3fb950"} />
                  ))}
                </Bar>
                <Bar dataKey="reservado" radius={[0, 4, 4, 0]} barSize={8} fill="#58a6ff" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-2 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ background: "#3fb950" }} />{" "}
            {t("stockChart.available")}
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ background: "#58a6ff" }} />{" "}
            {t("stockChart.reserved")}
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ background: "#f85149" }} />{" "}
            {t("stockChart.low")}
          </span>
        </div>
        <p className="mt-1 text-[10px] text-muted-foreground">{t("stockChart.legend")}</p>
      </CardContent>
    </Card>
  );
}
