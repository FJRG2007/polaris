# Hospitality: import from another POS

A venue moving to Polaris from Maitre, Numier or any other point of sale brings
its menu, floor, staff and customers over from **Settings -> Import from another
POS**. Nothing is written until the preview has been read and accepted, and the
last import can be undone from the same page.

## What is imported

Each list is a CSV file of its own, the way spreadsheets and most POS programs
export them. Pick one or several files at once; the list each file holds is
guessed from its name ("productos.csv", "mesas.csv", "clientes.csv") and can be
changed before reading.

| List | Becomes | Columns read |
|---|---|---|
| Products | Categories, items with price and tax, prep stations | The same headers as the menu CSV import |
| Tables | Rooms and their tables | room/sala/zona, table/mesa, seats/comensales/plazas, code |
| Staff | Staff with a role and a PIN | code, name/nombre/camarero, role/rol/perfil, pin/clave |
| Customers | Customer records | code, name/cliente, phone/telefono/movil, email/correo, note/observaciones, consent/publicidad |

Headers are matched without regard to case or accents. A role that is not
recognized (manager, cashier, waiter, bar and their Spanish names) becomes
waiter. A Polaris import bundle (the file another Polaris venue exports) is read
as is.

Neither Maitre nor Numier publishes the layout of its exports, so the source
picked only labels the import and keeps its codes apart; it never changes how a
file is read.

## The preview

Reading the files uploads them in parts and shows, before anything changes:

- how many categories, items, tables, staff and customers would be added, and
  which items match one the venue already has (same name, or a similar one);
- the menu to import into (the shared menu or one area's);
- every row that could not be read, by list and row number, with the reason:
  missing name, a price or tax that could not be read, an unknown category or
  table, a duplicate code, a PIN that is not 4 to 8 digits (the person is still
  imported, with no PIN), or a list over its limit;
- the headers no field reads, so the file can be exported again with the
  expected names.

No row is dropped in silence and no value is guessed. **Add** commits what the
preview showed; if the menu changed in between, the commit is refused and the
files have to be read again.

## Doing it twice

Every code the old program used is remembered per venue and source. Committing
the same file again matches what the first import made instead of adding it a
second time, so an import interrupted half way can simply be run again.

## Undo

The page shows the last import, its counts and when it ran. Undo removes what
that import added: its items, stations and staff. It keeps:

- customers, since they may have ordered since;
- anything still in use, such as a product on an open check or a station with
  a live order.

The result says how many rows were removed and how many were kept.

## Limits

| What | Limit |
|---|---|
| Sheets picked in one import | 8 MiB in total |
| Upload | 40 parts of 1,000,000 characters each |
| Products | Same as the menu bundle |
| Categories / modifier sets | 500 / 200 |
| Rooms / tables | 50 / 2,000 |
| Stations / staff | 30 / 500 |
| Customers | 20,000 |

Sales history, open checks and payments are not imported.

## Where it lives

- `dashboard/apps/hospitality/src/model/pos-import/` - the bundle schema, the
  CSV readers and the request schemas (pure).
- `dashboard/apps/hospitality/src/lib/pos-import.ts` - runs: upload, preview,
  commit, latest and undo.
- `dashboard/apps/hospitality/src/actions/pos-import.ts` - the server actions.
- `dashboard/apps/hospitality/src/screens/pos-import-panel.tsx` - the Settings
  page.
