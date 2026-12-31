# Translations (`src/locales/`)

`src/locales/en.json` is the canonical message catalog for SpotiFoo Next. Every other language pack mirrors its keys and placeholder tokens.

Shipped languages: English (`en`), German (`de`), Spanish (`es`), Russian (`ru`), and Simplified Chinese (`zh-CN`).

## Prerequisites

- Node.js `>= 20.19` and `bash`
- Dependencies installed (`npm install`)

## How to add a new language

1. **Copy the canonical pack:** Copy `src/locales/en.json` to `src/locales/<CODE>.json` using a BCP 47 tag (for example, `fr.json` or `pt-BR.json`).
2. **Fill in `_meta`:** Update `code` (must match the filename without `.json`), `label` (native name shown in Settings), `englishName`, `bcp47`, and `dir` (`"ltr"` or `"rtl"`).
3. **Translate `messages`:** Translate every string value while keeping `{placeholder}` tokens (such as `{count}` or `{name}`) identical to English.
4. **Add CLDR plural variants if needed:** For languages with more than two plural forms, add an optional `_plurals` block keyed by message ID and CLDR category (`zero`, `one`, `two`, `few`, `many`, `other`). See `src/locales/ru.json` for a working example.
5. **Register the pack:** Import the new JSON file in `src/locales/index.ts` and append it to `LOCALE_PACKS`. `LocaleCode` updates automatically from `LOCALE_PACKS`.
6. **Update the test suite and shortcut normalizer:**
   - Add your new locale code to the expected registered-codes list in `tests/i18n.test.ts` (and add representative translation/plural assertions if applicable).
   - If your translation localizes key names inside tooltips or badges (such as `Ctrl`, `Space`, `Del`, `Home`, `End`, `PgUp`, `PgDn`), add those mappings to `normalizeShortcutText()` in `scripts/sync-shortcuts-doc.mjs` so shortcut verification recognizes them.
7. **Run verification checks:**

   ```bash
   npm test                # Fast parity check via tests/i18n.test.ts
   bash scripts/check.sh   # Full check including shortcut-hint parity across all locales
   ```

   Both commands must exit `0`. `tests/i18n.test.ts` verifies that every key exists, no extra keys remain, every value is non-empty, and all `{placeholder}` tokens match English across both `messages` and `_plurals`.
8. **Review the live layout:** Start `npm run dev`, open `http://127.0.0.1:5173`, and choose the new language under **Settings → Language**. Check toolbar buttons, column headers, dialogs, and right-hand panels for clipped or overflowing labels.
