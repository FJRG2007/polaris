# BUG-0472: A presentation opened in Drive can only be read small, never presented

- Area: Drive
- Status: Fixed, watching
- Reported: 2026-12-25
- Where: dashboard/apps/web/src/app/(app)/drive/viewer/pptx-view.tsx

## Seen

Opening a .pptx in Drive showed small slides and a strip of numbers. No way to
see it larger, full screen or in presentation mode, or to use a presenter remote
or a laser pointer.

## Cause

The viewer had paging only, inside a dialog capped at the width of any other file.

## Change

The dialog takes the window for a deck; the viewer has zoom, full screen and a
presentation mode (`pptx-show.tsx`) with the keys presenter remotes send, typed
slide numbers, black and white screens, swipe and an on-screen laser pointer.
The show surface is shared with the slides editor's own show
(`components/slides-show/use-show-surface.ts`).

## Not verified

Not tried in a real browser, on a phone or with a physical remote.

No presenter view in a second window for a .pptx: the drawn pages carry no
speaker notes, and the presenter layout is part of an open pull request (#1904).
