import { useId } from "react";
import { useI18n, type Locale } from "../i18n/index.js";
import { cn } from "../lib/utils.js";

interface LanguageSelectProps {
  className?: string;
}

/**
 * Header/login language switch. Options are shown in their own language, which
 * is the usual convention for language pickers.
 */
export function LanguageSelect({ className }: LanguageSelectProps) {
  const { locale, setLocale, t } = useI18n();
  const id = useId();

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <label htmlFor={id} className="sr-only">
        {t("language.label")}
      </label>
      <select
        id={id}
        value={locale}
        onChange={(event) => setLocale(event.target.value as Locale)}
        className="rounded-md border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <option value="es">{t("language.es")}</option>
        <option value="en">{t("language.en")}</option>
      </select>
    </div>
  );
}
