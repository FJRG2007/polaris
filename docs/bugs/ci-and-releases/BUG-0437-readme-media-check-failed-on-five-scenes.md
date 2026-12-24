# BUG-0437: The README media check failed on five scenes, so no picture was refreshed

- **Area:** CI, README media
- **Status:** Fixed, watching
- **Reported:** 2026-12-21, found while watching main's scheduled "README media" run
- **Where:** dashboard/scripts/readme-media/scenes/settings.tsx, dashboard/scripts/readme-media/scenes/drive.tsx, dashboard/scripts/readme-media/scenes/polar.tsx, dashboard/scripts/readme-media/scenes/router.tsx, dashboard/scripts/readme-media/fixtures/settings.ts

## What happened

The "README media" workflow failed its "Check every scene draws" step on every
scheduled run since mid-December (last green: 2026-12-11). The step renders each
scene in every theme, language and size and fails on any throw or on a request the
scene did not answer. Because the check runs before any picture is replaced, the
README pictures stopped refreshing.

40 captures failed, 8 per scene, in five scenes:

| Scene | Symptom |
| ----- | ------- |
| `settings-users` | `Cannot read properties of undefined (reading 'live')` |
| `account-security` | `Cannot read properties of undefined (reading 'recommendations')` |
| `drive` | `not answered: POST /api/drive/e2ee` |
| `polar` | `not answered: GET /api/polar/permissions` |
| `router` | `not answered: action readSitesAction` (the read threw on the missing answer) |

## Why

Not one regression: five screens each gained an input after their scene was
written, and the scenes still drew the old shape. The People page took `counts`
and `inviteCounts` (the invites table), the security page took `advanced`
(recommendations and Polar lockdown), Drive reads its encryption state, Polar's
composer reads the permission mode, and the router reads its sites. The real
screens always receive these from the server, so nothing in the product was
broken.

## Fix

Each scene now provides what its screen reads: the directory counts and invite
counts (counted from the same fixture accounts), an empty `advanced`, Drive
encryption served off, the permission mode, and one home site. No product code
changed.

Verified: CI of this change (README media run on the branch). Not run locally,
the capture needs a browser.

## If it comes back

The log of the failed step names the scene and the request or property. A
screen that gained a prop or a fetch needs the same addition in its scene.
