---
id: BUG-0084
title: Authorizing the vault from the extension opens the desktop app and the browser's approval never completes
status: fixed-watching
area: vault / extension / open in app
location: dashboard/apps/web/src/lib/open-in-app.ts
related:
  - dashboard/apps/web/src/components/open-in-app.tsx
  - dashboard/apps/extension/src/entrypoints/background.ts
  - dashboard/apps/web/src/app/(app)/vault/authorize/page.tsx
  - BUG-0014, BUG-0060
reported: 2026-11-29
fixed: 2026-11-29
fix_commit: "fix(vault): an approval the extension opens stays in the browser"
---

## What was seen

Authorizing the vault from the browser extension opened the Polaris desktop
app, and the authorization in the browser did not go through.

## Cause (from code)

The extension opens its approval pages itself, in a tab of its own
(`openApproval` in `apps/extension/src/entrypoints/background.ts`):
`/account/extension?code=...` to connect, then `/vault/authorize?code=...` to
let it into the vault. A tab the extension creates has no referrer and loads
with a plain `navigate`, which is exactly what "Open links in the app"
(`components/open-in-app.tsx`) reads as a link followed from outside Polaris.
The pages it never hands over (`NEVER` in `lib/open-in-app.ts`) were only the
top-level sign-in paths; approvals live inside the app (`/account/...`,
`/vault/...`), so the tab sent itself to `polaris://open?...&path=/vault/authorize`.

From then on the tab treated the vault as being opened in the app: the lock
screen skips its automatic passkey prompt after a handoff (BUG-0060), so the
browser's vault stayed locked behind the approval the extension was waiting
on, and the person was moved to the app instead of the tab that needed the
yes.

Every other device-flow approval had the same hole (CLI, Stream Deck,
terminal, TV, the QR on a sign-in screen, a device joining the VPN), and so
did a connect flow started in a Polaris tab: coming back from the provider's
site (GitHub, Google...) the page has a foreign referrer and was handed over
too, because the tab was only marked once something had been handed.

## Fix

- `lib/open-in-app.ts`: the approval screens (`/account/cli`,
  `/account/extension`, `/account/scan`, `/account/streamdeck`,
  `/account/terminal`, `/account/tv`, `/vault/authorize`, `/vpn/register`)
  are never handed to an app (`staysInBrowser`), as the landing path or the
  current one. On those pages `appHandoff()` answers no without asking the
  server, so the vault's lock screen prompts as usual.
- `components/open-in-app.tsx`: every page the tab shows marks it, not only a
  handed one, so only the first Polaris page of a tab is ever handed over and
  a flow returning to a tab already in use finishes there.

## Verified

`test/mobile/open-in-app.test.ts` (each approval path, as current and as
landing path, and the neighbouring screens still handed over) and
`test/mobile/open-in-app-handoff.test.ts` (no handoff and no server request on
`/vault/authorize`, none on a tab returning from a provider). Both fail
without the fix. Not exercised in a real browser with the extension and the
desktop app installed.
