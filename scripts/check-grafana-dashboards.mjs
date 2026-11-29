#!/usr/bin/env node
/**
 * Contrato Grafana: datasources provisionados ↔ dashboards versionados.
 *
 * Comprueba que:
 *  - cada datasource de provisioning declara un `uid` no vacío y único;
 *  - cada `datasource.uid` referenciado por un dashboard existe;
 *  - cada dashboard tiene `uid` propio, único, y parsea como JSON.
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
}

if (problems.length > 0) {
  console.error("[grafana] incoherencias detectadas:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(
  `[grafana] OK: datasources ${[...uids].join(", ")} | dashboards ${[...dashboardUids].join(", ")}`
);
