# Ready by Daylight — Translator & Internationalization (`i18n`) Guide

Ready by Daylight separates localization into three clean, contributor-friendly layers so adding a new language requires **zero application logic edits**.

---

## 1. Three Localization Layers

1. **Application UI Strings (`apps/web/src/i18n/locales/<locale>.json`):**
   - Plain, flat-namespaced JSON files containing UI labels, button text, accessibility hints, and rule-violation message templates (`{{perk}}`, `{{limit}}`, `{{killer}}`).
   - Built-in locales:
     - `en` (English — source of truth)
     - `ja` (日本語 — Japanese)
2. **DbD Master Game Catalog (`packages/catalog/data/locales/<locale>.json`):**
   - Official *Dead by Daylight* names for Killers, Survivors, Perks, Items, Item Add-ons, Power Add-ons, Offerings, Maps, and Chapters, keyed by canonical entity slug (`dead_hard`, `the_nurse`, etc.).
   - Pre-populated across official DbD languages (`en`, `ja`, `ko`, `fr`, `de`, `es`, `pt-BR`, `ru`, `pl`, `zh-Hans`, `zh-Hant`, `it`, `tr`, `th`), with automatic fallback to `en` if a newly released chapter lacks a translation.
   - Optional per language, and registered in [`packages/catalog/src/locales/index.ts`](../packages/catalog/src/locales/index.ts):
     - `packages/catalog/data/aliases/<locale>.json`: nicknames and abbreviations, as category -> slug -> list.
     - `packages/catalog/data/readings/<locale>.json`: how a displayed name is read, as name -> reading. It also decides the order of names.
   - Once registered, both are used everywhere without further code: catalog search on the site and over MCP, and the "Did you mean" suggestions of the compiler and the editing tools.
3. **Organizer-Authored Content (`LocalizedText` in YAML & Changelogs):**
   - Organizers can write notes, ruleset names, group titles, and changelogs as either a single string:
     ```yaml
     notes: "Only brown add-ons permitted."
     ```
     or a locale map:
     ```yaml
     notes:
       en: "Only brown add-ons permitted."
       ja: "コモン（茶）アドオンのみ使用可能。"
     ```
   - Changelogs can also be split into one Markdown file per language, such as `changelog/v1.0.0.en.md` and `changelog/v1.0.0.ja.md` (see [`balancing-schema.md`](balancing-schema.md), section 3.7). The publish API takes the same map as `changelogMd`.
   - `resolveLocalizedText(value, activeLocale, fallbackLocale = 'en')` automatically picks the best match.

---

## 2. How to Add a New UI Language

1. Copy [`apps/web/src/i18n/locales/en.json`](../apps/web/src/i18n/locales/en.json) to `apps/web/src/i18n/locales/<bcp47-code>.json` (for example `ko.json` or `fr.json`).
2. Translate the values while keeping `{{placeholder}}` tokens intact.
3. Register the locale metadata (`code`, `nativeName`, `direction`) in `apps/web/src/i18n/index.ts`.
4. Run validation from the repository root:
   ```bash
   pnpm i18n:check
   ```
   This script verifies key parity, ensures no `{{placeholder}}` tokens were dropped or mistyped, and checks catalog locale integrity.
