# Marketplace media

What each Marketplace app shows on its card and its page, and where it comes
from.

## How media is wired

- Captures are the README's scenes (`dashboard/scripts/readme-media/scenes`),
  saved in `docs/assets/media` as
  `<scene>-<dark|light>-<en|es>-<desktop|mobile>.webp` (all eight per scene).
- A scene names the app it belongs to with `app`: the switcher id of an app
  every Polaris comes with (`mail`, `chat`, `apps`), or the catalog id of a
  Marketplace app (`crm`, `dns-blocker`).
- After every capture, `capture.mjs` copies the eight files of each scene that
  names an app to `dashboard/apps/web/public/marketplace/` (the dashboard
  cannot read `docs/`) and rewrites
  `dashboard/apps/web/src/lib/apps/app-screenshots.generated.json`, the index of
  which scenes each app shows, in scene-list order. The first is the card
  preview; all of them are the page's gallery. `capture.mjs --marketplace` does
  only the copy and the index, from the pictures already taken.
- The README media workflow (`.github/workflows/readme-media.yml`) runs every
  week, whenever a scene changes on main, and by hand, and opens a pull request
  with the new pictures, copies and index.
- An app with no capture shows a placeholder drawn from its icon, name and
  summary on its own color. It is never a mocked-up screen, and an app without
  a capture is never in the Featured row. A capture whose file fails to load
  is dropped from the gallery, and the placeholder takes its place when none
  is left.

To add captures for an app: write a scene for its screen with `app` set to its
id, add it to `SCENES`, and run the workflow.

## Checks

- `dashboard/scripts/test/readme-media.test.mjs` fails if the index does not
  match the scenes, or a copy is missing or differs from its original.
- `dashboard/apps/web/test/apps/app-screenshots.test.ts` fails if a page asks
  for a file `public/marketplace` does not ship, or if an app Polaris makes has
  no capture scene and is not on its `NOT_CAPTURED_YET` list.

## Apps still needing captures

The `NOT_CAPTURED_YET` list in `app-screenshots.test.ts` is the current set:
Analytics, Telemetry, VPN, the Minecraft and ARK managers, Arcade, Finance,
Hospitality, Remote desktops and Translate. Each needs a scene with sample data;
OpenClaw and Hermes are coming soon and have nothing to capture yet.
