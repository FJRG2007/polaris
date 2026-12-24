# BUG-0169: Hospitality said "personas", "cambio" and "bote" where a Spanish bar says otherwise

- Area: Hospitality, es-ES copy
- Status: Fixed
- Reported: 2026-12-01 (service-day QA pass before a venue's first day)

## Seen

- The comanda, the bill and the Z said "Personas" for the guests at a table; a
  Spanish kitchen ticket says "Comensales". The check's +/- buttons said "Más
  personas" / "Menos personas".
- Opening the till asked for "Cambio", the same word the payment screen uses
  for the change handed back; staff read it as change, not as the float.
- The tip picker was titled "Bote" (the shared tip jar) with "Nada" as the
  no-tip choice, and the sales report called the tips column "Bote".
- The equal-split mode said "A partes", which reads unfinished; "Por igual"
  keeps it short enough for the three split buttons on a 360 px phone.

## Changed

`dashboard/apps/hospitality/messages/es-ES/hospitality.json`: "Comensales",
"Más comensales" / "Menos comensales", "Fondo de caja", "Propina" / "Sin
propina", "Propinas" in the report, "Por igual".

## Test

`dashboard/apps/web/test/hospitality/lib/spanish-tickets.test.ts` checks that
the comanda prints "Comensales".
