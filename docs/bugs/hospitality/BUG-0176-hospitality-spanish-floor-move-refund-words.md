# BUG-0176: Hospitality's floor, seats, hand-over and offline words read wrong in Spanish

- Area: Hospitality, es-ES copy
- Status: Fixed
- Reported: 2026-12-01 (browser walk of a service day before a venue's first day)

## Seen

- Seats were called "Puesto", the same word the kitchen uses for a station
  ("Puesto: Cocina"); the order screen showed "Pase: Ya / Puesto: Común" and
  read as a station choice.
- Handing your tables to a colleague was "Pasar mesas" / "Pasar", the same verb
  as moving a check to another table ("Pasado a Mesa 4").
- "Ya limpia" on a table to clean read as a state, not a button.
- A refund said "Se pueden devolver 19,96 €"; a move said only "Pasado a
  {mesa}"; the offline notes said "aparato" and "sale" for a queued step.
- Setup said "Luego lo cambias todo", which reads as an order.

## Changed

`dashboard/apps/hospitality/messages/es-ES/hospitality.json`: "Asiento" for a
seat, "Ceder mesas" / "Ceder", "Marcar limpia", "Estado de mesas", "Quedan
{amount} por devolver", "Cuenta pasada a {table}", "dispositivo" / "se envía",
"Luego puedes cambiarlo todo". Every string stays within the length guard
(`test/i18n/lengths.test.ts`).
