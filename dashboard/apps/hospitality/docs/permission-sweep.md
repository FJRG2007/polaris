# Hospitality permission sweep

`hospitality.use` and `hospitality.manage` are split into per-domain keys. Both
stay as `legacy` keys: every finer key names exactly one of them in
`grantedBy`, so a role, API key, OAuth grant or device stored with the coarse
key reaches exactly what it reached before - no more, no less.

## Rule

- A finer key is required only where its parent was required before.
- `implies` only links keys that share a parent, so no grant crosses from
  `use` to `manage`.
- `dangerous` marks keys the pickers flag: refunds, cash.write, settings.write.

## Map

| Key | Parent | Where it is now required |
|---|---|---|
| menu.read | use | menu screens, MCP search, menu resource, describe_dish prompt |
| menu.availability | use | sold-out toggle, product-availability event and MCP tool |
| orders.read | use | open orders, kitchen, pass, order resource, table-waiting event |
| orders.write | use | taking orders, order-sent event, `table` chat command, automation step |
| payments.write | use | charging, splitting, invoices, bill-paid and shift-closed events |
| refunds | use | refunds, voids, reopening, discounts |
| clock | use | own time clock |
| reservations.read / .write | use | host stand, waitlist |
| customers.read / .write | use | customer lookup and loyalty at the till |
| printing.jobs | use | device print queue |
| venues.read | use | venue picker |
| menu.write | manage | menu editing, imports (MCP import_* tools, settings/import) |
| cash.read / .write | manage | till screen, shifts, cash movements, drawer |
| reports.read | manage | reports, sales MCP tool, feed |
| staff.read / .write | manage | staff settings, server assignment |
| customers.manage | manage | customers screen, loyalty program, gift cards |
| stock.read / .write | manage | stock, recipes, counts, purchases |
| floor.write | manage | rooms, tables, floor plans |
| settings.read / .write | manage | devices, stations, printing, taxes, payments, venues |

Opening the app (nav and `/hospitality`) accepts any key of either parent
(`openingPermissions` in core, `holdsAny` in the page).

## Known gaps

- `menu.write` (manage) does not imply `menu.read` (use): the parents differ,
  and implying across them would widen a manage-only grant. A custom role that
  should edit the menu needs both.
- The manager screens still decide "manager" as "holds any manage key".

## Stale comments

Doc comments that still say `use`/`manage` where the finer key now applies:
the action file headers, `lib/manager-alerts.ts`, `lib/outcome.ts`,
`lib/overview-cards.ts`, `lib/reports.ts`, `lib/venue-ledger.ts`,
`lib/venue-picker.ts`, the `/v1` route headers, `screens/sections.ts:37` and
`screens/settings-screen.tsx:8`. They describe the parent that grants the key,
which stays true.
