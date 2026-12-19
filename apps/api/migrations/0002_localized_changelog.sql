-- Markdown per locale, e.g. {"en":"...","ja":"..."}. NULL when the changelog is a single text, which
-- stays in changelog_md; otherwise changelog_md holds the default language.
ALTER TABLE ruleset_versions ADD COLUMN changelog_json TEXT;
