# BUG-0362: The venue picker flashed a skeleton on every Hospitality screen

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/hospitality/src/screens/venue-picker.tsx`

## What happened

Moving between Hospitality screens showed a skeleton in place of the venue
picker for a moment on every move, while the same control in Deploy stays put.

## Cause

- Every Hospitality screen is one catch-all page, so each move is a new page to
  the router and the picker mounts again from nothing.
- It started with no venue and read its kept answer in an effect, after the
  first paint, so even a cached name came one frame late.
- The kept answer only counted when the address or memory named the same venue;
  with no venue named it waited for the server every time.

## What was changed

- The tab keeps the last answer it showed in memory, and a remounted picker
  starts from it, so a move between screens never shows the skeleton.
- On a full page load the kept answer is read before paint.
- With no venue named, the last answer stands in until the server's arrives,
  which replaces it if it differs.
