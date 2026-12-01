# BUG-0203: Hospitality's pages were slow to open, with an empty work area until the screen arrived

- Area: Hospitality; app bundles
- Status: Fixed
- Reported: 2026-12-01 (owner)

## Seen

Opening any Hospitality screen (Service, Kitchen, Menu, Register...) took a
noticeable while. The generic heading-and-rows sketch showed first, then the
page's title row over an empty box, and only after that the screen with its own
sketch or its data. The rule the owner restated: the page renders at once with
skeletons and fetches its data afterwards, never waiting for the data before
sending the HTML.

## Cause

The server was not waiting on screen data: the page awaits only the session,
the route and the words, and every screen reads its data in the browser with a
cached copy shown meanwhile (`readCache` in `screens/i18n.ts`). What made the
page slow is how a screen's code reaches the browser, ranked by impact:

1. **A ten-level import waterfall after hydration.** A Hospitality screen is a
   browser module of the app's bundle, not a chunk Next compiled. Nothing named
   it in the HTML: `AppBundleMount`
   (`apps/web/src/components/app-bundles/mount.tsx:38`) imports it in an effect,
   after hydration, through `loadAppModule`
   (`components/app-bundles/runtime.ts:195`, `import(src)`). The bundler splits
   the client into shared chunks (`packages/app-host/bundler/build.mjs`,
   `splitting: true`), so the browser finds a screen's files one import level at
   a time. Measured on a build of the bundle: the service screen is 91 files /
   652 KiB, ten levels deep; Register 74 files / 518 KiB, nine deep; Menu 56 files
   / 440 KiB, eight deep. On a cold cache (first visit, and every update, since
   the files are addressed by the bundle's digest) that is ten sequential round
   trips before the screen's first request for data can even leave.
2. **Nothing drawn while that happened.** `AppBundleMount` returns `null` until
   the module is there (`mount.tsx:65`), and the page put nothing else in the
   work area, so the frame's title row sat over an empty box. The screens' own
   skeletons only appear once their code runs.
3. **The wrong loading sketch.** `/hospitality` had no `loading.tsx` of its own;
   the shared one (`app/(app)/loading.tsx`) has no recording for it and drew the
   generic padded heading-and-rows sketch, which then jumped to the full-bleed
   frame.
4. **Two permission checks in a row.** The page awaited
   `requirePermission("hospitality.use")` and only then
   `sessionCan(user, "hospitality.manage")`
   (`routes/hospitality/[[...path]]/page.tsx:39` and `:46`): each is an
   administrator lookup plus the user's statements, one after the other.

## Changed

- `packages/app-host/bundler/build.mjs`: each browser module in the manifest
  lists `imports`, every chunk it imports statically at any depth (from
  esbuild's metafile; dynamic `import()` stays lazy). Additive: a bundle without
  the field still loads.
- `apps/web/src/lib/app-bundles/loader.ts`: the server reference that draws an
  app's client component calls React's `preloadModule` for the module and every
  chunk it lists, so the page carries `<link rel="modulepreload">` for all of
  them and the browser fetches the whole screen at once while the HTML is still
  arriving (and, on a client-side navigation, as the answer arrives). The hint
  is the rendering layer's own (`serve-page.tsx` provides it next to the mount).
  This applies to every installed app's pages, Hospitality's linked devices
  included.
- `apps/hospitality/src/screens/screen-skeleton.tsx` + the page: the server
  draws a sketch shaped like each screen's own loading state after the screen in
  the work area. It is shown only while it is the area's only child
  (`hidden only:block`), so the screen's first element - its cached copy, its
  skeleton or an error - replaces it with no script.
- `apps/web/src/app/(app)/hospitality/loading.tsx`: while the page is drawn,
  the Hospitality frame (full bleed, title row, cards) instead of the generic
  sketch.
- The page runs the `use` and `manage` checks at once. The `use` check still
  decides first: a reader without it is sent away and nothing is drawn; a waiter
  still gets a 404 on a manager's screen.

## Verified

- `test/hospitality/screens/instant-shell.test.tsx`: every one of the fifteen
  routes draws the frame with the sketch as the work area's last child, hidden
  unless alone; the page imports no data module and has one `await`, on the
  session checks, the route and the words together; the manager check starts
  before the `use` check answers; a waiter still gets a 404; the loading state
  is the Hospitality frame. With the fix reverted, 17 of its 19 tests fail.
- `test/hospitality/lib/bundle-preload.test.ts`: builds the real Hospitality
  bundle and checks every module's `imports` against the chunks its built file
  actually imports, followed to any depth; the server reference hints the module
  and all its chunks, and a bundle without `imports` hints the module alone.
- `test/hospitality/screens/sidebar-sections.test.tsx` and
  `touch-targets.test.ts` still pass.

## Not verified

- A browser loading a page from a running dashboard: Docker is not available on
  the development machine and no production build was run here, so the
  `modulepreload` links in the delivered HTML, and the timing gained, are not
  observed - only that the server asks React for them.
- Still in every screen's graph: both language catalogs (about 160 KiB minified
  of the shared chunk), since `useHospitalityT` builds its translator
  synchronously from both. They download once per update and are then cached
  for good; loading only the reader's language would mean an asynchronous
  translator for every screen, which was left for its own change.
- The browser cache of screen data stays in `sessionStorage` and is not keyed
  by venue, as before: a new tab starts with skeletons, and switching venues can
  show the previous venue's copy until the refetch lands.

## If it comes back

Open the page with the network panel: the screen's files should all start
together near the top, from `modulepreload` links in the head. If they start
one after another after the page is up, check that the bundle's
`manifest.json` lists `imports` for the module and that `serve-page.tsx` still
provides `polaris:preload`.
