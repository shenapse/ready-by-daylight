# @ready-by-daylight/cli

## 0.2.0

npm: `@ready-by-daylight/cli@0.2.0`

### Minor Changes

- abb753a: The project page shows what is live at its top, with the links to give to players, also to invited editors. Publishing ends with the same links, and no longer claims to have copied one when the browser refused. "Preview" now always means unpublished content as players would see it: the buttons are "Edit rules" (or "View rules") and "Player preview", and the editor has a switch between the two views. The pre-release preview link moved to the Publish tab.
- 0789c7d: Required equipment stands out by color, from what everyone needs, over what a number of Survivors need, to a choice of several. The balancing rules and the picker of the Build Crafter list it first in that order, and hold the candidates of one choice together in a frame. On a computer, the picker also shows its keyboard shortcuts, beside the window or in the room that the results of a search leave, and ⌘⌫ empties a slot on a Mac.
- d0a65fe: The Review Studio of `rbd serve` has the review tools of the Web Editor: the player preview, the overview, the search for a perk or item, the comparison of killers and groups, the build check, and the effect of changes on each matchup. They follow the files in the folder as you save them. While the files have errors, the Studio shows the last valid version and says so. Findings lead to the line in the file.

### Patch Changes

- eeb7c38: Banned rarities and combination bans that repeat a broader file, such as a group that bans what the General rules ban already, are now reported like repeated single bans. The page of a group lists the findings about its rules.

## 0.1.0

npm: `@ready-by-daylight/cli@0.1.0`

The first version on npm. See the [changelog of the whole project](../../CHANGELOG.md).
