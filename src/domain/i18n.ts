import {
  CANONICAL_LOCALE,
  LOCALE_PACKS,
  type LocaleCode,
  type LocaleMeta,
  type LocalePack,
  type MessageKey,
  type PluralCategory,
} from '../locales';

export type { LocaleCode, LocaleMeta, LocalePack, MessageKey, PluralCategory };

/** `'auto'` tracks the host OS / browser locale; any registered code pins that language. */
export type LanguageSetting = 'auto' | LocaleCode;

export type TranslationParams = Readonly<Record<string, string | number>>;

export interface Translator {
  readonly locale: LocaleCode;
  readonly meta: LocaleMeta;
  readonly dir: 'ltr' | 'rtl';
  readonly t: (key: MessageKey, params?: TranslationParams) => string;
  readonly plural: (
    count: number,
    oneKey: MessageKey,
    otherKey: MessageKey,
    params?: TranslationParams,
  ) => string;
  readonly formatNumber: (value: number) => string;
  readonly formatDecimal: (value: number, fractionDigits?: number) => string;
}

const PACK_BY_CODE = new Map<string, LocalePack>(
  LOCALE_PACKS.map((pack) => [pack._meta.code.toLowerCase(), pack]),
);

const PACK_BY_PRIMARY = new Map<string, LocalePack>();
for (const pack of LOCALE_PACKS) {
  const primary = pack._meta.code.toLowerCase().split(/[-_]/)[0] ?? '';
  if (primary && !PACK_BY_PRIMARY.has(primary)) {
    PACK_BY_PRIMARY.set(primary, pack);
  }
}

const CANONICAL_PACK = PACK_BY_CODE.get(CANONICAL_LOCALE)!;

/**
 * Matches a BCP 47 / OS locale tag (e.g. `'zh-CN'`, `'zh_Hans_CN'`, `'es-419'`, `'ru-KZ'`)
 * to a registered LocalePack and returns its canonical `_meta.code` (preserving exact case
 * such as `'zh-CN'` so controlled `<select>` inputs never desync).
 */
function matchRegisteredPack(raw: string): LocalePack | undefined {
  const normalized = raw.trim().toLowerCase().replaceAll('_', '-');
  if (!normalized || normalized === 'auto') return undefined;
  const exact = PACK_BY_CODE.get(normalized);
  if (exact) return exact;
  const primary = normalized.split('-')[0] ?? '';
  return primary ? PACK_BY_PRIMARY.get(primary) : undefined;
}

/** Returns metadata for every registered locale pack in declaration order. */
export function getAvailableLocales(): readonly LocaleMeta[] {
  return LOCALE_PACKS.map((p) => p._meta);
}

/** Validates untrusted persisted language settings, collapsing unknown codes safely to `'auto'`. */
export function normalizeLanguageSetting(value: unknown): LanguageSetting {
  if (typeof value !== 'string') return 'auto';
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return 'auto';
  const matched = matchRegisteredPack(trimmed);
  return matched ? (matched._meta.code as LocaleCode) : 'auto';
}

/**
 * Resolves a LanguageSetting + browser/OS language list to a concrete registered LocaleCode.
 * Always produces a valid pack code (falling back to English) so callers never handle missing locales.
 */
export function resolveLocale(
  setting: LanguageSetting,
  preferredLanguages?: readonly string[],
): LocaleCode {
  const clean = normalizeLanguageSetting(setting);
  if (clean !== 'auto') return clean;

  const candidates =
    preferredLanguages && preferredLanguages.length > 0
      ? preferredLanguages
      : typeof navigator !== 'undefined'
        ? Array.isArray(navigator.languages) && navigator.languages.length > 0
          ? navigator.languages
          : navigator.language
            ? [navigator.language]
            : []
        : [];

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const matched = matchRegisteredPack(raw);
    if (matched) return matched._meta.code as LocaleCode;
  }

  return CANONICAL_LOCALE;
}

/**
 * Single-pass `{token}` interpolation so substituted values containing braces
 * are never re-interpolated.
 */
export function interpolateMessage(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

/**
 * Builds a pure, framework-free Translator with CLDR plural support (`Intl.PluralRules`)
 * and automatic per-key fallback to `en` so partial packs never render raw keys or throw.
 */
export function createTranslator(
  locale: LocaleCode,
  customMessages?: Partial<Record<MessageKey, string>>,
): Translator {
  const pack = matchRegisteredPack(locale) ?? CANONICAL_PACK;
  const numberFmt = new Intl.NumberFormat(pack._meta.bcp47);
  const pluralRules = new Intl.PluralRules(pack._meta.bcp47);

  const t = (key: MessageKey, params?: TranslationParams): string => {
    const override = customMessages?.[key];
    const raw =
      typeof override === 'string' && override.length > 0
        ? override
        : pack.messages[key] || CANONICAL_PACK.messages[key] || key;
    return interpolateMessage(raw, params);
  };

  const plural = (
    count: number,
    oneKey: MessageKey,
    otherKey: MessageKey,
    params?: TranslationParams,
  ): string => {
    const formattedParams = { count: numberFmt.format(count), ...params };
    const abs = Math.abs(count);
    if (abs === 1) {
      return t(oneKey, formattedParams);
    }
    const override = customMessages?.[otherKey];
    if (typeof override === 'string' && override.length > 0) {
      return interpolateMessage(override, formattedParams);
    }
    const category = pluralRules.select(abs) as PluralCategory;
    const cldrVariant = pack._plurals?.[otherKey]?.[category];
    if (typeof cldrVariant === 'string' && cldrVariant.length > 0) {
      return interpolateMessage(cldrVariant, formattedParams);
    }
    return t(otherKey, formattedParams);
  };

  const formatNumber = (value: number): string =>
    Number.isFinite(value) ? numberFmt.format(value) : String(value);

  const formatDecimal = (value: number, fractionDigits = 1): string => {
    if (!Number.isFinite(value)) return String(value);
    return new Intl.NumberFormat(pack._meta.bcp47, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value);
  };

  return {
    locale: pack._meta.code as LocaleCode,
    meta: pack._meta,
    dir: pack._meta.dir,
    t,
    plural,
    formatNumber,
    formatDecimal,
  };
}

let activeTranslator: Translator = createTranslator(CANONICAL_LOCALE);

export function setActiveTranslator(translator: Translator): void {
  activeTranslator = translator;
}

export function getActiveTranslator(): Translator {
  return activeTranslator;
}
