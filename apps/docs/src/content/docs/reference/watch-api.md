---
title: Build Watch API and Webhooks
description: Sync external builds by ID, interpret responses, verify HTTPS notifications or check builds in your own pipeline.
---

Use the Sync API when RBD should store and recheck your builds. If the builds stay on your server, a [Build Watch](/guides/build-watch/) list with no builds can send a webhook on each ruleset update so your pipeline can run `rbd check-builds`.

## Access and endpoints

Use the endpoint shown under **Sync API** in the watchlist. Send `Authorization: Bearer <token>` and use `Content-Type: application/json` for PUT. Each token belongs to one list, appears once and lasts up to 90 days. It stops working if its creator loses management access.

| Method and path | Access | Result |
| --- | --- | --- |
| `GET /api/watch/v1/lists/{id}` | `read` or `sync` | `watchlist`, `target` and all `builds` |
| `PUT /api/watch/v1/lists/{id}/builds` | `sync` | List data plus `ok` and `changes` |
| `PUT /api/watch/v1/lists/{id}/builds/{externalId}` | `sync` | One `build` and `changes.gallery`, HTTP 201 on creation or 200 on update |
| `DELETE /api/watch/v1/lists/{id}/builds/{externalId}` | `sync` | `ok` and the number of `endedSheets` |

A 401 means the token is missing, invalid, expired or revoked, or its creator lost management access. For a 403, check the list ID, token scope and whether the creator’s account is suspended or no longer eligible.

## Bulk synchronization

:::caution[Omitting mode selects replace]
`replace` deletes synchronized builds whose IDs are absent from the request. An empty array deletes all synchronized builds. Their [gallery sheets](/guides/build-gallery/) disappear immediately. Builds without an external ID are unaffected. Use `upsert` for partial updates.
:::

Example body for a bulk PUT that updates one build and keeps the others:

```json
{
  "mode": "upsert",
  "builds": [
    {
      "externalId": "runner-1",
      "title": "Runner",
      "build": {
        "mode": "solo_survivor",
        "survivor": {
          "perks": ["lithe", null, null, null],
          "addons": [null, null]
        }
      }
    }
  ]
}
```

- Use a stable, unique `externalId` of 1–128 printable characters without surrounding whitespace. For a single PUT, send the object inside the array with the ID in the path instead of the body.
- `title` (0–120 characters) and `build` are required. Send an empty string for a build without a title, not `null`. Answers and webhooks then have an empty `title` as well. Omitting `externalUrl` (HTTPS) or `note` retains the stored value. Send `null` to clear it.
- `solo_survivor` encodes the [one-player check](/concepts/build-validation/) used by the Crafter. A `survivor_squad` with one entry in `survivors` must meet all team requirements alone.

A successful request can store an invalid build. Inspect each build’s `status` and `violations`. The bulk response counts `created`, `updated`, `unchanged`, `deleted` and `endedSheets` under `changes`. Correct synced builds at the source and send them again.

### Publishing in the gallery

If a manager turned on [auto-publish](/guides/build-gallery/#auto-publish), a PUT also publishes the builds it creates and its changes to builds that are already published. Send `"publish": false` next to `mode` and `builds`, or in the body of a single PUT, to save without publishing. Without auto-publish the field has no effect. Builds that the request does not change are never published.

`changes.gallery` says what happened:

| Field | Meaning |
| --- | --- |
| `added` | New builds that were published |
| `updated` | Published builds whose visible content changed |
| `skipped` | New builds, and changes to published builds, that were saved without being published |
| `reason` | Only with `skipped`: `off`, `opted_out`, or why auto-publish is paused: `withdrawn`, `hidden`, `target_unavailable`, `representative` or `enabler_lost` |

Being skipped is no error, and the builds are stored either way.

## Generic HTTPS webhooks

Verify `X-RBD-Signature-256` before processing the event. With the webhook signing secret, compute HMAC-SHA256 over the exact bytes of `X-RBD-Timestamp`, a period and the raw request body, in that order. Compare `sha256=<hex digest>` using a constant-time comparison. Parsing and reserializing JSON can change the bytes. The timestamp header uses Unix seconds, while `createdAt` uses milliseconds.

`X-RBD-Event` and `X-RBD-Delivery` match `event` and `deliveryId`. The body also includes `watchlist`, `target`, `totals`, `regressions` and `resolved`.

| Event | What to inspect |
| --- | --- |
| `build_regression`, `build_resolved`, `ruleset_updated` | Check both the draft arrays and optional `gallery.regressions` and `gallery.resolved`. A published copy alone can fail. Each item includes at most 20 violations. |
| `gallery_sheets_removed` | `removedSheets` identifies withdrawn sheets by source build ID and published title. There is no validation result for a removed sheet. |
| `test` | Delivery test. No ruleset update is implied. |

Team fix notifications go to Discord only. Failed deliveries are not retried. After five consecutive failures the webhook pauses. Use GET to reconcile current state after an outage.

## Checking builds locally

To get the `rbd` command, see [Installing the CLI](/guides/workflows/#installing-the-cli).

```sh
rbd check-builds ./builds --ruleset league/main --format json
rbd check-builds ./sheets --from-sheet
```

Replace `league/main` with the organization and ruleset slugs. Use `--version <tag>` with `--ruleset` to pin a release. For PNGs, `--from-sheet` checks the **latest** rules referenced by each sheet, even if the Crafter would open a recorded older release. Exit codes are 0 for success, 1 for violations (unless `--no-fail-on-invalid` is set) and 2 for usage, input or fetch errors.

The JSON report names what judged the builds in `environment`: the `version` and `commit` of `rbd`, the newest catalog it knows and the ruleset format it reads. Each build's `ruleset` has the version of the rules and the catalog they are locked to. The same check can be repeated later with `npx @ready-by-daylight/cli@<version>` and a pinned `--version <tag>`. `GET /api/version` returns the same fields for the website, which may be on another version.
