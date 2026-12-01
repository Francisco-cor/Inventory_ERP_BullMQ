import { z } from "zod";
import { readFileSync } from "node:fs";

/**
 * Validación centralizada de variables de entorno con Zod.
 * Cada servicio importa y valida al arranque (fail-fast).
 * Ver .env.example para documentación.
 */

/**
 * ISO-4217 validation without maintaining a currency table: Intl knows the
 * full set and throws for unknown codes. Kept as a string so a deployment can
 * use any valid currency, not a hardcoded subset.
 */
export function isIsoCurrency(value: string): boolean {
  if (!/^[A-Z]{3}$/.test(value)) return false;
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const supported = intl.supportedValuesOf?.("currency");
  if (supported && supported.length > 0) return supported.includes(value);
  // Older runtimes still validate syntactically; formatting accepts any
  // well-formed code, so this is the best-effort fallback.
  try {
    new Intl.NumberFormat("en", { style: "currency", currency: value });
    return true;
  } catch {
    return false;
  }
}

const CurrencySchema = z
  .string()
  .trim()
  .length(3, "ERP_CURRENCY debe ser un código ISO-4217 de 3 letras")
  .transform((value) => value.toUpperCase())
  .refine(isIsoCurrency, "ERP_CURRENCY debe ser un código ISO-4217 válido")
  .default("USD");

const BaseEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    HOST: z.string().default("0.0.0.0"),
    // Single-currency deployment: ISO-4217 code snapshotted on products/orders.
    // Multi-currency conversion is intentionally out of scope.
    ERP_CURRENCY: CurrencySchema,
    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL is required")
      .refine(
        (v) => v.startsWith("postgres://") || v.startsWith("postgresql://"),
        "DATABASE_URL must start with postgres://"
      ),
    REDIS_HOST: z.string().min(1).default("redis"),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
    REDIS_PASSWORD: z.string().optional(),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    ADMIN_API_KEY: z.string().optional(),
    // Registro versionado de claves: [{ "kid": "...", "key": "...", "scopes": ["read"], "role": "lector" }]
    // Permite rotar sin cortar el servicio manteniendo dos claves activas.
    API_KEYS: z.string().optional(),
    CORS_ORIGIN: z.string().optional(),
    // Bypass de autenticación SOLO para desarrollo local: exige flag positivo
    // además de NODE_ENV=development y ausencia de claves/JWT. Default: false.
    ALLOW_DEV_AUTH: z.enum(["true", "false"]).default("false"),
    JWT_SECRET: z.string().min(32, "JWT_SECRET debe tener al menos 32 caracteres").optional(),
    SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(604_800).default(28_800),
    // "false" solo para desarrollo sin TLS; en producción el default es true.
    SESSION_COOKIE_SECURE: z.enum(["true", "false"]).optional(),
    // Usuarios del dashboard: [{ "username": "...", "role": "admin", "passwordHash": "scrypt$..." }]
    AUTH_USERS: z.string().optional(),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    // Servicio stock
    STOCK_ALERTA_UMBRAL: z.coerce.number().int().min(1).max(1000).default(10),

    // Event bus
    EVENT_BUS_SERVICES: z.string().optional(),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(10000).default(500),
    OUTBOX_LEASE_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(1000).default(20),

    // Dependencia temporal de catálogo para validar snapshots de órdenes
    PRODUCTOS_SERVICE_URL: z.string().url().default("http://localhost:3001"),
    CATALOG_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).max(10000).default(1500),
    // Espera/retry de la proyección local antes de responder 503 en POST /ordenes.
    CATALOG_PROJECTION_WAIT_MS: z.coerce.number().int().min(0).max(60000).default(1500),
    CATALOG_PROJECTION_RETRY_MS: z.coerce.number().int().min(25).max(10000).default(100),
    // 0 desactiva el límite de frescura (un producto sin cambios no está obsoleto).
    CATALOG_MAX_STALENESS_MS: z.coerce.number().int().min(0).max(86_400_000).default(0),

    // DB
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
    DB_IDLE_TX_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    DB_QUERY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
    RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(90),

    // Servicio obs
    SLA_THRESHOLD_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
    SLA_CHECK_INTERVAL_MS: z.coerce.number().int().min(1000).max(600000).default(30000),
    SLA_LOCK_TTL_MS: z.coerce.number().int().min(10000).max(3600000).default(120000),
    SSE_ADAPTER: z.enum(["memory", "redis"]).default("memory"),
    SSE_MAX_CLIENTS: z.coerce.number().int().min(1).max(10000).default(100),
    HEALTH_AGGREGATE_TIMEOUT_MS: z.coerce.number().int().min(500).max(10000).default(2000),

    // Observabilidad (OTEL)
    OTEL_ENABLED: z.string().optional(),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.string().optional(),
    OTEL_DIAG: z.string().optional(),
  })
  .superRefine(makeAuthEnvRefine({ requireApiKey: true }));

interface AuthEnvShape {
  NODE_ENV: "development" | "production" | "test";
  ADMIN_API_KEY?: string;
  API_KEYS?: string;
  AUTH_USERS?: string;
  JWT_SECRET?: string;
}

function makeAuthEnvRefine(options: { requireApiKey: boolean }) {
  return (data: AuthEnvShape, ctx: z.RefinementCtx): void => {
    if (data.API_KEYS) {
      const issue = validateApiKeysJson(data.API_KEYS, data.NODE_ENV === "production");
      if (issue) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["API_KEYS"], message: issue });
      }
    }

    if (data.AUTH_USERS) {
      const issue = validateAuthUsersJson(data.AUTH_USERS);
      if (issue) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["AUTH_USERS"], message: issue });
      }
    }

    if (data.NODE_ENV !== "production") return;

    if (options.requireApiKey && !data.ADMIN_API_KEY && !data.API_KEYS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ADMIN_API_KEY"],
        message: "ADMIN_API_KEY o API_KEYS es requerido en production (fail-closed)",
      });
    }
    // 32 caracteres es el mínimo razonable para una clave aleatoria
    // (p. ej. `openssl rand -hex 32`); evita valores tipo "changeme".
    if (data.ADMIN_API_KEY && data.ADMIN_API_KEY.length < 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ADMIN_API_KEY"],
        message: "ADMIN_API_KEY debe tener al menos 32 caracteres en production",
      });
    }
    if (!data.JWT_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_SECRET"],
        message: "JWT_SECRET es requerido en production para firmar sesiones",
      });
    }
  };
}

/** Entorno de `svc-auth`: no necesita base de datos ni Redis. */
export const AuthEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3005),
    HOST: z.string().default("0.0.0.0"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    ADMIN_API_KEY: z.string().optional(),
    API_KEYS: z.string().optional(),
    CORS_ORIGIN: z.string().optional(),
    // Mismo flag que los servicios: el bypass solo existe en development.
    ALLOW_DEV_AUTH: z.enum(["true", "false"]).default("false"),
    JWT_SECRET: z.string().min(32, "JWT_SECRET debe tener al menos 32 caracteres").optional(),
    SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(604_800).default(28_800),
    SESSION_COOKIE_SECURE: z.enum(["true", "false"]).optional(),
    AUTH_USERS: z.string().optional(),
  })
  .superRefine(makeAuthEnvRefine({ requireApiKey: false }));

export type AuthEnv = z.infer<typeof AuthEnvSchema>;

function validateApiKeysJson(raw: string, production: boolean): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "API_KEYS no es JSON válido";
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return "API_KEYS debe ser un array JSON no vacío";
  }
  const kids = new Set<string>();
  for (const [index, entry] of parsed.entries()) {
    if (!entry || typeof entry !== "object") return `API_KEYS[${index}] debe ser un objeto`;
    const key = entry as Record<string, unknown>;
    if (typeof key.kid !== "string" || key.kid.length === 0 || key.kid.length > 64) {
      return `API_KEYS[${index}].kid inválido`;
    }
    if (kids.has(key.kid)) return `API_KEYS contiene kid duplicado: ${key.kid}`;
    kids.add(key.kid);
    const minLength = production ? 32 : 16;
    if (typeof key.key !== "string" || key.key.length < minLength) {
      return `API_KEYS[${index}].key debe tener al menos ${minLength} caracteres`;
    }
    if (key.role !== undefined && !["admin", "operador", "lector"].includes(String(key.role))) {
      return `API_KEYS[${index}].role inválido`;
    }
    if (key.scopes !== undefined) {
      if (!Array.isArray(key.scopes) || key.scopes.length === 0) {
        return `API_KEYS[${index}].scopes debe ser un array no vacío`;
      }
      if (!key.scopes.every((scope) => ["read", "write", "admin"].includes(String(scope)))) {
        return `API_KEYS[${index}].scopes contiene un valor inválido`;
      }
    }
    if (key.role !== undefined) {
      // El rol explícito sigue mandando (es lo documentado), pero no puede
      // declarar más privilegios que sus scopes: eso convertiría la
      // configuración de mínimo privilegio en decorativa.
      const scopes = Array.isArray(key.scopes) ? key.scopes.map(String) : ["read"];
      const role = String(key.role);
      if (role === "admin" && !scopes.includes("admin")) {
        return `API_KEYS[${index}]: rol 'admin' exige el scope 'admin'`;
      }
      if (role === "operador" && !scopes.includes("write") && !scopes.includes("admin")) {
        return `API_KEYS[${index}]: rol 'operador' exige el scope 'write' o 'admin'`;
      }
    }
  }
  return null;
}

function validateAuthUsersJson(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "AUTH_USERS no es JSON válido";
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return "AUTH_USERS debe ser un array JSON no vacío";
  }
  const usernames = new Set<string>();
  for (const [index, entry] of parsed.entries()) {
    if (!entry || typeof entry !== "object") return `AUTH_USERS[${index}] debe ser un objeto`;
    const user = entry as Record<string, unknown>;
    if (typeof user.username !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(user.username)) {
      return `AUTH_USERS[${index}].username inválido`;
    }
    if (usernames.has(user.username)) {
      return `AUTH_USERS contiene username duplicado: ${user.username}`;
    }
    usernames.add(user.username);
    if (!["admin", "operador", "lector"].includes(String(user.role))) {
      return `AUTH_USERS[${index}].role inválido`;
    }
    if (
      typeof user.passwordHash !== "string" ||
      !/^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/.test(user.passwordHash)
    ) {
      return `AUTH_USERS[${index}].passwordHash inválido (use scripts/hash-password.mjs)`;
    }
  }
  return null;
}

export type Env = z.infer<typeof BaseEnvSchema>;

const FILE_BACKED_SECRETS = [
  "DATABASE_URL",
  "ADMIN_API_KEY",
  "API_KEYS",
  "AUTH_USERS",
  "JWT_SECRET",
  "REDIS_PASSWORD",
] as const;

export function resolveFileSecrets(raw: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const resolved = { ...raw };
  for (const name of FILE_BACKED_SECRETS) {
    if (resolved[name]?.trim()) continue;
    const file = resolved[`${name}_FILE`];
    if (!file) continue;
    try {
      const value = readFileSync(file, "utf8").trim();
      if (value) resolved[name] = value;
    } catch (err) {
      throw new Error(
        `[env] No se pudo leer ${name}_FILE (${file}): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  return resolved;
}

function parseEnv<T>(schema: z.ZodTypeAny, raw: NodeJS.ProcessEnv, label: string): T {
  const resolved = resolveFileSecrets(raw);
  if (raw === process.env) {
    for (const name of FILE_BACKED_SECRETS) {
      if (resolved[name]) process.env[name] = resolved[name];
    }
  }
  const parsed = schema.safeParse(resolved);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(
      `[env] Invalid environment variables (${label}):\n${formatted}\n\nCheck .env.example`
    );
  }
  return parsed.data as T;
}

export function validateEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  return parseEnv(BaseEnvSchema, raw, "service");
}

export function validateAuthEnv(raw: NodeJS.ProcessEnv = process.env): AuthEnv {
  return parseEnv(AuthEnvSchema, raw, "svc-auth");
}

// Helper para validar sin lanzar, útil en tests
export function isEnvValid(raw: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return BaseEnvSchema.safeParse(resolveFileSecrets(raw)).success;
  } catch {
    return false;
  }
}

export const envSchema = BaseEnvSchema;
