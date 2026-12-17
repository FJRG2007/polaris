# BUG-0206: App parts fail to load on phones until the page is reloaded

- Area: App bundles (every installed app: Hospitality, Places, Game servers, Translate...)
- Status: Fixed
- Reported: 2026-12-01 (owner, iOS Safari; the Android app worse)

## Seen

On an iPhone, "Part of this page did not load. Reload the page to try again."
almost every time an app's screen opened, and pages felt very slow. A reload
made the message go away. The Android app was worse.

## Causes

1. **One dropped request killed the part for the life of the page** (main cause).
   An app part is a native `import()` of the app's browser module, and one part
   pulls in many files at once (Hospitality's till: the entry plus 73 chunks,
   531 KB). A browser keeps a failed module fetch in the page's module map, so
   importing the same address again fails without asking the network. The loader
   had no retry, and a retry of the same address could not have worked.
   Evidence, headless Playwright with the real Hospitality bundle served locally
   and one chunk request aborted once:
   - WebKit (iPhone 13 profile): the first import fails ("Importing a module
     script failed."), the second import of the same address fails too and sends
     **0 requests**; the same file under a fresh path loads.
   - Chromium (Pixel 7 profile): first and second import both fail ("Failed to
     fetch dynamically imported module"); a fresh path loads.
   The server side was ruled out for the window the edge log kept (2026-12-01
   01:23-13:31 UTC): all 1026 `/api/app-bundles/*` requests answered 200 (p50
   108 ms, max 620 ms). The failures happen between the phone and the server - a
   link that drops a request in a burst, a phone switching networks or putting
   the app in the background mid-load - which is also why a reload cured it.
2. **The runtime chunk had no retry either.** `import("./runtime")` is a Next
   chunk; a failed load showed the same message.
3. **Syntax older iPhones cannot parse** (secondary; does not explain "a reload
   fixes it"). App bundles were compiled for `es2022` while Next compiles the
   dashboard for Safari 12. The built bundles held a regular expression with
   lookbehind (Hospitality) and a class static block (Translate's PDF reader),
   both Safari 16.4+: on iOS 15.x-16.3 those modules never parse.
4. A page left open across two app updates names a build the server deleted, so
   its part answered 404 until a reload.

Ruled out: content type (`text/javascript; charset=utf-8`, `nosniff`), caching
(digest in the path, `immutable`), CORS (`*`), CSP and the middleware (it skips
`/api/`), the service worker (it never intercepts `/api/app-bundles`), the edge
guard (a `.js` path is a static asset there; the retry path passes the injection
rules). The Android app is a plain system WebView (minSdk 26, `androidx.webkit`
1.18) that intercepts no requests: it imports modules as Chrome does and has the
same failure mode.

## Changed

- `dashboard/apps/web/src/components/app-bundles/part-retry.ts` (new): a failed
  load is retried 3 times with backoff (0.5 s, 1.5 s, 4 s) when the network
  caused it, never for a module that does not parse or run; each retry imports
  an address the page never used (`<version>~r<n>` in the path, so the module's
  relative chunks are new addresses too); a part that still failed tries again
  by itself on `online` and when the page becomes visible; the final failure is
  logged in the console and the server log (`/api/client-error`, boundary
  `part`) with the address, the error and what the server answers for it.
- `runtime.ts`: `loadAppModule` uses it; a 404 asks the server to draw the page
  again once (`router.refresh()`), which hands the part the current build.
- `mount.tsx`: a "Try again" button that reloads only that part; the runtime
  chunk is loaded through the same retry.
- `app/api/app-bundles/[app]/[version]/[...file]/route.ts`: accepts the retry
  mark and serves the same file with the same headers.
- `packages/app-host/bundler/build.mjs`: explicit `BROWSER_TARGET` (Next's list,
  with Safari 14.1 / iOS 14.5, the lowest esbuild can lower destructuring to).
  Bundles grow 0.5-3.6 %.
- `lib/client-error.ts`: `part` boundary. i18n `appBundles.partFailed` (no
  longer tells the reader to reload) and `appBundles.partRetry`, en-US and es-ES.
- `scripts/readme-media/bundle.mjs`: the runtime stub follows the new importer.

## Verified

- Vitest: `test/app-bundles/part-retry.test.ts`, `load-app-module.test.ts`,
  `bundle-files-module-script.test.ts`, `browser-target.test.ts`,
  `bundle-files-cross-origin.test.ts`, `test/lib/client-error.test.ts`.
- Headless Playwright (WebKit iPhone 13, Chromium Pixel 7), the real Hospitality
  till bundle and the new loader: one chunk dropped - loads on retry 1; first two
  attempts offline - loads on retry 2; always offline - fails after 3 retries.
- Places, Hospitality, Translate and CRM rebuilt with the new target: no static
  blocks, lookbehind literals or `??=` left.

Not verified: a real iPhone or Android phone, an iPhone on iOS 15-16.3, the
running dashboard, and `bundles.test.ts` locally (CI runs it).

## If it returns

The server log line `polaris: page error (part) on <path>`: it names the bundle
address, the error and the server's answer (`404 ...`, `200 text/javascript`,
or `no answer`). Plus the device, its OS version, and app or browser.
