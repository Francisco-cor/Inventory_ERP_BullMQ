#!/usr/bin/env node
/**
 * Coherencia de toolchain: .nvmrc ↔ package.json engines ↔ CI ↔ imágenes.
 *
 * Comprueba que todos los `FROM node:<major>` de los Dockerfiles, el
 * `NODE_VERSION` del workflow y el mínimo de `engines.node` hablan de la misma
 * major que `.nvmrc`. También exige `engine-strict=true` en `.npmrc`, que es lo
 * que convierte `engines` en un contrato y no en un warning.
 *
 * Uso: node scripts/check-node-toolchain.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

const nvmrc = readFileSync(join(ROOT, ".nvmrc"), "utf8").trim().replace(/^v/, "");
const expectedMajor = nvmrc.split(".")[0];

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const engines = pkg.engines?.node ?? "";
const enginesMajor = /(\d+)/.exec(engines)?.[1];
if (enginesMajor !== expectedMajor) {
  problems.push(`package.json engines.node "${engines}" no casa con .nvmrc (${nvmrc})`);
}

const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
const ciMajor = /NODE_VERSION:\s*"([^"]+)"/.exec(workflow)?.[1];
if (ciMajor !== expectedMajor) {
  problems.push(`ci.yml NODE_VERSION "${ciMajor ?? "<falta>"}" no casa con .nvmrc (${nvmrc})`);
}

const dockerfiles = [
  "dashboard/Dockerfile",
  "dashboard/Dockerfile.dev",
  ...readdirSync(join(ROOT, "services")).map((service) => `services/${service}/Dockerfile`),
];
for (const file of dockerfiles) {
  const text = readFileSync(join(ROOT, file), "utf8");
  const bases = [...text.matchAll(/^FROM\s+node:(\d+)/gm)];
  if (bases.length === 0) {
    problems.push(`${file} no declara una base node:<major>`);
    continue;
  }
  for (const [, major] of bases) {
    if (major !== expectedMajor) {
      problems.push(`${file} usa node:${major}, .nvmrc pide ${expectedMajor}`);
    }
  }
}

const npmrc = readFileSync(join(ROOT, ".npmrc"), "utf8");
if (!/^\s*engine-strict\s*=\s*true\s*$/m.test(npmrc)) {
  problems.push(".npmrc no activa engine-strict=true");
}

if (problems.length > 0) {
  console.error("[node-toolchain] incoherencias detectadas:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `[node-toolchain] OK: Node ${expectedMajor} en .nvmrc, engines (${engines}), ` +
    `CI y ${dockerfiles.length} Dockerfiles`
);
