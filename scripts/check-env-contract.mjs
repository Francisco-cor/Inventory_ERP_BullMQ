#!/usr/bin/env node
/**
 * Contrato de configuración: `.env.example` ↔ Compose.
 *
 * Falla (exit 1) si una variable documentada en `.env.example` no aparece ni
 * como clave de `environment` ni como interpolación `${VAR...}` en ninguno de
 * los `docker-compose*.yml` del repo. Así una variable documentada que nadie
 * consume no pasa desapercibida ("copio .env y no cambia nada").
 *
 * Se consideran variables de host/scripts (no tienen que llegar a un
 * contenedor) las URLs y credenciales que usan `scripts/backup.sh`,
 * `scripts/restore.sh`, `scripts/migrate.sh` y `scripts/seed.sh` contra los
 * puertos publicados en loopback, y `COMPOSE_PROJECT_NAME`, que Compose
 * interpreta él mismo.
 *
 * Uso: node scripts/check-env-contract.mjs
 * No necesita dependencias ni un stack levantado.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(ROOT, ".env.example");

// Variables consumidas solo por scripts de host o por el propio Compose.
const HOST_ONLY = [
  /^(PRODUCTOS|ORDENES|STOCK|OBS)_DATABASE_URL$/,
  /^(PRODUCTOS|ORDENES|STOCK|OBS)_DB_(NAME|USER|PASS)$/,
  /^COMPOSE_PROJECT_NAME$/,
  // Variables de build del dashboard (Vite las lee de dashboard/.env, no de
  // Compose). Ver docs/configuration.md#dashboard-build-time-variables.
  /^VITE_API_BASE$/,
  /^VITE_PROXY_TARGET$/,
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

const composeFiles = readdirSync(ROOT)
  .filter((file) => /^docker-compose.*\.ya?ml$/.test(file))
  .sort();

if (composeFiles.length === 0) {
  console.error("[env-contract] no se encontró ningún docker-compose*.yml");
  process.exit(1);
}

const documented = readDocumentedEnv(readFileSync(ENV_FILE, "utf8"));
const delivered = new Set();
for (const file of composeFiles) {
  for (const key of readComposeKeys(readFileSync(join(ROOT, file), "utf8"))) {
    delivered.add(key);
  }
}

const missing = [...documented.entries()].filter(
  ([key]) => !delivered.has(key) && !HOST_ONLY.some((pattern) => pattern.test(key))
);

if (missing.length > 0) {
  console.error("[env-contract] variables documentadas que no llegan a Compose:");
  for (const [key, { line }] of missing) {
    console.error(`  - ${key} (.env.example:${line})`);
  }
  console.error(
    "\nAñádalas al `environment` de algún servicio (con ${VAR:-default}) o a la lista blanca HOST_ONLY si son de scripts de host."
  );
  process.exit(1);
}

console.log(
  `[env-contract] OK: ${documented.size} variables documentadas, ` +
    `${delivered.size} claves/interpolaciones en ${composeFiles.join(", ")}`
);
