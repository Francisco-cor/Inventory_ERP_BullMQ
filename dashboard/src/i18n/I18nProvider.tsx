import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  dictionaries,
  LOCALES,
  type Locale,
  type Translate,
  type TranslateParams,
  type TranslationKey,
} from "./dictionaries.js";

export const LOCALE_STORAGE_KEY = "erp.locale";

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: Translate;
}

export const I18nContext = createContext<I18nContextValue | null>(null);

function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

function readStoredLocale(): Locale | null {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : null;
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); detection
    // from the browser is still a safe fallback.
    return null;
  }
}

/**
 * `es` is the only explicit language mapping; any other browser language
 * resolves to English, which is the project's primary language.
 */
export function detectLocale(): Locale {
  const stored = readStoredLocale();
  if (stored) return stored;
  const language = typeof navigator === "undefined" ? "en" : navigator.language;
  return language.toLowerCase().startsWith("es") ? "es" : "en";
}

export function interpolate(template: string, params?: TranslateParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in params ? String(params[key]) : match
  );
}

export function createTranslator(locale: Locale): Translate {
  return (key: TranslationKey, params?: TranslateParams) =>
    interpolate(dictionaries[locale][key], params);
}

interface I18nProviderProps {
  children: ReactNode;
  /** Test/embedded override; the app detects and persists the locale itself. */
  initialLocale?: Locale;
}

export function I18nProvider({ children, initialLocale }: I18nProviderProps) {
  const [locale, setLocale] = useState<Locale>(() => initialLocale ?? detectLocale());

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Persistence is best-effort; the language still applies to this session.
    }
  }, [locale]);

  const t = useMemo(() => createTranslator(locale), [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale: (next: Locale) => setLocale(next), t }),
    [locale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n must be used within I18nProvider");
  return context;
}

export { LOCALES, dictionaries };
export type { Locale, Translate, TranslateParams, TranslationKey };
