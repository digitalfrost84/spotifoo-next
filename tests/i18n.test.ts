import { describe, expect, it } from 'vitest';
import { FONT_LIST } from '../src/domain/fonts';
import {
  createTranslator,
  getAvailableLocales,
  interpolateMessage,
  normalizeLanguageSetting,
  resolveLocale,
} from '../src/domain/i18n';
import { DEFAULT_SETTINGS, parseSettings } from '../src/domain/settings';
import { THEME_LIST } from '../src/domain/themes';
import { CANONICAL_LOCALE, LOCALE_PACKS, type MessageKey } from '../src/locales';

function extractPlaceholders(template: string): string[] {
  const tokens = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    tokens.add(match[1]!);
  }
  return Array.from(tokens).sort();
}

describe('locale pack integrity & parity', () => {
  const canonicalPack = LOCALE_PACKS.find((p) => p._meta.code === CANONICAL_LOCALE);

  it('registers English as canonical pack alongside German, Spanish, Russian, and Simplified Chinese with unique codes', () => {
    expect(canonicalPack).toBeDefined();
    const codes = LOCALE_PACKS.map((p) => p._meta.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual(['en', 'de', 'es', 'ru', 'zh-CN']);

    const metas = getAvailableLocales();
    expect(metas.length).toBe(LOCALE_PACKS.length);
    for (const meta of metas) {
      expect(meta.code.trim().length).toBeGreaterThan(0);
      expect(meta.label.trim().length).toBeGreaterThan(0);
      expect(meta.englishName.trim().length).toBeGreaterThan(0);
      expect(meta.bcp47.trim().length).toBeGreaterThan(0);
      expect(['ltr', 'rtl']).toContain(meta.dir);
    }
  });

  it('enforces exact key parity, non-empty values, and matching {placeholders} across all locale packs and CLDR _plurals', () => {
    expect(canonicalPack).toBeDefined();
    const canonicalMessages = canonicalPack!.messages as Record<string, string>;
    const canonicalKeys = Object.keys(canonicalMessages).sort();
    expect(canonicalKeys.length).toBeGreaterThan(100);
    const validPluralCategories = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

    for (const pack of LOCALE_PACKS) {
      const messages = pack.messages as Record<string, string>;
      const packKeys = Object.keys(messages).sort();

      const missing = canonicalKeys.filter((k) => !(k in messages));
      const extra = packKeys.filter((k) => !(k in canonicalMessages));

      expect(missing, `${pack._meta.code} missing keys`).toEqual([]);
      expect(extra, `${pack._meta.code} extra keys`).toEqual([]);

      for (const key of canonicalKeys) {
        const value = messages[key];
        expect(typeof value, `${pack._meta.code}:${key} type`).toBe('string');
        expect(value!.trim().length, `${pack._meta.code}:${key} non-empty`).toBeGreaterThan(0);

        const expectedPlaceholders = extractPlaceholders(canonicalMessages[key]!);
        const actualPlaceholders = extractPlaceholders(value!);
        expect(actualPlaceholders, `${pack._meta.code}:${key} placeholders`).toEqual(
          expectedPlaceholders,
        );
      }

      if (pack._plurals) {
        for (const [pluralKey, forms] of Object.entries(pack._plurals)) {
          expect(
            pluralKey in canonicalMessages,
            `${pack._meta.code} _plurals references unknown key '${pluralKey}'`,
          ).toBe(true);
          const expectedPlaceholders = extractPlaceholders(canonicalMessages[pluralKey]!);
          for (const [cat, tpl] of Object.entries(forms ?? {})) {
            expect(validPluralCategories.has(cat), `${pack._meta.code}:${pluralKey} invalid category ${cat}`).toBe(
              true,
            );
            expect(typeof tpl).toBe('string');
            expect(tpl!.trim().length).toBeGreaterThan(0);
            expect(
              extractPlaceholders(tpl!),
              `${pack._meta.code} _plurals[${pluralKey}][${cat}] placeholders`,
            ).toEqual(expectedPlaceholders);
          }
        }
      }
    }
  });

  it('covers every registered theme and font preset with locale keys', () => {
    const messages = canonicalPack!.messages as Record<string, string>;
    for (const theme of THEME_LIST) {
      expect(messages[`theme.${theme.id}.desc`], `missing theme.${theme.id}.desc`).toBeTruthy();
    }
    for (const font of FONT_LIST) {
      expect(messages[`font.${font.id}.name`], `missing font.${font.id}.name`).toBeTruthy();
      expect(messages[`font.${font.id}.desc`], `missing font.${font.id}.desc`).toBeTruthy();
    }
  });
});

describe('language resolution & normalization', () => {
  it('normalizes persisted settings safely across all 5 locales while preserving canonical case', () => {
    expect(normalizeLanguageSetting('auto')).toBe('auto');
    expect(normalizeLanguageSetting('en')).toBe('en');
    expect(normalizeLanguageSetting('DE')).toBe('de');
    expect(normalizeLanguageSetting('de-AT')).toBe('de');
    expect(normalizeLanguageSetting('en_GB')).toBe('en');
    expect(normalizeLanguageSetting('es-MX')).toBe('es');
    expect(normalizeLanguageSetting('ES_419')).toBe('es');
    expect(normalizeLanguageSetting('ru-RU')).toBe('ru');
    expect(normalizeLanguageSetting('ru_KZ')).toBe('ru');
    expect(normalizeLanguageSetting('zh-CN')).toBe('zh-CN');
    expect(normalizeLanguageSetting('zh-cn')).toBe('zh-CN');
    expect(normalizeLanguageSetting('zh_CN')).toBe('zh-CN');
    expect(normalizeLanguageSetting('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeLanguageSetting('zh')).toBe('zh-CN');
    expect(normalizeLanguageSetting('zz-ZZ')).toBe('auto');
    expect(normalizeLanguageSetting('')).toBe('auto');
    expect(normalizeLanguageSetting(null)).toBe('auto');
    expect(normalizeLanguageSetting(42)).toBe('auto');
  });

  it('resolves auto mode from preferred languages with English fallback', () => {
    expect(resolveLocale('auto', ['de-DE', 'en-US'])).toBe('de');
    expect(resolveLocale('auto', ['de-AT'])).toBe('de');
    expect(resolveLocale('auto', ['es-419', 'en-US'])).toBe('es');
    expect(resolveLocale('auto', ['ru-RU', 'en-US'])).toBe('ru');
    expect(resolveLocale('auto', ['zh-CN', 'en-US'])).toBe('zh-CN');
    expect(resolveLocale('auto', ['zh-Hans', 'en-US'])).toBe('zh-CN');
    expect(resolveLocale('auto', ['en-GB', 'de-DE'])).toBe('en');
    expect(resolveLocale('auto', ['fr-FR', 'ru-RU'])).toBe('ru');
    expect(resolveLocale('auto', ['fr-FR', 'ja-JP'])).toBe('en');
    expect(resolveLocale('auto', [])).toBe('en');
  });

  it('respects explicit language override over browser languages', () => {
    expect(resolveLocale('de', ['en-US'])).toBe('de');
    expect(resolveLocale('en', ['de-DE'])).toBe('en');
    expect(resolveLocale('es', ['en-US'])).toBe('es');
    expect(resolveLocale('ru', ['en-US'])).toBe('ru');
    expect(resolveLocale('zh-CN', ['en-US'])).toBe('zh-CN');
  });

  it('persists and normalizes language in parseSettings', () => {
    expect(DEFAULT_SETTINGS.language).toBe('auto');
    expect(parseSettings({ language: 'en' }).language).toBe('en');
    expect(parseSettings({ language: 'de-DE' }).language).toBe('de');
    expect(parseSettings({ language: 'es-ES' }).language).toBe('es');
    expect(parseSettings({ language: 'ru' }).language).toBe('ru');
    expect(parseSettings({ language: 'zh-cn' }).language).toBe('zh-CN');
    expect(parseSettings({ language: 'invalid-xx' }).language).toBe('auto');
    expect(parseSettings(null).language).toBe('auto');
  });
});

describe('translator interpolation, fallback & formatting', () => {
  it('performs single-pass interpolation without re-evaluating user values', () => {
    expect(interpolateMessage('Hello {name}, {count} tracks', { name: 'Alex', count: 5 })).toBe(
      'Hello Alex, 5 tracks',
    );
    // Single-pass safety: a value containing `{other}` must NOT be substituted again.
    expect(interpolateMessage('{a} / {b}', { a: '{b}', b: 'INJECTED' })).toBe('{b} / INJECTED');
    expect(interpolateMessage('Keep {missing}', {})).toBe('Keep {missing}');
  });

  it('translates cleanly across all 5 locales (including Slavic CLDR plurals for Russian) and falls back per key to English', () => {
    const en = createTranslator('en');
    const de = createTranslator('de');
    const es = createTranslator('es');
    const ru = createTranslator('ru');
    const zh = createTranslator('zh-CN');

    expect(en.t('settings.btnClose')).toBe('Close');
    expect(de.t('settings.btnClose')).toBe('Schließen');
    expect(es.t('settings.btnClose')).toBe('Cerrar');
    expect(ru.t('settings.btnClose')).toBe('Закрыть');
    expect(zh.t('settings.btnClose')).toBe('关闭');

    expect(en.plural(1, 'bridge.copiedOne', 'bridge.copiedOther')).toBe('1 track copied');
    expect(en.plural(1234, 'bridge.copiedOne', 'bridge.copiedOther')).toBe('1,234 tracks copied');
    expect(de.plural(1, 'bridge.copiedOne', 'bridge.copiedOther')).toBe('1 Titel kopiert');
    expect(de.plural(1234, 'bridge.copiedOne', 'bridge.copiedOther')).toBe('1.234 Titel kopiert');
    expect(es.plural(1, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('1 pista');
    expect(es.plural(5, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('5 pistas');
    expect(zh.plural(1, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('1 首曲目');
    expect(zh.plural(25, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('25 首曲目');

    // Russian CLDR plural categories: one (1, 21), few (2..4, 22..24), many (0, 5..20, 25..30)
    expect(ru.plural(1, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('1 трек');
    expect(ru.plural(3, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('3 трека');
    expect(ru.plural(5, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('5 треков');
    expect(ru.plural(11, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('11 треков');
    expect(ru.plural(21, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('21 трек');
    expect(ru.plural(24, 'playlist.trackCountOne', 'playlist.trackCountOther')).toBe('24 трека');
    expect(ru.plural(21, 'bridge.copiedOne', 'bridge.copiedOther')).toBe('Скопирован 21 трек');
    expect(ru.plural(2, 'bridge.copiedOne', 'bridge.copiedOther')).toBe('Скопировано 2 трека');
    expect(ru.plural(12, 'bridge.copiedOne', 'bridge.copiedOther')).toBe('Скопировано 12 треков');

    // Partial custom override falls back to pack/English on empty values
    const custom = createTranslator('de', {
      'settings.btnClose': 'Zumachen',
      'queue.heading': '',
    } as Partial<Record<MessageKey, string>>);
    expect(custom.t('settings.btnClose')).toBe('Zumachen');
    expect(custom.t('queue.heading')).toBe('Warteschlange');

    expect(en.formatDecimal(1.5, 1)).toBe('1.5');
    expect(de.formatDecimal(1.5, 1)).toBe('1,5');
    expect(ru.formatDecimal(1.5, 1)).toBe('1,5');
  });
});
