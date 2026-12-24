# BUG-0334 (continued): what the shell loads before the first paint

Follow-up to [BUG-0334](BUG-0334-android-app-slow-everywhere.md), items 5
(the shell's JavaScript) and 6 (live connections) of its Cause section, which
that change measured and left alone. This section belongs in that file once both
are on main.

## Measured

The import graph of `app/(app)/layout.tsx`, walked the way the bundler walks it:
the server components followed down to every `"use client"` module (67 of them),
those bundled for the browser with code splitting and minified, and only what
loads without a dynamic `import()` counted. Sizes are minified, not gzipped, and
come from esbuild over the same sources, so they are comparable with each other,
not byte-for-byte with Next's own chunks (webpack tree-shakes differently).

| | Before | After |
|---|---|---|
| Eager client JavaScript of the shell | 3,430 KB | 3,101 KB |
| Kept eager by the Polar panel alone | 545 KB | 9 KB (`polar-state.tsx`) |
| Kept eager by the device key handover alone | 38 KB | 0 KB (its crypto loads after the page) |

Next's own build of this branch (`next build`, 2026-12-07): `/(app)/layout`
lists 77 JavaScript files, 4,395 KB minified, and 4,451 KB together with the root
layout. None of them carries the chat (its attachment route, TipTap and
ProseMirror are absent); the X-Wing key code is still there, in a 41 KB chunk,
through `account-watcher.tsx` -> `lib/account-switch.ts` ->
`chat-crypto/device-lock.ts`. The same build of main was not run (one local
build per change on this machine), so Next's before figure for current main is
not known; the 1,401 KB in BUG-0334 is from an older main (2026-09-25) and is
not comparable.

Largest contributors before, grouped (KB): `packages/core` 1,125, `packages/ui`
326, `libphonenumber-js` 152, `tldts` 118, `zod` 118, `next` 100,
`prosemirror-view` 96, `@tiptap/core` 83, `lucide-react` 65,
`prosemirror-model` 44. Chains: TipTap and ProseMirror came in through the Polar
panel (`polar-panel.tsx` -> `rich-text/suggestion-list.tsx` -> `@tiptap/pm`);
the post-quantum key exchange (`mlkem`, `@hpke/*`) through
`device-key-handover.tsx`; `libphonenumber-js` and `tldts` through the
`@polaris/core` barrel, which `i18n-provider.tsx` imports.

What each shell boundary alone keeps eager, before: the Polar panel 545 KB, the
device key handover 38 KB, the runtime apps registrar 26 KB, the command palette
20 KB, the app host bridge 11 KB, everything else under 3 KB each. After, the
command palette (285 KB) and the app host bridge (177 KB) are the two largest,
because the code they shared with the Polar panel is now theirs alone: the
palette's quick answer (`polar/quick-ai.tsx`) brings the AI SDK, and the app
host bridge brings `logos.tsx` -> `agents/agent-signins.ts` and the provider
catalog.

## Changed

- `components/polar/polar-state.tsx` (new): the provider, the context hooks
  (`usePolar`, `usePolarContext`, `PolarRecord`, ...), the header button and the
  side panel's frame - what the shell needs to draw Polar closed. The chat
  (`PolarChat`, the rest of `polar-panel.tsx`) is loaded with `next/dynamic` the
  first time the panel opens, with a placeholder shaped like the panel's header
  and composer inside the panel's own frame, so nothing moves when it arrives.
  Pointing at, focusing or touching the header button starts the fetch; on a
  device with a fine pointer it is also fetched once the page is idle, so Ctrl+J
  opens it as fast as before. A failed fetch is tried again on the next open.
- `polar-panel.tsx` re-exports everything that moved, so `/polar`, the embed and
  the tests are unchanged. The shell and every page that only feeds Polar
  context now import `polar-state` instead, so they no longer pull the chat into
  their own chunks either.
- `components/device-key-handover.tsx`: the key exchange client is imported when
  the first look runs, after the page, instead of with the shell. A failed load
  (offline) is retried by the next look.

## Live connections

Not changed, because they are already as few as they can be without a new
server endpoint. Every stream goes through `lib/shared-stream.ts`, which shares
one connection per path between everything in a tab and, through a Web Lock and
a BroadcastChannel, between every tab of the device: a second tab, or a second
component asking for the same stream, opens nothing
(`test/notifications/shared-stream.test.ts`, "inside one tab" and "between
tabs"). The four that remain are four different streams (`/api/access/stream`,
`/api/chat/stream`, `/api/mail/stream`, the notification stream), and a tab that
is not the holder - hidden or not - holds none. The holder keeps its connection
while hidden on purpose: it is what delivers the device's notifications and
chime. Folding the four into one would need a multiplexed endpoint on the
server, which does not exist; that is its own change.

## Verified

- `apps/web/test/build/shell-eager-imports.test.ts` (new): walks the static
  import graph from the layout and `AppChrome` and fails if `polar-panel.tsx` or
  the key exchange client is reachable from it, printing the chain. Checked to
  fail with the shell importing `polar-panel` again.
- The Polar tests (`test/polar/`), `selection-menu`, `terminal-view` and the
  device key handover tests, and the typecheck of `apps/web`.

## Not verified

Nothing was measured on a phone, and the sizes above are esbuild's over the same
sources, not Next's chunks. The command palette and the app host bridge are now
the largest pieces of the shell; splitting them means drawing the palette's
header button without the palette, and was not done here.
