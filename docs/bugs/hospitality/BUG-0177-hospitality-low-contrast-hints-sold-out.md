# BUG-0177: Hospitality hints and sold-out tiles were below readable contrast

- Area: Hospitality, every screen
- Status: Fixed
- Reported: 2026-12-01 (browser walk of a service day before a venue's first day)

## Seen

- Hints under fields and titles ("Ábrela aquí y sigue cobrando", "Toca un
  producto para añadirlo", "Impuestos") measured 3.6:1 to 4.3:1 on the light and
  dark themes: 11 px text in the subtle gray.
- A sold-out product on the menu screen was drawn at 60 % opacity as a whole,
  including the "Hay" button that brings it back (2.8:1 on dark, 3.3:1 on
  light), the one control a busy bar needs to find.

## Changed

- `dashboard/apps/hospitality/src/screens/touch.ts`: `HINT`, 12 px in the muted
  gray, used in place of `settingType.hint` across the hospitality screens.
- Option and supplement prices in the line and set-menu dialogs lose their 80 % opacity (3.8:1 on dark).
- `dashboard/apps/hospitality/src/screens/menu-screen.tsx`: a sold-out tile goes
  gray with a dashed border and muted words; only its image is dimmed, and the
  button keeps full contrast.
