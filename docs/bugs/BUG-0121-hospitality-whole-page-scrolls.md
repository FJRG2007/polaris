# BUG-0121: Every hospitality screen scrolled the whole page, tabs included

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29 (owner: "many scroll problems")

## Seen

Inside the dashboard every hospitality tab scrolled the whole page: the tabs
went off screen with the floor plan, the kitchen tickets or the menu, and on
a phone the order panel's buttons could be scrolled away. On a linked device
the kitchen and reservations screens scrolled the document itself.

## Cause

- The route rendered the screens inside the shell's scrolling `main` with no
  height of its own, so any content taller than the window scrolled the shell
  (measured 65 to 9883 px of shell scroll on all 8 tabs at 360x740, 1280x800,
  1366x768 and 1920x1080).
- The service screen guessed its height with `h-[calc(100dvh-4rem)]`, wrong on
  every frame that is not exactly that tall.
- A linked device used `min-h-dvh`, which lets the document grow (641 to
  5462 px of document scroll on kitchen and reservations).

## Changed

- `screens/frame.tsx`: `TabFrame` bleeds the page to the shell's edges and keeps
  the tabs fixed; `DEVICE_FRAME` is exactly `h-dvh`; `WorkArea` lets a workspace
  (service, kitchen) fill the rest and a page scroll as exactly one pane.
- Kitchen header and station picker stay put, only the tickets scroll; the paid
  checks list lost its nested scroller; menu category chips and the
  reservations action row are sticky; every scroller contains its overscroll.

## Verified

Headless harness (real screens, shell and device frames, 360x740, 1280x800,
1366x768, 1920x1080, 30 tables, 120 products, 14 tickets): 52 of 52 runs with
no document scroll, no shell scroll, no nested same-axis scroller, no primary
action off screen and no dialog taller than the window. Not verified on a real
phone or in the real dashboard shell (the harness reproduces AppShell's classes).

## If it comes back

Run the harness for the screen and size, and note which element scrolls
(`docY` / `shellY` in its report).
