import de from './de.json';
import en from './en.json';
import es from './es.json';
import ru from './ru.json';
import zhCN from './zh-CN.json';

/**
 * Single registration point for all UI language packs.
 *
 * To add a new language:
 *   1. Copy `src/locales/en.json` to `src/locales/<code>.json` and translate `_meta` + `messages`.
 *   2. Import it above and append it to `LOCALE_PACKS` below.
 *   3. Run `bash scripts/check.sh` — `tests/i18n.test.ts` verifies 100% key and placeholder parity.
 */

export type MessageCatalog = typeof en.messages;
export type MessageKey = keyof MessageCatalog;
export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

export interface LocaleMeta {
  readonly code: string;
  readonly label: string;
  readonly englishName: string;
  readonly bcp47: string;
  readonly dir: 'ltr' | 'rtl';
}

export interface LocalePack {
  readonly _meta: LocaleMeta;
  readonly _plurals?: Readonly<
    Partial<Record<MessageKey, Readonly<Partial<Record<PluralCategory, string>>>>>
  >;
  readonly messages: Readonly<Record<MessageKey, string>>;
}

export const CANONICAL_LOCALE = 'en' as const;

export const LOCALE_PACKS: readonly LocalePack[] = [
  en as LocalePack,
  de as LocalePack,
  es as LocalePack,
  ru as LocalePack,
  zhCN as LocalePack,
];

export type LocaleCode = (typeof LOCALE_PACKS)[number]['_meta']['code'];
