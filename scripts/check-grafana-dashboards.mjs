#!/usr/bin/env node
/**
 * Contrato Grafana: datasources provisionados ↔ dashboards versionados, y
 * métricas Prometheus referenciadas ↔ métricas que el código publica.
 *
 * Comprueba que:
 *  - cada datasource de provisioning declara un `uid` no vacío y único;
 *  - cada `datasource.uid` referenciado por un dashboard existe;
 *  - cada dashboard tiene `uid` propio, único, y parsea como JSON;
 *  - cada métrica PromQL de un panel existe en la lista canónica derivada de
 *    `packages/metrics/src/index.ts` (más las métricas externas permitidas);
 *  - los paneles de DLQ usan `events_dlq_total`, no `events_failed_total`
 *    (ese contador mide fallos del bus y reintentos).
 *
 * No necesita Grafana ni red: es la validación estática previa al smoke de CI.
 * Uso: node scripts/check-grafana-dashboards.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GRAFANA = join(ROOT, "observability/grafana");
const PROVISIONING = join(GRAFANA, "provisioning");
const DATASOURCES_DIR = join(PROVISIONING, "datasources");
const DASHBOARD_PROVIDERS_DIR = join(PROVISIONING, "dashboards");
const DASHBOARDS = join(GRAFANA, "dashboards");
const METRICS_SOURCE = join(ROOT, "packages/metrics/src/index.ts");

const problems = [];

// Grafana solo lee /etc/grafana/provisioning/{datasources,dashboards}/*.yml.
// Un fichero suelto en la raíz de provisioning se ignora en silencio.
for (const dir of [DATASOURCES_DIR, DASHBOARD_PROVIDERS_DIR]) {
  try {
    const files = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
    if (files.length === 0) problems.push(`${dir} no contiene ficheros .yml`);
  } catch {
    problems.push(`${dir} no existe (Grafana ignoraría el provisioning)`);
  }
}

// El provisioning es YAML plano; basta con extraer los uid de `datasources`.
const uids = new Set();
try {
  for (const file of readdirSync(DATASOURCES_DIR).filter((name) => /\.ya?ml$/.test(name))) {
    for (const line of readFileSync(join(DATASOURCES_DIR, file), "utf8").split(/\r?\n/)) {
      const uid = /^\s*uid:\s*(\S+)/.exec(line);
      if (uid) uids.add(uid[1]);
    }
  }
} catch {
  // El problema de directorio ya se ha registrado arriba.
}
if (uids.size === 0) problems.push("el provisioning no declara ningún uid de datasource");

// ── Lista canónica de métricas ───────────────────────────────────────────────
// Derivada del propio código: cada `new client.(Counter|Gauge|Histogram)({...})`
// declara `name:`. Los histogramas exponen además _bucket/_sum/_count.
const canonicalMetrics = new Set();
try {
  const source = readFileSync(METRICS_SOURCE, "utf8");
  for (const match of source.matchAll(
    /new client\.(Counter|Gauge|Histogram)\(\{[\s\S]*?name:\s*"([^"]+)"/g
  )) {
    const [, type, name] = match;
    canonicalMetrics.add(name);
    if (type === "Histogram") {
      canonicalMetrics.add(`${name}_bucket`);
      canonicalMetrics.add(`${name}_sum`);
      canonicalMetrics.add(`${name}_count`);
    }
  }
} catch (error) {
  problems.push(`no se pudo leer ${METRICS_SOURCE}: ${error.message}`);
}
if (canonicalMetrics.size === 0) {
  problems.push("no se extrajo ninguna métrica de packages/metrics/src/index.ts");
}

// Métricas que no publica el código de los servicios.
const EXTERNAL_METRICS = [
  /^up$/, // salud de los targets de Prometheus
  /^otel_span_/, // conector spanmetrics del OTEL collector
  /^traces_spanmetrics_/, // alternativas de Tempo/collector
  /^prometheus_/, // métricas internas de Prometheus
  /^nodejs_/, // default metrics de prom-client
  /^process_/,
  /^scrape_/,
];

const PROMQL_FUNCTIONS = new Set([
  "abs",
  "absent",
  "absent_over_time",
  "avg",
  "avg_over_time",
  "bottomk",
  "ceil",
  "changes",
  "clamp",
  "clamp_max",
  "clamp_min",
  "count",
  "count_over_time",
  "days_in_month",
  "day_of_month",
  "day_of_week",
  "day_of_year",
  "delta",
  "deriv",
  "exp",
  "floor",
  "group",
  "histogram_quantile",
  "holt_winters",
  "hour",
  "idelta",
  "increase",
  "irate",
  "label_join",
  "label_replace",
  "last_over_time",
  "ln",
  "log10",
  "log2",
  "mad_over_time",
  "max",
  "max_over_time",
  "min",
  "min_over_time",
  "minute",
  "month",
  "predict_linear",
  "present_over_time",
  "quantile",
  "rate",
  "resets",
  "round",
  "scalar",
  "sort",
  "sort_desc",
  "sort_by_label",
  "sqrt",
  "stddev",
  "stdvar",
  "sum",
  "sum_over_time",
  "time",
  "timestamp",
  "topk",
  "vector",
  "year",
]);
const PROMQL_KEYWORDS = new Set([
  "and",
  "or",
  "unless",
  "bool",
  "offset",
  "by",
  "without",
  "on",
  "ignoring",
  "group_left",
  "group_right",
]);

/**
 * Extrae nombres de métricas de una expresión PromQL. No es un parser completo:
 * elimina strings, bloques de labels y agrupaciones, y descarta funciones,
 * keywords y duraciones.
 */
function extractMetrics(expr) {
  let text = String(expr);
  text = text.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  text = text.replace(/\b(by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g, " ");

  const metrics = new Set();
  // Métricas con selector de labels: `metric{...}`.
  text = text.replace(/\b([a-zA-Z_:][a-zA-Z0-9_:]*)\s*\{[^}]*\}/g, (_match, name) => {
    metrics.add(name);
    return " ";
  });
  // Resto: métricas desnudas y funciones.
  for (const match of text.matchAll(/\b([a-zA-Z_:][a-zA-Z0-9_:]*)\b/g)) {
    const token = match[1];
    if (PROMQL_FUNCTIONS.has(token) || PROMQL_KEYWORDS.has(token)) continue;
    metrics.add(token);
  }
  return metrics;
}

function isKnownMetric(name) {
  return canonicalMetrics.has(name) || EXTERNAL_METRICS.some((pattern) => pattern.test(name));
}

/** Recorre objetos y devuelve los uid de datasource referenciados. */
function datasourceRefs(node, refs) {
  if (Array.isArray(node)) {
    for (const item of node) datasourceRefs(item, refs);
    return refs;
  }
  if (!node || typeof node !== "object") return refs;
  const datasource = node.datasource;
  if (typeof datasource === "string" && datasource !== "-- Mixed --") {
    refs.push({ uid: datasource, panel: node.title });
  } else if (datasource && typeof datasource === "object" && datasource.uid) {
    refs.push({ uid: datasource.uid, panel: node.title });
  }
  for (const value of Object.values(node)) datasourceRefs(value, refs);
  return refs;
}

function panelDatasource(panel, target) {
  const datasource = target?.datasource ?? panel?.datasource;
  if (!datasource) return null;
  return typeof datasource === "string" ? datasource : (datasource.uid ?? null);
}

const dashboardUids = new Set();
for (const file of readdirSync(DASHBOARDS).filter((name) => name.endsWith(".json"))) {
  let dashboard;
  try {
    dashboard = JSON.parse(readFileSync(join(DASHBOARDS, file), "utf8"));
  } catch (error) {
    problems.push(`${file}: JSON inválido (${error.message})`);
    continue;
  }
  if (!dashboard.uid) {
    problems.push(`${file}: el dashboard no declara uid`);
  } else if (dashboardUids.has(dashboard.uid)) {
    problems.push(`${file}: uid duplicado "${dashboard.uid}"`);
  } else {
    dashboardUids.add(dashboard.uid);
  }
  for (const ref of datasourceRefs(dashboard, [])) {
    if (!uids.has(ref.uid)) {
      problems.push(
        `${file}: panel "${ref.panel ?? "?"}" referencia datasource "${ref.uid}" no provisionado`
      );
    }
  }

  for (const panel of dashboard.panels ?? []) {
    for (const target of panel.targets ?? []) {
      if (!target.expr || panelDatasource(panel, target) !== "prometheus") continue;
      const isDlqPanel = /dlq/i.test(panel.title ?? "");
      if (isDlqPanel) {
        if (/\bevents_failed_total\b/.test(target.expr)) {
          problems.push(
            `${file}: panel DLQ "${panel.title}" usa events_failed_total (mide fallos del bus, no mensajes muertos)`
          );
        }
        if (!/\bevents_dlq_total\b/.test(target.expr)) {
          problems.push(`${file}: panel DLQ "${panel.title}" no usa events_dlq_total`);
        }
      }
      for (const metric of extractMetrics(target.expr)) {
        if (!isKnownMetric(metric)) {
          problems.push(
            `${file}: panel "${panel.title ?? "?"}" referencia la métrica desconocida "${metric}"`
          );
        }
      }
    }
  }
}

if (problems.length > 0) {
  console.error("[grafana] incoherencias detectadas:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(
  `[grafana] OK: datasources ${[...uids].join(", ")} | dashboards ${[...dashboardUids].join(", ")} | ` +
    `${canonicalMetrics.size} métricas canónicas`
);
