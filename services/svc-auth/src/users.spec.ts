import { describe, expect, it } from "vitest";
import { hashPassword, isPasswordHash, verifyPassword } from "@erp/auth";
import { authenticateUser, loadUsers } from "./users.js";

describe("password hashing", () => {
  it("verifies a scrypt hash and rejects a different password", () => {
    const hash = hashPassword("correct horse battery staple");
    expect(isPasswordHash(hash)).toBe(true);
    expect(verifyPassword("correct horse battery staple", hash)).toBe(true);
    expect(verifyPassword("wrong password", hash)).toBe(false);
  });

  it("rejects malformed hashes", () => {
    expect(isPasswordHash("plain-text")).toBe(false);
    expect(verifyPassword("x", "scrypt$1$2$3$bad$hash")).toBe(false);
  });
});

describe("loadUsers", () => {
  it("parses a valid user registry", () => {
    const passwordHash = hashPassword("secret-password");
    const users = loadUsers(JSON.stringify([{ username: "ana", role: "admin", passwordHash }]));
    expect(users).toEqual([{ username: "ana", role: "admin", passwordHash }]);
  });

  it("returns an empty registry when AUTH_USERS is missing", () => {
    expect(loadUsers(undefined)).toEqual([]);
  });

  it("rejects duplicates and malformed hashes", () => {
    const passwordHash = hashPassword("secret-password");
    expect(() =>
      loadUsers(
        JSON.stringify([
          { username: "ana", role: "admin", passwordHash },
          { username: "ana", role: "lector", passwordHash },
        ])
      )
    ).toThrow(/duplicado/);
    expect(() =>
      loadUsers(JSON.stringify([{ username: "ana", role: "admin", passwordHash: "plain" }]))
    ).toThrow(/passwordHash inválido/);
  });
});

describe("authenticateUser", () => {
  const passwordHash = hashPassword("secret-password");
  const users = [{ username: "ana", role: "admin" as const, passwordHash }];

  it("returns the actor for valid credentials", () => {
    expect(authenticateUser(users, "ana", "secret-password")).toEqual({
      id: "ana",
      role: "admin",
    });
  });

  it("returns null for bad credentials and unknown users", () => {
    expect(authenticateUser(users, "ana", "nope")).toBeNull();
    expect(authenticateUser(users, "unknown", "nope")).toBeNull();
  });
});
