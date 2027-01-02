-- Auto-publish: a gallery can take over added builds and edits of published ones by itself. A manager
-- turns it on. See docs/build-watch.md.

ALTER TABLE watch_galleries ADD COLUMN auto_publish INTEGER NOT NULL DEFAULT 0;
-- Who turned it on. In an organization it works only while this person is an active owner or admin.
ALTER TABLE watch_galleries ADD COLUMN auto_publish_enabled_by TEXT REFERENCES users(id) ON DELETE SET NULL;
-- Increases when a person decides about the gallery: publication, withdrawal and moderation. `revision`
-- also counts what auto-publish writes, so a newer revision of the same epoch is only that.
ALTER TABLE watch_galleries ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0;
