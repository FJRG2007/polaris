# BUG-0197: Hospitality's standard view drew many buttons as big as the basic view

- Area: Hospitality, standard view
- Status: Fixed
- Reported: 2026-12-01 (owner: "muchos botones en la vista standard esta al tamaño de la vista basica")

## Seen

On a desk with a mouse, in the standard view, many buttons, rows and fields of
the hospitality screens were 44 to 64 px tall instead of Polaris's own 32 to
36 px: the service bar, the till's payment buttons, the menu's new category and
new product, the switch rows of the settings, the staff, managers and printers
lists, the set menu and order dialogs, the PIN pad and the clock buttons. On a
1920 px monitor the service and floor bars grew again to 48 px.

## Cause

The contract in `screens/touch.ts` says the standard view keeps the design
system's sizes, with the 44 px floor only in touch mode (`data-hosp-touch=on`)
and 56 px only in the basic view (`data-hosp-view=basic`). The screens broke it
with sizes that applied everywhere:

- over 40 bare `min-h-11`, `h-11`, `min-h-12`, `min-h-14`, `h-14`, `h-16`,
  `size-11` classes on rows, labels, fields and buttons;
- 30 `size="lg"` buttons and three `size="lg"` segmented controls (44 px
  options) in the view menu and the prices dialog;
- `accounts-panel.tsx` defined its own `TOUCH` as `min-h-11` plus the gated
  floor, so its buttons were 44 px everywhere;
- `WIDE` and `WIDE_ICON` grew controls at the `2xl` breakpoint (1536 px) with
  no condition, so every desk monitor of 1920 px got 48 px bars.

The touch auto-detection was checked and is not the cause: it turns touch mode
on for a coarse pointer or a screen that reports touch points
(`navigator.maxTouchPoints > 0`), which a desktop or laptop without a touch
screen does not. A laptop with a touch screen gets touch mode on purpose
(BUG-0114); the View menu shows whether it is active and can switch it off.
`useViewPrefsOnRoot` (mounted by the View menu on every hospitality page, the
dashboard tab strip and a linked device alike) puts `data-hosp-touch=off` on a
desk, which also ends the first-paint coarse-pointer fallback.

## Changed

- `dashboard/apps/hospitality/src/screens/touch.ts`: `WIDE` and `WIDE_ICON`
  apply only in touch mode and the basic view. New `TOUCH_ROW` (the height
  floors of `TOUCH`, 44 px by touch and 56 px in the basic view) for rows,
  labels and links, and `TOUCH_TALL` (56 px in both) for the settings switch
  rows, the PIN pad and the price rows that were 56 px for a finger.
- `view-prefs.ts`: `useHandSized()` for a control whose size is a prop; the
  segmented controls in `view-menu.tsx` and `pricing-panel.tsx` are `lg` only by
  hand.
- Every screen with an unconditional size: the floors moved behind `TOUCH`,
  `TOUCH_ROW` or `TOUCH_TALL`, `size="lg"` dropped where `TOUCH` already lifts
  the button by hand, and the `h-11` on fields and selects removed so the page
  floor (`TOUCH_PAGE`, which matches the design system's `h-8`) applies.
  `clock-screen.tsx` keeps 64 px punch buttons by hand through `PUNCH`.
- `receipt-qr.tsx`: the labelled QR button is `size="md"` instead of `lg`.

Kept on purpose, as content rather than controls: the kitchen and pass ticket
lines (read from a wall screen), the product and set-menu dish tiles, the image
tiles of the picture library, the order lines pane, the guest pages (public
menu, self-order, kiosk, receipt, invoice request, pickup status), loading
skeletons, and sizes already switched by `basic` in code.

Two targets are 44 px in touch mode where they were 48 px everywhere: the
floor's quick clean/close buttons (48 px again at `2xl`) and the refund lines
(56 px in the basic view through `data-hosp-tap`).

## Verified

- `dashboard/apps/web/test/hospitality/screens/standard-density.test.ts` scans
  every hospitality source for a bare large size or `size="lg"` outside an
  explicit allowlist, checks every allowlist entry still matches, and that every
  class of `TOUCH`, `TOUCH_ROW`, `TOUCH_TALL`, `WIDE` and `WIDE_ICON` is behind
  touch mode or the basic view.
- `touch-targets.test.ts` updated for the gated switch rows and refund tip row.
- The 39 test files under `dashboard/apps/web/test/hospitality/screens` pass.
- The gated `WIDE` classes compile with Tailwind 3.4 to rules under
  `html[data-hosp-touch=on]` inside the `2xl` media query.

Not verified: the screens were not opened in a browser, so the rendered
heights in each view and at 1920 px were not measured.

## If it comes back

Note the view (standard or basic), what the View menu says about touch mode,
the browser and window width, and which screen. A new bare size is caught by
`standard-density.test.ts`.
