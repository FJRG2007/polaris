# BUG-0242: The extension saved a cut-short password with no username, then offered to save it again

- Area: Browser extension, Vault
- Status: Fixed (the reporting site itself not exercised - see Not verified)
- Reported: 2026-12-01 (owner)

## Seen

1. Signing in on `www.brand.example`, the extension's "Save this login in Polaris?" bar
   saved a password cut in the middle and no email, so autofill had nothing
   usable afterwards.
2. After the item was corrected by hand on Polaris, the next sign-in showed
   "Save this login in Polaris? <email> - www.brand.example" again, although that exact
   login was saved.

## Cause

Capture (the password cut short, the missing name):

1. A request the page sent by script was taken as the form going even while the
   password was still being typed. The press it was tied to could be the "Next"
   of the email step ten seconds earlier, so an analytics or validation call
   answering mid-typing handed over the first characters as the whole password.
   When the final "Sign in" press was not recognized, nothing replaced it.
2. A "show password" eye turns the box into `type=text`, or swaps it for a new
   text box under the same name. From then on nothing said "password": the box
   being typed into was ignored and the value read at submit was the old box's,
   holding what was typed before the eye.
3. A "Next" pressed on a page that already had the (empty) password box returned
   without keeping the email, and the password page of an identifier-first
   sign-in keeps the email only in a hidden or read-only box, which was never
   read. The email kept from a first step was also dropped when the password page
   was on another registrable domain, and while the vault was locked.
4. The bar could not show or correct the values, and a new login was saved with
   an empty username without a word.

Recognizing the saved login:

5. Only the item's username was compared. A login that keeps the email in
   Polaris's Email field (and a member id, or nothing, as the username) never
   matched, so it was offered as a new save.
6. The capture was weighed against the copy of the vault this browser last
   synced, without asking whether it had changed - so the item just corrected on
   Polaris still looked like the old, nameless one.
7. A login first saved with no name was never matched by name again: every later
   sign-in offered a second item instead of completing that one.
8. The base domain was an approximation of the public suffix list (last two
   labels, three after a short list of second-level names). `www.brand.example` and
   `brand.example` already matched, but two people's pages on a shared host such as
   `ana.github.io` and `luis.github.io` were read as one site.

## Fix

- `lib/submit-signals.ts`: `pressAfterTyping` - a request only counts as the form
  going after a press that came after the last keystroke; `finalPassword` - the
  value handed over is the live box's at that moment.
- `entrypoints/autofill.ts`: looks at the page again at submit so the box read is
  the one in the page; follows a password box swapped between looks; on leaving
  the page, a password that completes one already handed over replaces it; the
  name falls back to `identifierIn`; a "Next" with an empty password box keeps
  the email. The bar shows the username and password fields to correct, the
  captured password's length, and Save waits for a username on a new login.
- `lib/page-scan.ts`: a box that was a password (or a text box taking its id or
  name) is still read as one; `identifierIn` reads the name from a username box
  that holds one, or a hidden identifier box whose value is shaped like an email -
  never a token.
- `entrypoints/background.ts`: the first-step email is kept per tab, across
  registrable domains and while locked; the vault is freshened before weighing a
  capture; `saveCaptured` takes corrections from the bar (validated: text, at
  most 1024 characters, no control characters) and refuses a new login with no
  username; an update can give the item its username.
- `lib/capture.ts`: matches the username or the Email field, case and space
  insensitive; the site's one nameless login is updated with the name and the
  whole password.
- `packages/core/src/vault-uris.ts`: `baseDomain` reads the public suffix list
  through `tldts` (the library Bitwarden's clients use), private section honored.

Prior art: Bitwarden's `Utils.getDomain` (tldts) for base-domain matching;
Chrome's password manager and 1Password reading the username from a hidden
identifier field on identifier-first sign-ins; Bitwarden and 1Password tracking
a revealed password field after its type changes.

## Not done here

- Equivalent domains (a brand whose sign-in lives on another registrable domain).
  The brand's account host could not be sourced from this machine, so no pair
  is seeded, and an "also use on this site" action was not added. The capture now keeps the
  email across such a hop.
- Cross-origin sign-in frames stay unsupported on purpose (top frame and
  same-origin frames only, see `page-scan.ts`).

## Not verified

The reporting site was not loaded (the development machine has no DNS). The
page shapes above are reproduced in jsdom fixtures; which of them that site uses
is inferred.

## Tests

- `apps/extension/test/worker-inline-capture-steps.test.ts` - request while
  typing, eye that retypes or swaps the box, "Next" with an empty password box,
  email in a hidden or read-only box (all failed before the fix).
- `apps/extension/test/worker-capture-existing.test.ts` - www, bare and subdomain;
  case and spaces; Email field; update instead of save; stale copy; nameless item
  completed; first step across sites and while locked; bar corrections.
- Unit: `capture.test.ts`, `page-scan.test.ts`, `submit-signals.test.ts`,
  `item.test.ts`, `packages/core/test/vault-uris.test.ts`.
