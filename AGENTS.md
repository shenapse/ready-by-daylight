# RBD product decisions

Killer and Survivor builds are independent. Tournament rules rarely constrain a specific pairing of the two loadouts. A Survivor build can name the opposing Killer to select the applicable rules without including that Killer's loadout.

Build Crafter intentionally removed full-match sheet creation. Keep `full_squad` compatibility for existing data. Its presence in shared types, validators and import paths does not imply a supported creation or publishing mode. Do not reintroduce full-match sheets or publish, split or combine them in Build Gallery.

See [Build Watch and Gallery](docs/build-watch.md) for publication and validation boundaries.
