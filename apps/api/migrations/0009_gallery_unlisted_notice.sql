-- Whether the ruleset was unlisted at the last publication by a person, so that an update warns only when
-- that is new. NULL for galleries published before, which are warned about once more. See docs/build-watch.md.

ALTER TABLE watch_galleries ADD COLUMN published_unlisted INTEGER;
