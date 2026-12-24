# BUG-0170: Opening the till showed a bare "0,00" box

- Area: Hospitality, till
- Status: Fixed
- Reported: 2026-12-01 (service-day QA pass before a venue's first day)

## Seen

The first thing a manager does in the morning is open the till. The screen
showed the title, an unlabeled field with "0,00" in it and the Open button.
Nothing said the field was the float, or that it could stay empty. The name
existed only as the field's accessible label.

## Changed

`dashboard/apps/hospitality/src/screens/till-screen.tsx`: the field has the
visible "Float" / "Fondo de caja" label the closed-till panel already used, and
a hint saying it is the cash left for change and can stay empty
(`till.floatHint` in en-US and es-ES).

## Test

`dashboard/apps/web/test/hospitality/screens/till-open.test.tsx` renders the
till with no shift open, finds the field by its label and the hint, types
"150,50" and checks that 15050 cents reach `openShiftAction`.
