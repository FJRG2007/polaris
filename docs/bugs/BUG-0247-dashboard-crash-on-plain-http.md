# BUG-0247: The dashboard crashed on any plain-http address other than localhost

- Area: Dashboard (every app)
- Status: Fixed, watching
- Reported: 2026-11-30 (found by the Polar Code end-to-end run 46334162019: every scenario failed on `crypto.randomUUID is not a function`)

## Seen

A page opened over plain http on an address other than localhost - a LAN
install reached by `http://<ip>`, or the CI browser on the Docker bridge address
`http://172.17.0.1:3000` - showed "Application error" instead of the screen. The
browser console read `TypeError: crypto.randomUUID is not a function`.

## Cause

- `crypto.randomUUID` is a secure-context API: the browser defines it only on
  https, localhost and 127.0.0.1. On any other http origin the property is
  missing and calling it throws.
- About 75 files across the dashboard, the installed apps (Hospitality, CRM,
  Calendar, Game servers) and the Office packages (`@polaris/pptx`,
  `@polaris/genoffice-slides`) called it directly, several during render or in
  effects that run on every page, so one call was enough to take the page down.
- Three files already worked around it with their own copies of a fallback
  (`lib/offline/outbox.ts`, `lib/router/plan.ts`, and one non-UUID id), which
  nothing kept the rest of the code using.

## Changed

- `dashboard/packages/core/src/random-uuid.ts`: `randomUuid()` uses
  `crypto.randomUUID` when the page has it, and otherwise builds a version 4
  UUID from `crypto.getRandomValues` (RFC 9562, section 5.4), which every page
  and Node have. Exported from `@polaris/core` and `@polaris/core/random-uuid`.
- Every direct `crypto.randomUUID()` call in `apps/*/src` (the browser extension
  excepted: its pages are always a secure context), `packages/pptx` and
  `packages/genoffice-slides` goes through it; the outbox and router copies now
  call it too.
- Copy buttons had the same cause: `navigator.clipboard` is missing on plain
  http, so every copy failed without a word (or showed a check mark for a copy
  that never happened). `copyText()` in `dashboard/packages/ui/src/lib/clipboard.ts`
  uses the clipboard API when it is there and a hidden text area with
  `execCommand("copy")` otherwise, and returns whether it copied. The dashboard
  wraps it in `dashboard/apps/web/src/lib/context-menu/editing.ts`
  (`copyText`, plus the desktop app's clipboard; `copyTextOrSay`, which says a
  refused copy on the app shell's toasts). Every direct
  `navigator.clipboard.writeText` call goes through them, a check mark shows only
  after a real copy, and the public pages (`/p`, `/s`, `/tr`, `/oauth/enroll`)
  say a refused copy next to the button.

## Verified

- `dashboard/packages/core/test/random-uuid.test.ts`: on a stubbed insecure page
  (no `randomUUID`) the helper returns valid version 4 UUIDs and 5000 of them
  never repeat; with `randomUUID` present it is used.
- `dashboard/apps/web/test/platform/secure-context.test.ts` (guard): fails
  if any scanned source file calls `crypto.randomUUID` itself. Checked to fail
  with one converted file reverted. Its second half fails on any direct
  `navigator.clipboard.writeText` call; it found two multi-line calls the
  conversion had missed.
- Not exercised here: a browser on a real plain-http LAN address. The Polar Code
  end-to-end workflow runs its browser on 127.0.0.1, so it does not cover this.

## If it comes back

The console line names the function. Search the guard's scan roots for the new
call site; a secure-context-only API other than `randomUUID` (for example
`crypto.subtle` or `navigator.clipboard`) needs its own fallback or a guarded
call.
