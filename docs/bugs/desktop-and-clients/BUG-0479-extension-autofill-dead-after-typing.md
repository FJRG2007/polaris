# BUG-0479: The extension's autofill stayed dead after typing a field by hand

- Area: Browser extension
- Status: Fixed, not yet seen in a real browser
- Reported: 2026-12-26 (owner: typed the email, pressed autofill for the password, nothing happened until a reload)
- Versions affected: extension up to 0.1.409
- Where: `dashboard/apps/extension/src/entrypoints/autofill.ts`

## Seen

On a sign-in form, after typing the email by hand, autofill did nothing, and kept
doing nothing after the field was cleared. Reloading the page brought it back.
The site was not named, so the report was reproduced on test markup.

## Cause

Three things that happen once and were never undone:

- The list that drops down under a box was marked as offered when the box was
  focused, even when typing made it not appear. It never came back.
- The password and one-time-code steps were asked for once per box. A box
  already in the page when nothing had been picked was never asked for again, so
  a password step shown later stayed empty until a reload.
- A login picked from the list that failed to fill said nothing.

## Changed

- Emptying a box by hand offers its list again.
- The password and code steps are asked for again after the form is pressed or
  sent.
- A failed pick shows the reason under the box.

## Not covered

A site that replaces the password box while the username is being written by the
popup's fill or the keyboard shortcut.
