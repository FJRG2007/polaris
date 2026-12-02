# BUG-0181: Table headings on the hospitality reports and devices screens were below readable contrast

- Area: Hospitality, reports and devices
- Status: Fixed
- Reported: 2026-12-01 (browser walk of a service day before a venue's first day)

## Seen

The column headings of the sales report tables ("Nombre", "Cant.", "Importe",
"Motivo") and of the linked devices list ("Equipo", "Rol", "Visto") measured
4.2:1 to 4.4:1 on the light and dark themes. Polaris draws every table heading
in the subtle gray at 11 px.

## Changed

- `dashboard/apps/hospitality/src/screens/touch.ts`: on hospitality pages, table
  headings take the muted gray instead (above 4.5:1 on both themes). The rest of
  Polaris keeps its own heading style.
- Test: `dashboard/apps/web/test/hospitality/screens/touch-targets.test.ts`.
