#!/usr/bin/env node
/**
 * Genera el hash scrypt de un password para AUTH_USERS.
 *
 * Uso:
 *   npm run build:packages
 *   node scripts/hash-password.mjs 'mi-password-larga'
 *   node scripts/hash-password.mjs            # lo lee de stdin
 *
 * Pegue el hash resultante en AUTH_USERS (o en un archivo referenciado por
 * AUTH_USERS_FILE) junto con username y role. No guarde passwords en claro.
 */
import { createInterface } from "node:readline";
import { hashPassword } from "../packages/auth/dist/index.js";

async function readStdin() {
  const rl = createInterface({ input: process.stdin, terminal: false });
  const chunks = [];
  for await (const line of rl) chunks.push(line);
  return chunks.join("\n");
}

const fromArg = process.argv.slice(2).join(" ");
const password = (fromArg || (await readStdin())).trim();

if (!password) {
  console.error("Uso: node scripts/hash-password.mjs '<password>' (o por stdin)");
  process.exit(1);
}
if (password.length < 12) {
  console.error("Use un password de al menos 12 caracteres.");
  process.exit(1);
}

const hash = hashPassword(password);
console.log(hash);
console.error(
  `Ejemplo AUTH_USERS:\n[{"username":"admin","role":"admin","passwordHash":"${hash}"}]`
);
