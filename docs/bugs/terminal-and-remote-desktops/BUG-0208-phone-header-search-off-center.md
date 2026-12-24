# BUG-0208: The search button floated in the middle of the phone's top bar

- Area: Shell; phone header
- Status: Fixed
- Reported: 2026-12-01 (owner, iOS Safari)

## Seen

On a phone the search button sat on its own, roughly in the middle of the top
bar, far from both the app switcher and the controls on the right.

## Cause

`packages/ui/src/shell/app-shell.tsx:61` lays the bar out with
`justify-between` over three children: the left group, the search slot and the
account controls. Below `tb-lg` the search is a 32px icon and its slot
(`app-shell.tsx:80`) did not grow, so `justify-between` split the free width
evenly on both sides of it. Measured in the harness (WebKit, iPhone emulation,
360px): search at x=198-230, 98px from the switcher and 94px from Polar; at
390px, 113px and 109px. The comment above the slot already said the icon "sits
with the account controls"; the layout did not do it.

## Changed

- `packages/ui/src/shell/app-shell.tsx`: the search slot takes the slack with
  `ms-auto` and trims the bar's gap between groups to the controls' own gap
  (`-me-0.5`, `tb-sm:-me-2`); from `tb-lg` both are reset and the field grows
  and centers as before.

## Verified

- Harness (real `AppShell`, the app's own Tailwind build, Playwright WebKit
  with iPhone SE/13/14 Pro Max profiles and Chromium with Pixel 7, headless):
  at 320, 360, 390 and 430px, light and dark, short and long (Spanish) switcher
  labels, the icon is 2px from Polar (the controls' own gap), the same 32px
  height and vertical center as the other controls, and nothing overflows.
- `test/ui/phone-screen-close.test.tsx` ("the header's search") pins the
  classes and the gap arithmetic.

## Not verified

- On a real iPhone; with the desktop app's window buttons in the bar.
