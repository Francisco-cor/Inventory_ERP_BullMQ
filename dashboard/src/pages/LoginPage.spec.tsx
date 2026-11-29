import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../auth/AuthContext.js";
import { LoginPage } from "./LoginPage.js";
import { I18nProvider } from "../i18n/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LoginPage", () => {
  it("submits credentials and starts a session", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/session") {
        return jsonResponse({ message: "Sesión no iniciada" }, 401);
      }
      if (url === "/api/v1/auth/login") {
        return jsonResponse({ user: { id: "ana", role: "admin" } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <I18nProvider initialLocale="es">
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </I18nProvider>
    );

    fireEvent.change(await screen.findByLabelText(/usuario/i), {
      target: { value: "ana" },
    });
    fireEvent.change(screen.getByLabelText(/contraseña/i), {
      target: { value: "secret-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: /entrar/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/auth/login",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ username: "ana", password: "secret-password" }),
        })
      );
    });
  });

  it("shows an error when credentials are rejected", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/session") {
        return jsonResponse({ message: "Sesión no iniciada" }, 401);
      }
      if (url === "/api/v1/auth/login") {
        return jsonResponse({ message: "Credenciales inválidas" }, 401);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <I18nProvider initialLocale="es">
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </I18nProvider>
    );

    fireEvent.change(await screen.findByLabelText(/usuario/i), {
      target: { value: "ana" },
    });
    fireEvent.change(screen.getByLabelText(/contraseña/i), {
      target: { value: "wrong" },
    });
    fireEvent.click(screen.getByRole("button", { name: /entrar/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Usuario o contraseña incorrectos");
  });
});
