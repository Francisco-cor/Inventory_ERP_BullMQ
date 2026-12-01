import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import helmet from "@fastify/helmet";
import cors from "@fastify/cors";
import jwt from "jsonwebtoken";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

// ─── Tipos ───────────────────────────────────────────────────────────────────

export type UserRole = "admin" | "operador" | "lector";
export type AuthScope = "read" | "write" | "admin";
export type AuthKind = "api_key" | "bearer" | "session";

export interface AuthUser {
  id: string;
  role: UserRole;
  email?: string;
}

export interface AuthContext {
  kind: AuthKind;
  role: UserRole;
  scopes: AuthScope[];
  /** Identificador de la API key usada (para rotación y auditoría). */
  kid?: string;
  user?: AuthUser;
}

export interface ApiKeyDefinition {
  kid: string;
  key: string;
  scopes: AuthScope[];
  role?: UserRole;
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthContext;
    user?: AuthUser;
  }
}

export const SESSION_COOKIE = "erp_session";
export const CSRF_COOKIE = "erp_csrf";
export const CSRF_HEADER = "x-csrf-token";

const JWT_ISSUER = "erp-auth";
const JWT_AUDIENCE = "erp";
const ROLES: readonly UserRole[] = ["admin", "operador", "lector"];
const SCOPES: readonly AuthScope[] = ["read", "write", "admin"];
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// ─── Config ──────────────────────────────────────────────────────────────────

function getEnv(name: string): string | undefined {
  return process.env[name];
}

function isProduction(): boolean {
  return (getEnv("NODE_ENV") ?? "development") === "production";
}

function getJwtSecret(): string | undefined {
  return getEnv("JWT_SECRET")?.trim() || undefined;
}

export function getSessionTtlSeconds(): number {
  const parsed = Number(getEnv("SESSION_TTL_SECONDS") ?? 28_800);
  if (!Number.isInteger(parsed) || parsed < 300 || parsed > 604_800) return 28_800;
  return parsed;
}

/**
 * Cookies `Secure` por defecto en producción. El compose local sobre TLS cumple
 * esta condición; el override de desarrollo puede desactivarlo explícitamente.
 */
export function useSecureCookies(): boolean {
  const configured = getEnv("SESSION_COOKIE_SECURE");
  if (configured === "true") return true;
  if (configured === "false") return false;
  return isProduction();
}

function getCorsOrigin(): true | false | string | string[] {
  const configured = getEnv("CORS_ORIGIN")
    ?.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (configured && configured.length > 0) {
    return configured.length === 1 ? configured[0] : configured;
  }

  // Same-origin dashboard traffic does not need CORS. Keep local development
  // convenient while making production fail closed unless explicitly allowed.
  return isProduction() ? false : true;
}

// ─── Security plugin (helmet + cors) ─────────────────────────────────────────

export async function registerSecurity(app: FastifyInstance): Promise<void> {
  const configuredCors = getEnv("CORS_ORIGIN")?.trim();
  await app.register(helmet, {
    contentSecurityPolicy: false, // no bloquea Swagger UI
    crossOriginEmbedderPolicy: false,
    // nginx es el único borde público y ya emite HSTS/Referrer-Policy.
    // Desactivarlos aquí evita cabeceras duplicadas o contradictorias.
    hsts: false,
    referrerPolicy: false,
  });
  await app.register(cors, {
    origin: getCorsOrigin(),
    credentials: Boolean(configuredCors && configuredCors !== "*"),
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Api-Key",
      "X-Correlation-Id",
      "X-CSRF-Token",
      "Idempotency-Key",
    ],
    exposedHeaders: ["X-Correlation-Id", "X-Request-Id"],
  });
}

// ─── Comparación en tiempo constante ─────────────────────────────────────────

/**
 * Compara dos strings en tiempo constante.
 * Se hashean ambos valores para que `timingSafeEqual` reciba buffers del mismo
 * tamaño (32 bytes) sin exponer la longitud real de la clave esperada.
 */
function secureEquals(a: string, b: string): boolean {
  const aDigest = createHash("sha256").update(a, "utf8").digest();
  const bDigest = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(aDigest, bDigest);
}

// ─── Password hashing (scrypt) ───────────────────────────────────────────────

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

/**
 * Formato portable: `scrypt$N$r$p$salt$hash` (salt/hash en base64url).
 * Lo usan `svc-auth` y `scripts/hash-password.mjs`; no hay passwords en claro
 * en el entorno.
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return [
    "scrypt",
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString("base64url"),
    hash.toString("base64url"),
  ].join("$");
}

export function isPasswordHash(value: string): boolean {
  const parts = value.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, hash] = parts;
  if (![n, r, p].every((part) => /^\d+$/.test(part))) return false;
  if (!salt || !hash) return false;
  return /^[A-Za-z0-9_-]+$/.test(salt) && /^[A-Za-z0-9_-]+$/.test(hash);
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!isPasswordHash(stored)) return false;
  const [, n, r, p, saltB64, hashB64] = stored.split("$");
  try {
    const expected = Buffer.from(hashB64, "base64url");
    const actual = scryptSync(password, Buffer.from(saltB64, "base64url"), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Hash de relleno para que un usuario inexistente cueste lo mismo que uno
 * existente con password incorrecta (evita enumeración por timing).
 */
export const DUMMY_PASSWORD_HASH = hashPassword("erp-dummy-password");

// ─── API keys ────────────────────────────────────────────────────────────────

interface ApiKeyCache {
  signature: string;
  keys: ApiKeyDefinition[];
}

let apiKeyCache: ApiKeyCache | null = null;

function roleFromScopes(scopes: readonly AuthScope[]): UserRole {
  if (scopes.includes("admin")) return "admin";
  if (scopes.includes("write")) return "operador";
  return "lector";
}

function parseApiKeyDefinitions(raw: string): ApiKeyDefinition[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("[auth] API_KEYS no es JSON válido");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("[auth] API_KEYS debe ser un array JSON");
  }

  const keys: ApiKeyDefinition[] = [];
  const kids = new Set<string>();
  for (const [index, entry] of parsed.entries()) {
    if (!entry || typeof entry !== "object") {
      throw new Error(`[auth] API_KEYS[${index}] debe ser un objeto`);
    }
    const candidate = entry as Record<string, unknown>;
    const kid = candidate.kid;
    const key = candidate.key;
    const scopes = candidate.scopes ?? ["read"];
    if (typeof kid !== "string" || kid.length === 0 || kid.length > 64) {
      throw new Error(`[auth] API_KEYS[${index}].kid inválido`);
    }
    if (kids.has(kid)) {
      throw new Error(`[auth] API_KEYS contiene kid duplicado: ${kid}`);
    }
    if (typeof key !== "string" || key.length < 16) {
      throw new Error(`[auth] API_KEYS[${index}].key debe tener al menos 16 caracteres`);
    }
    if (
      !Array.isArray(scopes) ||
      scopes.length === 0 ||
      !scopes.every((scope) => typeof scope === "string" && SCOPES.includes(scope as AuthScope))
    ) {
      throw new Error(`[auth] API_KEYS[${index}].scopes inválidos`);
    }
    const role = candidate.role;
    if (role !== undefined && (typeof role !== "string" || !ROLES.includes(role as UserRole))) {
      throw new Error(`[auth] API_KEYS[${index}].role inválido`);
    }
    kids.add(kid);
    keys.push({
      kid,
      key,
      scopes: scopes as AuthScope[],
      role: role as UserRole | undefined,
    });
  }
  return keys;
}

/**
 * Claves activas. `ADMIN_API_KEY` se mantiene como clave legacy con todos los
 * scopes para no romper despliegues existentes, pero ya no concede admin de
 * forma implícita: el rol se deriva de sus scopes (admin incluido).
 */
export function loadApiKeys(raw: NodeJS.ProcessEnv = process.env): ApiKeyDefinition[] {
  const apiKeys = raw.API_KEYS?.trim();
  const legacy = raw.ADMIN_API_KEY?.trim();
  const signature = `${apiKeys ?? ""}\u0000${legacy ?? ""}`;

  if (apiKeyCache?.signature === signature) return apiKeyCache.keys;

  const keys = apiKeys ? parseApiKeyDefinitions(apiKeys) : [];
  if (legacy && !keys.some((entry) => entry.key === legacy)) {
    keys.push({
      kid: "legacy-admin",
      key: legacy,
      scopes: ["read", "write", "admin"],
      role: "admin",
    });
  }

  apiKeyCache = { signature, keys };
  return keys;
}

/** Solo para tests: la configuración de claves se cachea por proceso. */
export function resetAuthCache(): void {
  apiKeyCache = null;
}

// ─── JWT / sesión ────────────────────────────────────────────────────────────

interface SessionTokenPayload extends jwt.JwtPayload {
  role?: string;
  email?: string;
  typ?: string;
}

export interface IssuedSession {
  token: string;
  csrfToken: string;
  expiresAt: string;
  maxAgeSeconds: number;
}

function assertSessionSecret(): string {
  const secret = getJwtSecret();
  if (!secret) {
    throw new Error("[auth] JWT_SECRET no configurada: no se pueden emitir sesiones");
  }
  return secret;
}

export function signSession(user: AuthUser, options: { ttlSeconds?: number } = {}): IssuedSession {
  const ttl = options.ttlSeconds ?? getSessionTtlSeconds();
  const secret = assertSessionSecret();
  const token = jwt.sign({ role: user.role, email: user.email, typ: "session" }, secret, {
    subject: user.id,
    expiresIn: ttl,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    algorithm: "HS256",
  });
  return {
    token,
    csrfToken: randomBytes(32).toString("base64url"),
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    maxAgeSeconds: ttl,
  };
}

export function verifySessionToken(token: string): {
  user: AuthUser;
  payload: SessionTokenPayload;
} {
  const secret = assertSessionSecret();
  const payload = jwt.verify(token, secret, {
    algorithms: ["HS256"],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  }) as SessionTokenPayload;

  if (payload.typ !== "session") {
    throw new Error("token typ distinto de session");
  }
  const role = payload.role;
  if (typeof role !== "string" || !ROLES.includes(role as UserRole)) {
    throw new Error("rol inválido en el token");
  }
  const id = typeof payload.sub === "string" ? payload.sub : undefined;
  if (!id) throw new Error("token sin subject");

  return {
    user: { id, role: role as UserRole, email: payload.email },
    payload,
  };
}

// ─── Cookies ─────────────────────────────────────────────────────────────────

export function readCookie(request: FastifyRequest, name: string): string | undefined {
  const header = request.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

function serializeCookie(
  name: string,
  value: string,
  options: { maxAgeSeconds: number; httpOnly: boolean }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${options.maxAgeSeconds}`,
    "SameSite=Strict",
  ];
  if (options.httpOnly) parts.push("HttpOnly");
  if (useSecureCookies()) parts.push("Secure");
  return parts.join("; ");
}

export function setSessionCookies(reply: FastifyReply, session: IssuedSession): void {
  reply.header("set-cookie", [
    serializeCookie(SESSION_COOKIE, session.token, {
      maxAgeSeconds: session.maxAgeSeconds,
      httpOnly: true,
    }),
    serializeCookie(CSRF_COOKIE, session.csrfToken, {
      maxAgeSeconds: session.maxAgeSeconds,
      httpOnly: false,
    }),
  ]);
  reply.header("Cache-Control", "no-store");
}

export function clearSessionCookies(reply: FastifyReply): void {
  reply.header("set-cookie", [
    serializeCookie(SESSION_COOKIE, "", { maxAgeSeconds: 0, httpOnly: true }),
    serializeCookie(CSRF_COOKIE, "", { maxAgeSeconds: 0, httpOnly: false }),
  ]);
  reply.header("Cache-Control", "no-store");
}

// ─── Autenticación ───────────────────────────────────────────────────────────

function unauthorized(reply: FastifyReply, message: string): void {
  reply.header("WWW-Authenticate", 'Bearer realm="erp", charset="UTF-8"');
  reply.status(401).send({
    error: "Unauthorized",
    message,
    statusCode: 401,
    timestamp: new Date().toISOString(),
  });
}

function forbidden(reply: FastifyReply, message: string): void {
  reply.status(403).send({
    error: "Forbidden",
    message,
    statusCode: 403,
    timestamp: new Date().toISOString(),
  });
}

function setAuth(request: FastifyRequest, auth: AuthContext): void {
  request.auth = auth;
  request.user = auth.user;
}

function parseBearer(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return undefined;
  const token = header.slice(7).trim();
  return token || undefined;
}

function authenticateBearer(request: FastifyRequest, reply: FastifyReply, token: string): void {
  const secret = getJwtSecret();
  if (!secret) {
    request.log.error("[auth] Bearer token recibido pero JWT_SECRET no está configurada");
    unauthorized(reply, "Autenticación JWT no disponible");
    return;
  }
  try {
    const payload = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }) as SessionTokenPayload;
    const role = payload.role;
    if (typeof role !== "string" || !ROLES.includes(role as UserRole)) {
      forbidden(reply, "Rol inválido en el token");
      return;
    }
    const id = typeof payload.sub === "string" ? payload.sub : (payload.id as string | undefined);
    const user: AuthUser = {
      id: id ?? "unknown",
      role: role as UserRole,
      email: payload.email,
    };
    setAuth(request, {
      kind: "bearer",
      role: user.role,
      scopes: scopesForRole(user.role),
      user,
    });
  } catch (err) {
    // El detalle (firma, expiración, formato) queda solo en el log.
    request.log.warn({ err }, "[auth] JWT verification failed");
    unauthorized(reply, "Token JWT inválido o expirado");
  }
}

export function scopesForRole(role: UserRole): AuthScope[] {
  if (role === "admin") return ["read", "write", "admin"];
  if (role === "operador") return ["read", "write"];
  return ["read"];
}

function authenticateSession(request: FastifyRequest, reply: FastifyReply, token: string): void {
  let verified: ReturnType<typeof verifySessionToken>;
  try {
    verified = verifySessionToken(token);
  } catch (err) {
    request.log.warn({ err }, "[auth] session token verification failed");
    unauthorized(reply, "Sesión inválida o expirada");
    return;
  }

  // CSRF de doble submit: la cookie es legible por el SPA y el header solo lo
  // puede añadir código del mismo origen (o CORS explícitamente permitido).
  if (!SAFE_METHODS.has(request.method)) {
    const cookieToken = readCookie(request, CSRF_COOKIE);
    const header = request.headers[CSRF_HEADER];
    const headerToken = Array.isArray(header) ? header[0] : header;
    if (!cookieToken || !headerToken || !secureEquals(cookieToken, headerToken)) {
      request.log.warn(
        { ip: request.ip, method: request.method, url: request.url },
        "[auth] CSRF token ausente o inválido"
      );
      forbidden(reply, "CSRF token ausente o inválido. Envíe X-CSRF-Token.");
      return;
    }
  }

  setAuth(request, {
    kind: "session",
    role: verified.user.role,
    scopes: scopesForRole(verified.user.role),
    user: verified.user,
  });
}

function authenticateApiKey(request: FastifyRequest, reply: FastifyReply, provided: string): void {
  const keys = loadApiKeys();
  let matched: ApiKeyDefinition | undefined;
  for (const candidate of keys) {
    if (secureEquals(provided, candidate.key)) matched = candidate;
  }
  if (!matched) {
    request.log.warn({ ip: request.ip }, "[auth] API key inválida");
    unauthorized(reply, "API key inválida o ausente. Incluya el header X-Api-Key.");
    return;
  }
  const role = matched.role ?? roleFromScopes(matched.scopes);
  setAuth(request, {
    kind: "api_key",
    role,
    scopes: matched.scopes,
    kid: matched.kid,
  });
}

/**
 * Bypass de autenticación para desarrollo local. Debe ser explícito y
 * fail-closed: sin `ALLOW_DEV_AUTH=true` una instancia staging/demo sin claves
 * responde 401 en lugar de conceder admin implícito. `NODE_ENV` ausente también
 * falla cerrado (el default del schema de env es solo para el proceso, no para
 * la decisión de seguridad).
 */
function devAuthBypassEnabled(): boolean {
  if (getEnv("NODE_ENV") !== "development") return false;
  if ((getEnv("ALLOW_DEV_AUTH") ?? "false").trim().toLowerCase() !== "true") return false;
  return loadApiKeys().length === 0 && !getJwtSecret();
}

/**
 * Autentica la petición por, en orden: Bearer JWT, cookie de sesión o API key.
 * Sin credenciales configuradas en development permite el bypass histórico;
 * en producción siempre falla cerrado.
 */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.auth) return;

  const bearer = parseBearer(request);
  if (bearer) {
    authenticateBearer(request, reply, bearer);
    return;
  }

  const sessionToken = readCookie(request, SESSION_COOKIE);
  if (sessionToken) {
    authenticateSession(request, reply, sessionToken);
    return;
  }

  const header = request.headers["x-api-key"];
  const apiKey = Array.isArray(header) ? header[0] : header;
  if (apiKey) {
    authenticateApiKey(request, reply, apiKey);
    return;
  }

  if (devAuthBypassEnabled()) {
    const role: UserRole = "admin";
    request.log.warn(
      "[auth] ALLOW_DEV_AUTH activo: bypass de autenticación como admin (solo desarrollo)"
    );
    setAuth(request, { kind: "api_key", role, scopes: scopesForRole(role) });
    return;
  }

  unauthorized(reply, "Autenticación requerida. Use sesión, Bearer JWT o X-Api-Key.");
}

/** Verifica exclusivamente `X-Api-Key`. */
export async function requireApiKey(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers["x-api-key"];
  const provided = Array.isArray(header) ? header[0] : header;
  if (!provided) {
    unauthorized(reply, "API key requerida. Incluya el header X-Api-Key.");
    return;
  }
  authenticateApiKey(request, reply, provided);
}

/** Verifica exclusivamente `Authorization: Bearer`. */
export async function requireJwt(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = parseBearer(request);
  if (!token) {
    unauthorized(reply, "Token JWT requerido. Incluya Authorization: Bearer <token>");
    return;
  }
  authenticateBearer(request, reply, token);
}

// ─── RBAC ────────────────────────────────────────────────────────────────────

export function requireRole(...allowed: UserRole[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!request.auth) {
      unauthorized(reply, "Autenticación requerida");
      return;
    }
    if (!allowed.includes(request.auth.role)) {
      forbidden(
        reply,
        `Rol '${request.auth.role}' no autorizado. Requiere: [${allowed.join(", ")}]`
      );
    }
  };
}

export function requireScope(...required: AuthScope[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!request.auth) {
      unauthorized(reply, "Autenticación requerida");
      return;
    }
    const granted = request.auth.scopes;
    const ok = granted.includes("admin") || required.some((scope) => granted.includes(scope));
    if (!ok) {
      forbidden(reply, `Scope insuficiente. Requiere uno de: [${required.join(", ")}]`);
    }
  };
}

/** Auth combinada con autorización de administrador para superficies operativas. */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(request, reply);
  if (reply.sent) return;
  return requireRole("admin")(request, reply);
}
