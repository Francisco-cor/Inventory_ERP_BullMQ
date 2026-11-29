import type { Locale } from "../i18n/index.js";

export function formatNumber(
  value: number,
  locale: Locale,
  options: Intl.NumberFormatOptions = {}
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

function isSupportedCurrency(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const supported = intl.supportedValuesOf?.("currency");
  return supported ? supported.includes(code) : true;
}

/**
 * Money is a decimal amount plus its ISO-4217 snapshot. If the code is missing
 * or unsupported, fall back to a plain localized number instead of guessing a
 * currency symbol.
 */
export function formatMoney(value: number, currency: string | undefined, locale: Locale): string {
  if (currency && isSupportedCurrency(currency)) {
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value);
    } catch {
      // Invalid ISO code: fall through to the numeric representation.
    }
  }
  return formatNumber(value, locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function toDate(value: string | number | Date): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(value: string | number | Date, locale: Locale): string {
  const date = toDate(value);
  if (!date) return String(value);
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function formatTime(value: string | number | Date, locale: Locale): string {
  const date = toDate(value);
  if (!date) return String(value);
  return new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(date);
}

export function formatDuration(seconds: number, locale: Locale): string {
  return `${formatNumber(seconds, locale)}s`;
}
