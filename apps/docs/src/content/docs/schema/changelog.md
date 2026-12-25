---
title: changelog/<version>[.<locale>].md
description: Complete Schema v3 reference for Markdown changelog files, supported locales, optional YAML frontmatter, multi-locale merging, and fallback rules.
---

Files under `changelog/` are **optional** Markdown patch notes that document changes between published versions of your ruleset.

## File naming

- **Single language:** `changelog/<version>.md` (for example, `changelog/v1.0.0.md`).
- **Multiple languages:** `changelog/<version>.<locale>.md` (for example, `changelog/v1.2.0.en.md` and `changelog/v1.2.0.ja.md`).

```text
changelog/
├── v1.0.0.md
├── v1.2.0.en.md
└── v1.2.0.ja.md
```

### Supported locales (14)

Only the 14 supported game catalog locales are recognized as a `.<locale>` filename suffix:

| Code | Language | Code | Language |
| --- | --- | --- | --- |
| `en` | English | `ru` | Russian |
| `ja` | Japanese | `pl` | Polish |
| `ko` | Korean | `zh-Hans` | Chinese (Simplified) |
| `fr` | French | `zh-Hant` | Chinese (Traditional) |
| `de` | German | `it` | Italian |
| `es` | Spanish | `tr` | Turkish |
| `pt-BR` | Portuguese (Brazil) | `th` | Thai |

Because version strings contain dots themselves (`v1.2.0`), anything after a dot that is **not** one of the 14 locale codes above is treated as part of `<version>`.

## Frontmatter and body

```markdown
---
version: "v1.2.0"
date: "2026-12-19"
title: "Mid-season: The Nurse & S-Tier adjustments"
---

- Moved **The Hillbilly** to A-Tier.
- Added an exception for **Unbreakable** against S-Tier killers.
```

| Frontmatter key | Type | Required | Description |
| --- | --- | :---: | --- |
| `version` | `string` or `number` | No | Version label. Defaults to `<version>` from the filename (without `.<locale>`). Numeric values are converted to strings. |
| `date` | `string` (`YYYY-MM-DD`) | No | Real ISO-8601 calendar date. For multi-locale entries, `date` only needs to be set in one of the files. |
| `title` | `LocalizedText` | No | Entry title (max 200 chars per locale). A plain string applies to that file's locale; a locale map may supply titles for multiple locales. |

Every frontmatter key is optional, and extra custom frontmatter keys are passed through without error.

## Multi-locale merging and fallback

When multiple files share the same `version`:

1. Their Markdown bodies are merged into a single changelog entry keyed by locale.
2. A file **without** a `.<locale>` suffix (`changelog/v1.2.0.md`) counts as `en`, which is the default fallback language.
3. Locales with an empty Markdown body are omitted from the merged entry.
4. **Duplicate error:** Providing two files for the same version and locale—for example, both `changelog/v1.2.0.md` (implicitly `en`) and `changelog/v1.2.0.en.md`—is a `duplicate_definition` error.

:::note[Visibility redaction]
When `visibility.show_groups` is `false` in [`manifest.yaml`](/schema/manifest/#visibility), group names and slugs are blanked out as whole words in public changelog entries as well as organizer notes.
:::
