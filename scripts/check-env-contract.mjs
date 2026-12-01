#!/usr/bin/env node
/**
 * Contrato de configuración en los dos sentidos.
 *
 * Forward: cada variable documentada en `.env.example` debe llegar a Compose,
 * bien como clave de `environment`, bien como interpolación `${VAR...}`, o ser
 * una variable de host/build explícitamente permitida. Así una variable
 * documentada que nadie consume no pasa desapercibida ("copio .env y no cambia
 * nada").
 *
 * Reverse: cada `process.env.X` de `services/<service>/src` y `packages/<package>/src` debe
 * estar documentada en `.env.example`, declarada en el schema de `@erp/env`
 * (`packages/env/src/index.ts`) o en la lista blanca de variables internas de
 * host/Compose. Así una variable nueva que solo existe en el código (o un typo)
 * no se queda fuera del contrato.
 *
 * Uso: node scripts/check-env-contract.mjs
 * No necesita dependencias ni un stack levantado.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(ROOT, ".env.example");
const SCHEMA_FILE = join(ROOT, "packages/env/src/index.ts");

// Variables consumidas solo por scripts de host, por Compose o por el build del
// dashboard. No tienen que aparecer en ningún contenedor de Compose.
const HOST_ONLY = [
  /^(PRODUCTOS|ORDENES|STOCK|OBS)_DATABASE_URL$/,
  /^(PRODUCTOS|ORDENES|STOCK|OBS)_DB_(NAME|USER|PASS)$/,
  /^COMPOSE_PROJECT_NAME$/,
  // Variables de build del dashboard (Vite las lee de dashboard/.env, no de
  // Compose). Ver docs/configuration.md#dashboard-build-time-variables.
  /^VITE_API_BASE$/,
  /^VITE_PROXY_TARGET$/,
];

// Entorno del runner que el código puede leer sin formar parte del contrato de
// la aplicación. Mantener esta lista corta y justificar cada entrada.
const INTERNAL_ONLY = [
  /^CI$/, // test runners
  /^NODE_OPTIONS$/, // Node runtime flags
  /^TZ$/, // host timezone
  /^npm_/i, // npm lifecycle variables
  /^HOSTNAME$/, // container runtime
  /^COMPOSE_PROJECT_NAME$/, // Compose itself
];

/** Devuelve Map<nombre, {line, value}> con las claves no comentadas. */
function readDocumentedEnv(text) {
  const keys = new Map();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const match = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) return;
    keys.set(match[1], { line: index + 1, value: match[2] });
  });
  return keys;
}

/** Recolecta claves de environment e interpolaciones, ignorando comentarios. */
function readComposeKeys(text) {
  const keys = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;

    // Claves de environment en formato mapping (`KEY: value`) o lista (`- KEY=value`).
    const mapping = /^([A-Z][A-Z0-9_]*)\s*:/.exec(line);
    if (mapping) keys.add(mapping[1]);
    const list = /^-\s*([A-Z][A-Z0-9_]+)=/.exec(line);
    if (list) keys.add(list[1]);

    // Interpolaciones ${VAR}, ${VAR:-default}, ${VAR:?error} y $VAR.
    for (const match of line.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)) {
      keys.add(match[1]);
    }
    for (const match of line.matchAll(/(?<!\$)\$([A-Z][A-Z0-9_]+)/g)) {
      keys.add(match[1]);
    }
  }

  // `@erp/env` lee `KEY_FILE` como alternativa a `KEY`; para el contrato cuenta
  // como si la variable documentada llegase al servicio.
  for (const key of [...keys]) {
    if (key.endsWith("_FILE")) keys.add(key.slice(0, -"_FILE".length));
  }
  return keys;
}

/** Claves del schema de `@erp/env` (BaseEnvSchema + AuthEnvSchema). */
function readSchemaKeys(text) {
  const keys = new Set();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s{2,}([A-Z][A-Z0-9_]+)\s*:/.exec(line);
    if (match) keys.add(match[1]);
  }
  return keys;
}

function walkTypeScript(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkTypeScript(path, out);
    else if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}

/** `process.env.X` y `process.env["X"]` en el código de servicios y paquetes. */
function readProcessEnvUsages() {
  const files = [];
  for (const group of ["services", "packages"]) {
    for (const entry of readdirSync(join(ROOT, group), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const src = join(ROOT, group, entry.name, "src");
      try {
        walkTypeScript(src, files);
      } catch {
        // El paquete no tiene src/ (por ejemplo un paquete solo de tipos).
      }
    }
  }

  const usages = new Map();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    text.split(/\r?\n/).forEach((line, index) => {
      for (const match of line.matchAll(
        /process\.env(?:\.([A-Z][A-Z0-9_]+)|\[["']([A-Z][A-Z0-9_]+)["']\])/g
      )) {
        const name = match[1] ?? match[2];
        if (!usages.has(name)) {
          usages.set(name, `${relative(ROOT, file)}:${index + 1}`);
        }
      }
    });
  }
  return usages;
}

const composeFiles = readdirSync(ROOT)
  .filter((file) => /^docker-compose.*\.ya?ml$/.test(file))
  .sort();

if (composeFiles.length === 0) {
  console.error("[env-contract] no se encontró ningún docker-compose*.yml");
  process.exit(1);
}

const documented = readDocumentedEnv(readFileSync(ENV_FILE, "utf8"));
const schemaKeys = readSchemaKeys(readFileSync(SCHEMA_FILE, "utf8"));
const delivered = new Set();
for (const file of composeFiles) {
  for (const key of readComposeKeys(readFileSync(join(ROOT, file), "utf8"))) {
    delivered.add(key);
  }
}

const problems = [];

// Forward: documentado → consumido por Compose (o allowlist de host/build).
for (const [key, { line }] of documented) {
  if (!delivered.has(key) && !HOST_ONLY.some((pattern) => pattern.test(key))) {
    problems.push(
      `${key} (.env.example:${line}) está documentada pero no llega a Compose ni está en HOST_ONLY`
    );
  }
}

// Reverse: process.env.X → documentado, en el schema, o allowlist interna.
const processEnvUsages = readProcessEnvUsages();
for (const [key, location] of processEnvUsages) {
  const allowed =
    documented.has(key) ||
    schemaKeys.has(key) ||
    INTERNAL_ONLY.some((pattern) => pattern.test(key));
  if (!allowed) {
    problems.push(
      `${key} (${location}) se lee con process.env pero no está en .env.example, en el schema de @erp/env ni en INTERNAL_ONLY`
    );
  }
}

if (problems.length > 0) {
  console.error("[env-contract] incoherencias detectadas:");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    "\nDocumenta la variable en .env.example y haz que Compose la entregue, añádela al schema de @erp/env, o justifícala en HOST_ONLY/INTERNAL_ONLY."
  );
  process.exit(1);
}

console.log(
  `[env-contract] OK: ${documented.size} variables documentadas, ` +
    `${schemaKeys.size} claves en el schema, ` +
    `${processEnvUsages.size} variables leídas con process.env, ` +
    `${delivered.size} claves/interpolaciones en ${composeFiles.join(", ")}`
);
