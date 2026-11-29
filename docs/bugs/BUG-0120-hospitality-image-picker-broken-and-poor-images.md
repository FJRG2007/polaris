# BUG-0120: The hospitality image picker shows images that do not load, and the rest are poor

- Area: Hospitality, Drive (shared file picker)
- Status: Fixed, watching
- Reported: 2026-11-29 (owner)

## Seen

"Choose image" on a product offered images that never loaded, and the ones
that did were poor matches for bar products. Choosing a web image mostly
ended in "could not fetch".

## Cause

The picker's "Search the web" tab already fetched everything through the
guarded server-side fetch, so this was not hotlinking or the page's content
policy. Measured from Node against the live hosts on 2026-11-29:

- **Thumbnails:** Openverse's thumbnail endpoint answers `Accept: image/*` with
  406 (17-20 of every 20 results per query: "beer" 20/20, "caña cerveza" 17/20,
  "patatas bravas" 13/20). `fetchImage` sent exactly that accept, so most of the
  grid was blank squares. `image/*,*/*;q=0.8` gets 20/20.
- **Chosen image:** `live.staticflickr.com`, where most Openverse results live,
  answers the crawler-named agent `Mozilla/5.0 (compatible; PolarisBot/1.0; ...)`
  with 403 (19-20 of 20 per query); any agent without "bot" gets 200.
- The full image also had the page fetch's 5 s for the whole download.
- The grid had no `onError`, so a failed thumbnail stayed a broken tile.
- Quality: there was no product library at all, only open-web results, and
  Openverse ranks loosely for Spanish dish names.

## Changed

- `apps/web/src/lib/safe-fetch.ts`: image fetches accept `image/*,*/*;q=0.8`
  (`IMAGE_ACCEPT`) and name themselves `Polaris/1.0 (+image fetch)`; page fetches
  keep the crawler name. `fetchImage` takes a timeout; web image thumbnails get
  12 s, full images 30 s (`lib/web-images/search.ts`). Link previews
  (`lib/chat/link-preview.ts`) and vault icons (`lib/vault/icons.ts`) use the
  same accept.
- Hospitality "Choose image" opens one dialog
  (`apps/hospitality/src/screens/image-library-dialog.tsx`): search box first,
  28 bundled photos of typical Spanish bar products filtered locally,
  accent-insensitive in both languages (`model/image-library.ts`), web results
  through the dashboard's image proxy, then upload or take a photo. A tile whose
  image fails is dropped from the results. The product card and the field
  preview hide a failed image too.
- The photos ship in the app's bundle (`apps/hospitality/assets/library`,
  `polaris.assets.library`), served by Polaris at
  `/api/app-bundles/hospitality/current/assets/library/`, so they work offline on
  a LAN install. 512 px WebP, under 60 KB each, from Wikimedia Commons; author,
  licence and source per image in `manifest.json`.
- Whatever is chosen is stored through the app's own image route; nothing
  remote is kept on the product.
- Tests: `test/web-images/web-image-search.test.ts` (406 / 403 hosts),
  `test/hospitality/model/image-library.test.ts` (files, size, licences,
  names), `test/hospitality/screens/picture-field.test.tsx` (local filter, no
  broken tiles, proxy addresses, store on choose, retry).
