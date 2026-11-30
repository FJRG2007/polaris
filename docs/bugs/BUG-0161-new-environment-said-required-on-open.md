# BUG-0161: A new Polar environment said "Name - Required." before anything was typed

- Area: Polar settings, Environments; Deploy variables
- Status: Fixed
- Reported: 2026-11-30 (owner: opening "New environment" shows "Name - Required." immediately)

## Seen

Opening New environment in Polar settings showed "Required." under Name, in
red, before the reader had touched anything. Deploy's variables editor did the
same with "Give it a name" on a row the moment New variable was pressed.

## Cause

Both screens rendered every problem their checker found on the draft as it
stood, and an empty draft is missing its name. An empty, untouched field is
unfinished, not wrong.

## Changed

- `polar-environments.tsx`: Name is marked required (`*`, `aria-required`) and
  Save stays `aria-disabled`; a "required" problem is shown only once the field
  was typed in and left, or Save was pressed. Every other problem still shows
  as it is typed.
- `components/variables/variables-editor.tsx` (Deploy's editor, now shared):
  a new row's empty name is said only once its box was typed in and left, or a
  save was tried; Save is `aria-disabled` instead of `disabled` while a new row
  is unfinished, so pressing it says why. Its problems are now translated
  (`deployConfig.variables.problem.*`) instead of fixed English.
- Polar environments' variables use the same editor as Deploy (rows, raw .env
  and JSON editor, upload, search, show and copy, duplicate and name checks).
- Swept: no shared form helper produces this. The other forms that word
  "Required" (Polar ask forms, UPS connection, server templates, cloud
  databases, automations, tasks forms) already wait for a value or a submit.
- Tests: `test/polar/environments/screen.test.tsx`,
  `test/deploy/variables-editor.test.tsx`.

## Not verified

In the running app against a real session (checked in a headless Chrome
harness of the screen with stubbed actions, both locales).
