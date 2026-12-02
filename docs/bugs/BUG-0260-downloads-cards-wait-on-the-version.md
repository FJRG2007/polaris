# BUG-0260: Download cards were a skeleton until GitHub answered

- Area: Account; Downloads
- Status: Fixed
- Reported: 2026-12-02 (owner)

## Seen

On Account > Downloads, the "Polaris for phones" card drew a skeleton where
its Android row should be ("APK file, Version 0.1.19. The app offers each new
version itself. Download"), and the owner's verdict was that it made no sense:
the only thing that has to load is the version, which could come from the last
one seen and be updated when known; the button could be disabled meanwhile;
and the Android row itself should simply be there. The desktop, terminal and
extension cards, the TV card's install dialog and the Stream Deck files did
the same.

## Cause

`DesktopFiles`, `TerminalFiles`, `ExtensionFiles` and `AndroidFiles`
(`dashboard/apps/web/src/components/app-download.tsx`), and the page's
`StreamDeckRelease` / `CompanionRelease`, were async server components that
awaited the GitHub release lookup (and, for Android, Google Play and F-Droid)
and were rendered behind `<Suspense fallback={<FilesSkeleton />}>`. The
fallback replaced everything those components drew - the platform rows, their
labels and descriptions, the buttons - not only the values that depend on the
lookup. The server-side lookups already served their held answer at once
(the stale-while-revalidate cache in `app-releases.ts`), but with nothing held (first visit after a
restart, a slow GitHub) the whole card body waited.

## Changed

- `dashboard/packages/ui/src/downloads/account/live-answer.ts` (new):
  `useLiveAnswer(key, promise, options)` draws the last answer this browser
  kept in `localStorage` (shape-checked, `https:` links only) as soon as it
  mounts, then the fresh one when the promise settles, keeping the same object
  when nothing changed. A "could not reach GitHub" answer is not kept and does
  not replace a held release.
- `dashboard/packages/ui/src/downloads/account/app-download-offers.tsx`: every
  list takes `pending`. While pending the rows, labels and notes are drawn, the
  version is the held one or a version-width skeleton, and every button is
  drawn disabled with `aria-busy` and "Checking the latest version" (visible
  as a title, read by screen readers). When GitHub could not be asked, the rows
  stay and each button links to the release page. New client wrappers
  `LiveFiles` (desktop, terminal, extension) and `LiveAndroidFiles` (APK
  release and store listings, each kept separately).
- `dashboard/packages/ui/src/downloads/account/deck-card.tsx`: `DeckFile` takes
  `pending` / `unreachable`; `LiveDeckFile` for the Stream Deck plugin and the
  Companion module.
- `dashboard/apps/web/src/components/app-download.tsx`: the components return
  the live lists synchronously with the lookups unawaited; the unused async
  `DesktopDownload` / `ExtensionDownload` are gone.
- `dashboard/apps/web/src/app/(app)/account/downloads/page.tsx`: no Suspense
  boundaries and no files skeleton left.
- `dashboard/apps/web/src/app/(app)/account/downloads/tv-offer.tsx`: whether a
  TV release exists is kept the same way.
- `messages/*/components.json`: `downloads.checking` (en-US, es-ES).

## Verified

- `dashboard/apps/web/test/account/downloads-instant.test.tsx`: the server
  cache test still passes (one refresh per upstream for a hundred viewers, held
  answer served at once); with every upstream hanging the Android and desktop
  cards render their rows, descriptions and disabled buttons; a held version
  shows before the network answers; the button is disabled while loading and
  becomes the fresh link (and the fresh answer is kept); an unreachable GitHub
  keeps the rows with release-page links; a held release survives an
  unreachable lookup; a malformed held answer is ignored; the Stream Deck file
  goes from disabled to its link.
- `downloads-page.test.ts` asserts the page has no Suspense or skeleton left.
- Web typecheck clean. Not exercised in a browser against a live deployment.

## If it happens again

Note whether the card body or only the version is missing, whether this browser
had visited Downloads before (`polaris.downloads.*` keys in local storage), and
whether GitHub answered (the release-page link shows when it did not).
