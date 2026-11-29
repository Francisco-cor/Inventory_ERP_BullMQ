import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider, LOCALE_STORAGE_KEY, dictionaries, useI18n, type Locale } from "./index.js";

function LocaleProbe() {
  const { t, locale, setLocale } = useI18n();
  return (
    <div>
      <p>{t("orders.title")}</p>
      <p>{t("stockAlerts.active.other", { count: 3 })}</p>
      <span data-testid="locale">{locale}</span>
      <button type="button" onClick={() => setLocale("es")}>
        to-es
      </button>
      <button type="button" onClick={() => setLocale("en")}>
        to-en
      </button>
    </div>
  );
}

function renderProbe(locale?: Locale) {
  return render(
    <I18nProvider initialLocale={locale}>
      <LocaleProbe />
    </I18nProvider>
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("i18n", () => {
  it("falls back to English and updates the document language", () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");
    renderProbe();

    expect(screen.getByText("Orders — SLA")).toBeInTheDocument();
    expect(screen.getByTestId("locale")).toHaveTextContent("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("switches language, translates and persists the choice", () => {
    renderProbe();

    fireEvent.click(screen.getByRole("button", { name: "to-es" }));

    expect(screen.getByText("Órdenes — SLA")).toBeInTheDocument();
    expect(screen.getByText("3 activas")).toBeInTheDocument();
    expect(screen.getByTestId("locale")).toHaveTextContent("es");
    expect(document.documentElement.lang).toBe("es");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("es");

    fireEvent.click(screen.getByRole("button", { name: "to-en" }));
    expect(screen.getByText("Orders — SLA")).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("en");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
  });

  it("restores a persisted locale over the browser language", () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "es");
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");

    renderProbe();

    expect(screen.getByText("Órdenes — SLA")).toBeInTheDocument();
    expect(screen.getByTestId("locale")).toHaveTextContent("es");
  });

  it("detects Spanish from navigator.language when nothing is stored", () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("es-MX");

    renderProbe();

    expect(screen.getByText("Órdenes — SLA")).toBeInTheDocument();
    expect(screen.getByTestId("locale")).toHaveTextContent("es");
  });

  it("uses English for non-Spanish browser languages", () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("fr-FR");

    renderProbe();

    expect(screen.getByText("Orders — SLA")).toBeInTheDocument();
    expect(screen.getByTestId("locale")).toHaveTextContent("en");
  });

  it("keeps both dictionaries in sync", () => {
    const esKeys = Object.keys(dictionaries.es).sort();
    const enKeys = Object.keys(dictionaries.en).sort();
    expect(enKeys).toEqual(esKeys);

    for (const key of esKeys) {
      const placeholder = (value: string) =>
        [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(placeholder(dictionaries.en[key as keyof typeof dictionaries.en])).toEqual(
        placeholder(dictionaries.es[key as keyof typeof dictionaries.es])
      );
    }
  });
});
