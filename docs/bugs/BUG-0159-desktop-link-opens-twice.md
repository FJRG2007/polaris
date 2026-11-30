# BUG-0159: Polaris Desktop opened one link in two browser tabs

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: a link opened from Polaris Desktop opened two tabs)

## Seen

Opening one link from Polaris Desktop left two browser tabs for it.

## Cause

Every link that leaves the app ends in `openExternal`
(`clients/desktop/src/main/open-external.ts`), and nothing there stopped the
same address from being handed out twice. One click can reach it by more
than one path, each of which opens its own tab:

- the preload's click hold (`preload/outside-links.ts`, IPC `openOutside`)
  and the window-open handler, for a page whose click handler calls
  `window.open` on an anchor it does not cancel;
- `will-navigate` and `will-redirect` for the same navigation;
- a `polaris://` link for a server this app does not keep, which goes to the
  browser: delivered once in the start's arguments and again through
  `second-instance`, or through both `open-url` and the arguments on macOS.
  `DeepLinks` opened every arrival.

Which of these the reported click took is not proven: `links.log` records
each hand-over by scheme and host, and the reported link is not identified in
it. A second candidate is also in that log: the direct start of Brave exiting
with code 1, after which Explorer is asked (BUG-0020). If that messenger did
deliver the link before it exited, Explorer opens a second tab. Chromium has
no code 1 for a delivered link (BUG-0020), and BUG-0164 found why the
messenger fails there (every Polaris process runs inside a job, and a
messenger started from it does not reach the running copy), so that fallback
is kept.

The desktop app has no tabs of its own: a link to the Polaris in use already
opens in the main window, and focuses it, instead of a new one
(`showPolaris`).

## Fix

- `openExternal` hands out an address once: the same address again within
  `REPEAT_MS` (2 s) is the same click and opens nothing more, and the skip is
  written to `links.log`. Clicking the link again later opens it again.
- `DeepLinks` opens a link once: the same link again within
  `DEEP_LINK_REPEAT_MS` (2 s) of the one opened is not opened again, cold
  start and running app alike.

Tests: `test/main/open-external.test.ts` ("one tab per click"),
`test/main/deep-links.test.ts` (cold start then `second-instance`,
`second-instance` and `open-url`, a later click and a different link), and a
new case in the Electron links harness (`test/electron/links/main.ts`).
