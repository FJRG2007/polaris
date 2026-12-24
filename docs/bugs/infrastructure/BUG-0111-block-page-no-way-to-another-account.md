# BUG-0111: An app's block page offers no way to another account on the same browser

- Area: Deploy (login-protected apps), accounts
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

A deployed app behind a login rule answered "Blocked - Sorry, you have been
blocked - Your account does not have access to this service", with a reference
and the address. The browser held several Polaris accounts and the active one
was not among those the app admits. The page offered nothing but "contact the
site owner": reaching the app with one of the other accounts meant opening the
dashboard, switching there, and finding the app's address again.

## Cause

The page is rendered by `/edge/authorize` (`apps/web/src/app/edge/authorize/route.ts`)
for a signed-in account the app's rule or private address does not admit, and
by the edge guard for a token whose account the rule no longer admits. Neither
linked the browser's other accounts, although Polaris already keeps several per
browser (`deviceAccountsPlugin`, the Switch accounts dialog).

## Changed

- `wafBlockPage` takes a `switchAccount` link and draws it as the main action,
  with one more sentence of advice, only for the account causes
  (`wafBlockOffersSwitch`: `account_not_admitted`, `account_refused`). Address
  bans, rate limits and firewall rules never show it. It is a plain link: the
  page loads and runs nothing more, and an admitted visitor's answer is
  unchanged.
- New page `/oauth/switch?redirect=<app address>` on the dashboard's own host.
  The address is checked as `/edge/authorize` checks it (absolute http(s), a
  host this instance routes: `lib/edge-switch.ts`), so it cannot be an open
  redirect. It lists the browser's other accounts (name, email, session id; no
  token) and "Add another account". Choosing one runs the existing
  `switchAccountAction` (rate limited, audited as
  `account.session.switched-to`) and goes back through `/edge/authorize`, where
  the rule is decided again for the new account. With only one account the page
  goes straight to `/oauth/login?add=1`, which returns to the same hop. An
  account refused too gets the same page again, with the same button.
- The edge guard's own refusal of a signed-in account now names the account
  cause and links the same page on its Polaris (not while that Polaris is
  down). Session cookies never reach the app's host; only the token minted for
  the chosen account does.

## Not verified

The real round trip across the dashboard's host and an app's host was not run
in a browser here. It is covered by the page and route tests
(`test/auth/edge-switch-account.test.tsx`, `test/deploy/private-authorize.test.ts`),
the block page tests in `packages/core` and the guard's tests. The guard part
reaches an installed deployment only with a new guard image.

## If it happens again

Collect the reference on the block page, the app's address, and how many
accounts the browser holds (avatar menu, Switch accounts).
