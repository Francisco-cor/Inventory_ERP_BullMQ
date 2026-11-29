export {
  LOCALES,
  dictionaries,
  type Locale,
  type Translate,
  type TranslateParams,
  type TranslationKey,
} from "./dictionaries.js";
export {
  I18nProvider,
  I18nContext,
  LOCALE_STORAGE_KEY,
  createTranslator,
  detectLocale,
  interpolate,
  useI18n,
  type I18nContextValue,
} from "./I18nProvider.js";
