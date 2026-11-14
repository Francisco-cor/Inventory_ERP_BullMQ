import {
  DUMMY_PASSWORD_HASH,
  isPasswordHash,
  verifyPassword,
  type AuthUser,
  type UserRole,
} from "@erp/auth";

export interface AuthUserRecord {
  username: string;
  role: UserRole;
  passwordHash: string;
}

const ROLES: readonly UserRole[] = ["admin", "operador", "lector"];

/**
 * Carga los usuarios del dashboard desde `AUTH_USERS`.
 * El formato lo valida también `@erp/env`, pero svc-auth repite la validación
 * para poder arrancar en tests sin depender del esquema completo.
 */
export function loadUsers(raw: string | undefined = process.env.AUTH_USERS): AuthUserRecord[] {
  if (!raw?.trim()) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("[auth] AUTH_USERS no es JSON válido");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("[auth] AUTH_USERS debe ser un array JSON");
  }

  const users: AuthUserRecord[] = [];
  const usernames = new Set<string>();
  for (const [index, entry] of parsed.entries()) {
    if (!entry || typeof entry !== "object") {
      throw new Error(`[auth] AUTH_USERS[${index}] debe ser un objeto`);
    }
    const candidate = entry as Record<string, unknown>;
    const username = candidate.username;
    const role = candidate.role;
    const passwordHash = candidate.passwordHash;

    if (typeof username !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(username)) {
      throw new Error(`[auth] AUTH_USERS[${index}].username inválido`);
    }
    if (usernames.has(username)) {
      throw new Error(`[auth] AUTH_USERS contiene username duplicado: ${username}`);
    }
    if (typeof role !== "string" || !ROLES.includes(role as UserRole)) {
      throw new Error(`[auth] AUTH_USERS[${index}].role inválido`);
    }
    if (typeof passwordHash !== "string" || !isPasswordHash(passwordHash)) {
      throw new Error(
        `[auth] AUTH_USERS[${index}].passwordHash inválido (genérelo con scripts/hash-password.mjs)`
      );
    }

    usernames.add(username);
    users.push({ username, role: role as UserRole, passwordHash });
  }
  return users;
}

/**
 * Verifica credenciales sin revelar si el usuario existe: un username
 * desconocido ejecuta igualmente scrypt contra un hash de relleno.
 */
export function authenticateUser(
  users: readonly AuthUserRecord[],
  username: string,
  password: string
): AuthUser | null {
  const record = users.find((entry) => entry.username === username);
  if (!record) {
    verifyPassword(password, DUMMY_PASSWORD_HASH);
    return null;
  }
  if (!verifyPassword(password, record.passwordHash)) return null;
  return { id: record.username, role: record.role };
}
