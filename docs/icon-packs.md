# Icon packs

`rbd assets import <folder|image>` copies game icons that a user has as files into their data folder, where `rbd serve` finds them. This page is about how files are recognized and how to maintain the names. The [workflow guide](../apps/docs/src/content/docs/guides/workflows.md) explains the command to users.

No image of the game belongs in this repository or in the npm package. The tests use generated pictures and lists of file names.

## Parts

| File | Task |
| --- | --- |
| [icon-packs.ts](../packages/catalog/src/scripts/icon-packs.ts) | Path of a file -> catalog entries. Reads no files |
| [game-icon-names.ts](../packages/catalog/src/scripts/game-icon-names.ts) | The game's file names that differ from the English name |
| [icon-pack.ts](../apps/sandbox/src/icon-pack.ts) | Finds the files of a pack, chooses among several for one icon, converts them |
| [assets.ts](../apps/sandbox/src/assets.ts) | Merges them into the managed folder and records where each is from |

## Recognition

1. **Names of the game** (`game`): `iconPerks_`, `iconAddon_`, `iconItems_` and `iconFavors_`, also with `T_UI_` in front, and portraits (`K01_TheTrapper_Portrait`, `K22_charSelect_portrait`). Case and punctuation are ignored. The rest of the name is looked up in the table, then among the English names of the catalog. Folders do not matter, except as below.
2. **Category and slug** (`rbd`): `perks/dead_hard`, `killers/trapper`, `power_addons/nurse/plaid_flannel`, and every path of the icon manifest. The two folder names above the imported folder or file count as well.

Anything else is reported. A name is never matched because it looks similar.

Several files can be for one icon. A file with a current name wins over one with a former name or in a folder of spare versions (`NoLicense`, `DLC6`, `Xipre`), and an icon wins over a portrait that stands in for it. Files of equal standing must have the same content; otherwise the import stops before it writes.

A checkout of [shenapse/dbd-assets](https://github.com/shenapse/dbd-assets) is the one exception, recognized by its `images` and `data/entities` folders. Its adapter uses the metadata there and cuts out portraits, exactly as `pnpm assets:sync` does. No other pack is processed.

## Sources of the names

- A dump of the game's own tables from 2023, which pairs each display name with its icon path ([jesterret/DBDPakTrack](https://github.com/jesterret/DBDPakTrack)).
- A public index that pairs entries with icon paths up to 2026 ([LINDECKER-Charles/dbd-patch-recap](https://github.com/LINDECKER-Charles/dbd-patch-recap)).
- Lists of file names in public icon packs. They show which names exist, not what the pictures are.

All 3,382 pairs of the first two that have a catalog entry give the expected entry. [game-icon-files.tsv](../packages/catalog/test/fixtures/game-icon-files.tsv) keeps the file names with the result of that check as a regression test. Its answers were written by the matcher after the check, so the test shows that a change alters a result, not that a new name is right.

### Adding names

When a new chapter is in the catalog, most of its files are recognized by their English names. Import a pack with `--dry-run --json` and look at `unrecognized` for files with the reason `not in the catalog`. Add a line to `current` only with a source that pairs the file with the entry, or after looking at the picture. Move a name that the game no longer uses to `former`. Then add the file to the fixture. The matcher throws if a line names a slug that the catalog lacks.

## Coverage

The Studio shows 1,400 icons. By file name alone:

| Names in | Icons |
| --- | --- |
| The game's files in 2023 | 1,006 |
| All lists above together | 1,399 |

The one that none has in a usable form is the Slasher's Mirror Shards, which shares its file name with the Good Guy's and is only recognized in the game's `ItemAddons/Sushi` folder.

## Limits

- `iconAddon_mirrorShards`, `iconAddon_jumpRope`, `iconAddon_iridescentSeal` and `iconAddon_pocketWatch` need the game's chapter folder. In a flat pack they are ambiguous.
- `K05`, `K06`, `S18` and `S19` without a character's name are ambiguous, as the game and the wikis number them the other way round.
- The game has no square Killer icons, so portraits fill both places.
- Characters and content that the catalog does not have yet, powers, status effects, event items and removed add-ons are reported and not imported.
- Packs that mix internal and display names for one entry stop the import if the pictures differ.
- WebP files are checked for their type and length but not decoded. PNG files are decoded.
- Archives have to be unpacked first. Links are not followed. A file may have 16 MB, a folder 50,000 entries.

## Record and migration

`rbd-assets.json` in the managed folder lists every file that rbd wrote, so that nothing else is ever deleted. Version 2 has `imports`, one entry per source, and for each file the import and the original file name. Version 1, of a single import from a `dbd-assets` checkout, is still read and becomes version 2 with the next import. The original names of its files are not known.

Changed since version 1: an import adds to the earlier ones instead of replacing them (`--replace` does that), and `rbd assets status --json` has `imported.imports[]` where `source`, `commit` and `importedAt` used to be directly in `imported`.
