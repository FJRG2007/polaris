# BUG-0391: Polar asks again and again for what was already approved

- Area: Polar
- Status: Fixed, watching
- Reported: 2026-12-14 (owner)
- Where: `dashboard/apps/web/src/lib/polar/permission-gate.ts`, `dashboard/apps/web/src/lib/polar/permission-mode.ts`,
  `dashboard/apps/web/src/app/api/polar/chat/route.ts`, `dashboard/apps/web/src/components/polar/elements/confirmation.tsx`,
  `dashboard/apps/extension/src/lib/polar-browser.ts`

## Seen

- About twenty approval cards a minute, so Polar could not work on its own.
- The same "Interrupt, stop or archive a child session?" card, with the same
  input, came back three times in one answer. Each time it read "Approved".
- Every "Reading <site>?" card had only "Run it" and "Not now". Only the
  browser card offered "Always for <site>".
- After approving a site, Polar asked again for the same site and tool soon after.
- A large Polaris desktop window with three buttons ("Let Polar use <site>?")
  opened after the chat had already asked.

## Cause

- An approved call that failed was shown only as "Approved", because the card
  never showed the call's result. The model then called it again with the same
  input, and each call is a new approval. In the reported case the session tool
  had no parent session to act on from a chat, so it failed every time.
- `read_page` asked for every address the model wrote. It ignored earlier
  approvals of the same site and stored nothing, and its card had no "Always".
- The browser's "Always" lived only in the extension. The chat read it from the
  extension's last report, held in memory for 45 seconds, so a quiet or
  reconnected extension meant asking again.
- The extension asked again in its own window for every new site, even after
  the chat's card. In Polaris desktop that window opens at full size.

## Changed

- Permission modes (Ask / Auto / Bypass) in the composer, switched with
  Shift+Tab. Auto is the default for every account, existing ones included.
  The cap is a single deployment-wide setting (`maxPermissionMode` in Polar's
  policy), held on the server; an administrator lowers it from "Most Polar may
  do without asking" in Admin > Apps > Polar > Settings, and nobody can pick a
  mode above it.
- Always-allowed kinds of step, and trusted or blocked sites with `*.` for
  subdomains, stored per person on the server. A block wins over a trust.
- Page reads and browser calls ask in numbered options: once, always for the
  site, always for the site and its subdomains, or no. Keys 1-4 answer. The site
  stored is read on the server from the call itself.
- An approved change that ran is neither asked about nor run again with the same
  input in the same turn; the model gets the earlier answer back. A card whose
  call failed says so.
- Several page reads waiting at once get one card.
- The extension takes Polar's answer for a site. It still judges every click,
  type, key or pick on the real element, and asks in its own window only before
  sending, buying, deleting or touching a password or card.

## Verified

Unit tests for the modes, wildcards and deny-wins, the re-ask regressions
(same site later in the conversation, a stored rule, an identical approved
change), the server refusing a mode above the cap, and the extension taking
Polar's answer. Not exercised against a running deployment.

## If it happens again

The tool name and input of the repeated card, the permission mode shown in the
composer, and the rules listed under Polar settings > Permissions and connectors.
