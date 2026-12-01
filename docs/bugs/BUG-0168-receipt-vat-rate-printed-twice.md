# BUG-0168: The receipt printed the VAT rate twice

- Area: Hospitality, receipt printing
- Status: Fixed
- Reported: 2026-12-01 (service-day QA pass before a venue's first day)

## Seen

Every printed simplified invoice, bill and full invoice had a VAT line like
`IVA 10 % 10% base 27,27 €  2,73 €`: the rate twice, in two formats. On a 58 mm
roll the line was long enough to push the base off the left side of the row.

## Cause

`ticketTaxSchema` documents `label` as the tax with its rate ("IVA 10 %"), and
Hospitality fills it that way, but `ticketToPrint`
(`packages/core/src/receipt-print/ticket-layout.ts`) appended
`${rateBp / 100}%` to the label again before handing it to `taxBase`.

## Changed

- `packages/core/src/receipt-print/ticket-layout.ts`: the tax line uses the
  label as given.
- `dashboard/apps/hospitality/messages/es-ES/hospitality.json`: the Spanish line
  reads `IVA 10 %, base 27,27 €`.

## Test

`dashboard/apps/web/test/hospitality/lib/spanish-tickets.test.ts` builds the
comanda and the simplified invoice with the real es-ES words, encodes them for
58 mm and 80 mm PC858 printers and checks the bytes: `ESC @`, `ESC t 19`,
accents and the euro sign in PC858, the beep, the cut, the drawer pulse, one VAT
line naming the rate once, and no row wider than the paper.
