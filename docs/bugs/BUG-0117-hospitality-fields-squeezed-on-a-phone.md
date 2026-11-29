# BUG-0117: Hospitality name fields and the cash button squeezed to a sliver on a phone

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29 (QA, rendered at 360 px)

## Seen

On a 360 px phone the venue settings' "Personal PIN" form drew the Name field
32 px wide (its label wrapped to "Nombre" over "*"), and the printers form did
the same to the printer name. In the pay dialog the button beside "Handed"
read "Efe..." instead of "Efectivo".

## Cause

The name field was `min-w-0 flex-1` in a wrapping row beside fixed-width
fields: flexbox shrank it to almost nothing instead of wrapping the row. The
cash button had no `shrink-0`, so the input beside it took its width.

## Changed

- `managers-panel.tsx`, `printers-panel.tsx`: the name field keeps 12rem
  (`min-w-48 basis-48`) and the row wraps.
- `till-screen.tsx`: the cash button beside the handed field never shrinks.
- Test: `test/hospitality/screens/touch-targets.test.ts` (BUG-0117 case).
