# BUG-0458: A renamed provider key kept its old name

- Area: Polar, AI providers, Edit provider key
- Status: Open, mitigated (cause not reproduced)
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/web/src/components/model-keys/model-keys-view.tsx`

## Seen

- A ChatGPT plan sign-in renamed to "ChatGPT-Admin" and saved, four times,
  kept its old name.

## Cause

Not found. A rename-only save was traced and tested: the dialog sends the name,
and the action writes it without touching the credential. The table only showed
it once the whole screen had been read again, and the key field, a password
field marked `autocomplete="off"`, could be filled by a browser.

## Changed

The row takes the new name as soon as the server accepts the save. The key
field is `autocomplete="new-password"`.

## Verified

Component test (the name shows with no re-read, fails without the fix) and an
action test (the name is written, the secret is not). Not exercised against a
running deployment.

## If it happens again

Any message in the dialog after Save, whether the name is still old after a
reload, and the server log for the save.
