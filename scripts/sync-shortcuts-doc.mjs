#!/usr/bin/env node
/**
 * Generate or verify docs/SHORTCUTS.md from src/domain/shortcuts.ts and src/locales/en.json,
 * and enforce full bi-directional consistency across:
 *   1. src/domain/shortcuts.ts (Single Source of Truth)
 *   2. src/locales/en.json & src/locales/de.json (UI tooltips, placeholders, <kbd> badges, F1 dialog)
 *   3. src/ runtime handlers & foo_ui_webview2 setReservedKeys()
 *   4. docs/SHORTCUTS.md, README.md & public-release/README.md
 *   5. scripts/e2e.mjs regression suite
 *
 * Usage:
 *   node scripts/sync-shortcuts-doc.mjs          # regenerate docs/SHORTCUTS.md
 *   node scripts/sync-shortcuts-doc.mjs --check  # fail-closed drift check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SHORTCUTS_TS = path.join(ROOT, 'src', 'domain', 'shortcuts.ts');
const LOCALES_DIR = path.join(ROOT, 'src', 'locales');
const LOCALES_INDEX_TS = path.join(LOCALES_DIR, 'index.ts');
const EN_JSON = path.join(LOCALES_DIR, 'en.json');
const DOC_OUT = path.join(ROOT, 'docs', 'SHORTCUTS.md');
const README_CANDIDATES = [
  path.join(ROOT, 'public-release', 'README.md'),
  path.join(ROOT, 'README.md'),
];

const localesIndexSrc = fs.readFileSync(LOCALES_INDEX_TS, 'utf8');
const localeFiles = fs
  .readdirSync(LOCALES_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort();
const localePacks = localeFiles.map((file) => {
  const parsed = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, file), 'utf8'));
  return [file, parsed.messages];
});
const en = JSON.parse(fs.readFileSync(EN_JSON, 'utf8')).messages;
const tsSrc = fs.readFileSync(SHORTCUTS_TS, 'utf8');

function extractBalancedArrayGroups(src) {
  const startMarker = 'export const SHORTCUT_GROUPS';
  const startIdx = src.indexOf(startMarker);
  if (startIdx < 0) return [];
  const eqIdx = src.indexOf('=', startIdx);
  if (eqIdx < 0) return [];
  const arrStart = src.indexOf('[', eqIdx);
  if (arrStart < 0) return [];
  let depth = 0;
  let arrEnd = -1;
  for (let i = arrStart; i < src.length; i++) {
    if (src[i] === '[') depth++;
    else if (src[i] === ']') {
      depth--;
      if (depth === 0) {
        arrEnd = i;
        break;
      }
    }
  }
  if (arrEnd < 0) return [];
  const block = src.slice(arrStart + 1, arrEnd);

  const parsedGroups = [];
  const groupHeaderRe = /\{\s*id:\s*'([^']+)',\s*titleKey:\s*'([^']+)',\s*items:\s*\[/g;
  for (const gm of block.matchAll(groupHeaderRe)) {
    const [, groupId, titleKey] = gm;
    const itemsStart = gm.index + gm[0].length;
    let d = 1;
    let itemsEnd = itemsStart;
    for (; itemsEnd < block.length; itemsEnd++) {
      if (block[itemsEnd] === '[') d++;
      else if (block[itemsEnd] === ']') {
        d--;
        if (d === 0) break;
      }
    }
    const itemsBlock = block.slice(itemsStart, itemsEnd);
    const items = [];
    const itemRe =
      /\{\s*id:\s*'([^']+)',\s*group:\s*'([^']+)',\s*scope:\s*'([^']+)',\s*keyLabelKey:\s*'([^']+)',\s*descKey:\s*'([^']+)',\s*tokens:\s*\[([^\]]*)\](?:,\s*uiHintKeys:\s*\[([^\]]*)\])?,?\s*\}/gs;
    for (const im of itemsBlock.matchAll(itemRe)) {
      const [, id, itemGroup, scope, keyLabelKey, descKey, tokensRaw, hintsRaw] = im;
      const tokens = Array.from(tokensRaw.matchAll(/'([^']+)'/g), (m) => m[1]);
      const uiHintKeys = hintsRaw
        ? Array.from(hintsRaw.matchAll(/'([^']+)'/g), (m) => m[1])
        : [];
      items.push({ id, group: itemGroup, scope, keyLabelKey, descKey, tokens, uiHintKeys });
    }
    parsedGroups.push({ id: groupId, titleKey, items });
  }
  return parsedGroups;
}

const groups = extractBalancedArrayGroups(tsSrc);
if (groups.length === 0 || groups.some((g) => g.items.length === 0)) {
  console.error('FAIL: Could not parse SHORTCUT_GROUPS from src/domain/shortcuts.ts');
  process.exit(1);
}

const errors = [];
const allTokens = new Set();

/**
 * Normalize localized shortcut notation across all shipped locales (`en`, `de`,
 * `es`, `ru`, `zh-CN`, etc.) into canonical English tokens so both forward and
 * reverse UI-hint checks work identically across every registered language pack.
 */
function normalizeShortcutText(raw) {
  return String(raw)
    .replaceAll('（', '(')
    .replaceAll('）', ')')
    // German
    .replaceAll('Strg', 'Ctrl')
    .replaceAll('Leertaste', 'Space')
    .replaceAll('Entf', 'Del')
    .replaceAll('Pos1', 'Home')
    .replaceAll('Ende', 'End')
    .replaceAll('Bild↑', 'PgUp')
    .replaceAll('Bild↓', 'PgDn')
    // Spanish
    .replace(/\bEspacio\b/g, 'Space')
    .replace(/\bSupr\b/g, 'Del')
    .replace(/\bInicio\b/g, 'Home')
    .replace(/\bFin\b/g, 'End')
    .replaceAll('RePág', 'PgUp')
    .replaceAll('AvPág', 'PgDn')
    // Russian
    .replaceAll('Пробел', 'Space')
    .replaceAll('пробел', 'Space')
    // Simplified Chinese
    .replaceAll('空格键', 'Space')
    .replaceAll('空格', 'Space')
    .replace(/Ctrl\s*\+\s*\+/g, 'Ctrl++')
    .replace(/Ctrl\s*\+\s*[-−]/g, 'Ctrl+-')
    .replace(/Ctrl\s*\+\s*0/g, 'Ctrl+0')
    .replace(/Ctrl−/g, 'Ctrl+-')
    .replace(/Ctrl\+(?=\s|\/|$)/g, 'Ctrl++')
    .replace(/\b(Ctrl|Alt|Shift)\s*\+\s*/g, '$1+');
}

for (const [lang, pack] of localePacks) {
  if (!localesIndexSrc.includes(`./${lang}`)) {
    errors.push(`src/locales/${lang} exists on disk but is not imported in src/locales/index.ts`);
  }
  if (!pack['shortcuts.hostNote']) errors.push(`Missing ${lang} key: shortcuts.hostNote`);
}

for (const g of groups) {
  for (const [lang, pack] of localePacks) {
    if (!pack[g.titleKey]) errors.push(`Missing ${lang} key: ${g.titleKey}`);
  }
  for (const item of g.items) {
    for (const [lang, pack] of localePacks) {
      if (!pack[item.keyLabelKey]) errors.push(`Missing ${lang} key: ${item.keyLabelKey}`);
      if (!pack[item.descKey]) errors.push(`Missing ${lang} key: ${item.descKey}`);
    }
    for (const tok of item.tokens) allTokens.add(tok);
  }
}

// 1. Forward UI-hint verification: every declared uiHintKey must exist in every locale pack
// and actually mention at least one canonical token of its owning ShortcutSpec.
for (const g of groups) {
  for (const item of g.items) {
    for (const hintKey of item.uiHintKeys) {
      for (const [lang, pack] of localePacks) {
        const val = pack[hintKey];
        if (!val) {
          errors.push(`${lang}: missing uiHintKey '${hintKey}' declared by shortcut '${item.id}'`);
          continue;
        }
        const norm = normalizeShortcutText(val);
        const matched = item.tokens.some((tok) => norm.includes(normalizeShortcutText(tok)));
        if (!matched) {
          errors.push(
            `${lang}['${hintKey}'] ("${val}") does not mention any registered token of shortcut '${item.id}' (${item.tokens.join(', ')})`,
          );
        }
      }
    }
  }
}

// 2. Reverse UI-hint scan: scan ALL non-`shortcuts.*` messages in every locale pack
// to guarantee NO tooltip, placeholder, or <kbd> string advertises an unregistered shortcut!
const localeComboRe =
  /(?:(?:Ctrl|Alt|Shift)\+)+(?:F\d{1,2}|Tab|Enter|Space|Esc|Del|[A-Za-z0-9](?![A-Za-z])|[,./↑↓←→+\-])|\bF(?:[1-9]|1[0-2])\b/g;
const parenSingleKeyRe = /\((Esc|Space|M|Del)\)/g;

for (const [lang, pack] of localePacks) {
  for (const [key, rawVal] of Object.entries(pack)) {
    if (key.startsWith('shortcuts.')) continue;
    const norm = normalizeShortcutText(rawVal);
    for (const m of norm.matchAll(localeComboRe)) {
      const tok = m[0];
      if (!allTokens.has(tok)) {
        errors.push(
          `${lang}['${key}'] ("${rawVal}") advertises unregistered shortcut '${tok}' (register in src/domain/shortcuts.ts or fix UI copy)`,
        );
      }
    }
    for (const m of norm.matchAll(parenSingleKeyRe)) {
      const tok = m[1];
      if (!allTokens.has(tok)) {
        errors.push(
          `${lang}['${key}'] ("${rawVal}") advertises unregistered single-key shortcut '(${tok})'`,
        );
      }
    }
    if (key.includes('.kbd')) {
      const trimmed = norm.trim();
      if (!allTokens.has(trimmed)) {
        errors.push(
          `${lang}['${key}'] ("${rawVal}") <kbd> badge '${trimmed}' is not registered in src/domain/shortcuts.ts`,
        );
      }
    }
  }
}

// Build Markdown reference
const lines = [
  '<!-- GENERATED FROM src/domain/shortcuts.ts + src/locales/en.json via scripts/sync-shortcuts-doc.mjs — DO NOT EDIT DIRECTLY -->',
  '',
  '# Keyboard Shortcuts',
  '',
  'Press **`F1`** or **`?`** inside SpotiFoo Next at any time to open this reference in-app.',
  '',
];

for (const g of groups) {
  lines.push(`## ${en[g.titleKey]}`);
  lines.push('');
  lines.push('| Shortcut | Action |');
  lines.push('|---|---|');
  for (const item of g.items) {
    const keyText = String(en[item.keyLabelKey]).replaceAll('|', '\\|');
    const descText = String(en[item.descKey]).replaceAll('|', '\\|');
    lines.push(`| \`${keyText}\` | ${descText} |`);
  }
  lines.push('');
}

lines.push('## foobar2000 & Global Shortcuts');
lines.push('');
lines.push(String(en['shortcuts.hostNote']));
lines.push('');

const generated = lines.join('\n');

// Verify README shortcut backticks against registered tokens
const shortcutLikeRe =
  /`((?:(?:Ctrl|Alt|Shift)\s*[+\-]\s*)+(?:[A-Za-z0-9,./↑↓←→+\-−]|F\d{1,2}|Tab|Enter|Space|Esc|Del)|F(?:[1-4]|10|11)|Esc|Space|PgUp|PgDn|Home|End|↑|↓|\?|\/)`/g;

for (const readmePath of README_CANDIDATES) {
  if (!fs.existsSync(readmePath)) continue;
  const readme = fs.readFileSync(readmePath, 'utf8');
  const rel = path.relative(ROOT, readmePath);
  for (const m of readme.matchAll(shortcutLikeRe)) {
    const token = m[1];
    if (!allTokens.has(token)) {
      errors.push(
        `${rel}: mentions unregistered shortcut \`${token}\` (add to src/domain/shortcuts.ts or fix README)`,
      );
    }
  }
}

const checkMode = process.argv.includes('--check');

if (checkMode) {
  // Verify WebView2 bridge reserves shortcuts derived from src/domain/shortcuts.ts
  const bridgeSrc = fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'webview2Bridge.ts'), 'utf8');
  if (!bridgeSrc.includes('getHostReservedKeys') || !bridgeSrc.includes('setReservedKeys')) {
    errors.push(
      'src/bridge/webview2Bridge.ts must reserve theme shortcuts via getHostReservedKeys() + setReservedKeys()',
    );
  }

  // Verify App.tsx & TooltipLayer.tsx do not block Escape on manual tooltips (`[popover="manual"]`)
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'App.tsx'), 'utf8');
  const tooltipSrc = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'TooltipLayer.tsx'), 'utf8');
  if (appSrc.includes("querySelector('[popover]:popover-open')")) {
    errors.push(
      "src/App.tsx must query '[popover=\"auto\"]:popover-open' (never '[popover]:popover-open', which matches manual tooltips)",
    );
  }
  const tooltipSrcCode = tooltipSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  if (/Escape[\s\S]{0,160}stopPropagation/.test(tooltipSrcCode)) {
    errors.push(
      'src/ui/TooltipLayer.tsx must never call stopPropagation() on Escape (swallows active UI layer Escape)',
    );
  }

  // Verify Playwright E2E covers critical shortcuts, international layouts, tooltip-open Escape, and honest Esc hints
  // (only when the internal E2E harness is present in this checkout)
  const e2ePath = path.join(ROOT, 'scripts', 'e2e.mjs');
  if (fs.existsSync(e2ePath)) {
    const e2eSrc = fs.readFileSync(e2ePath, 'utf8');
    for (const [label, needle] of [
      ['Ctrl+F', "press('Control+f')"],
      ['Ctrl+K', "press('Control+k')"],
      ['F3', "press('F3')"],
      ['F2', "press('F2')"],
      ['F1', "press('F1')"],
      ['F4 global playback order', "press('F4')"],
      ['? help', "key: '?'"],
      ['Ctrl+B sidebar toggle', "press('Control+b')"],
      ['Ctrl+Shift+Q queue toggle', "press('Control+Shift+Q')"],
      ['Ctrl+Shift+L lyrics toggle', "press('Control+Shift+L')"],
      ['Ctrl++ zoom', "key: '+', ctrlKey: true"],
      ['Ctrl+- zoom', "key: '-', ctrlKey: true"],
      ['Ctrl+0 zoom reset', "key: '0', ctrlKey: true"],
      ['M mute', "press('m')"],
      ['German QWERTZ Shift+7 (/)', "code: 'Digit7'"],
      ['Lyrics Esc while tooltip open', 'btn-close-lyrics-drawer'],
    ]) {
      if (!e2eSrc.includes(needle)) {
        errors.push(`scripts/e2e.mjs is missing regression test for ${label} (expected ${needle})`);
      }
    }
  }

  // Verify every registered keyboard shortcut token in SHORTCUT_GROUPS is wired at its declared scope
  const handlerFiles = [
    path.join(ROOT, 'src', 'App.tsx'),
    path.join(ROOT, 'src', 'ui', 'PlaylistView.tsx'),
    path.join(ROOT, 'src', 'ui', 'Sidebar.tsx'),
    path.join(ROOT, 'src', 'ui', 'NowPlayingBar.tsx'),
    path.join(ROOT, 'src', 'ui', 'TopBar.tsx'),
    path.join(ROOT, 'src', 'ui', 'LibrarySearchDialog.tsx'),
  ];
  const handlersSrc = handlerFiles.map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  for (const g of groups) {
    for (const item of g.items) {
      if (item.tokens.length === 0) continue;
      if (
        (item.scope === 'global' || item.scope === 'workspace' || item.scope === 'non-action') &&
        !appSrc.includes(`'${item.id}'`) &&
        !item.tokens.some((tok) => !tok.includes(' ') && appSrc.includes(`'${tok}'`))
      ) {
        errors.push(
          `Global/workspace shortcut '${item.id}' (${item.tokens.join(', ')}) must be wired in src/App.tsx`,
        );
      }
      const byId = handlersSrc.includes(`'${item.id}'`) && handlersSrc.includes('matchesShortcut');
      const byAnyToken = item.tokens.some(
        (tok) =>
          !tok.includes(' ') &&
          !tok.includes('−') &&
          (handlersSrc.includes(`'${tok}'`) ||
            (tok === '↑' && handlersSrc.includes("'ArrowUp'")) ||
            (tok === '↓' && handlersSrc.includes("'ArrowDown'"))),
      );
      if (!byId && !byAnyToken) {
        errors.push(
          `Shortcut '${item.id}' (${item.tokens.join(', ')}) is documented in src/domain/shortcuts.ts but has no handler reference in src/`,
        );
      }
    }
  }

  if (!fs.existsSync(DOC_OUT)) {
    errors.push('docs/SHORTCUTS.md is missing (run: node scripts/sync-shortcuts-doc.mjs)');
  } else {
    const current = fs.readFileSync(DOC_OUT, 'utf8');
    if (current !== generated) {
      errors.push(
        'docs/SHORTCUTS.md is out of date with src/domain/shortcuts.ts (run: node scripts/sync-shortcuts-doc.mjs)',
      );
    }
  }
  if (errors.length > 0) {
    console.error('FAIL: Shortcut documentation or UI-hint drift detected:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  const totalItems = groups.reduce((n, g) => n + g.items.length, 0);
  console.log(
    `OK: docs/SHORTCUTS.md, ${localePacks.length} locale UI-hint packs (${localeFiles.join(', ')}), and README shortcut references verified (${totalItems} shortcuts across ${groups.length} groups)`,
  );
} else {
  if (errors.length > 0) {
    console.error('FAIL: Shortcut registry or UI-hint errors:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(DOC_OUT), { recursive: true });
  fs.writeFileSync(DOC_OUT, generated, 'utf8');
  console.log(`Generated ${path.relative(ROOT, DOC_OUT)}`);
}
