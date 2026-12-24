# BUG-0205: Hospitality offered "Excel" and "CSV" as two buttons instead of one Export button

- Area: Hospitality; reports and exports
- Status: Fixed
- Reported: 2026-12-01 (owner)

## Seen

Hospitality's reports showed two buttons side by side, "Excel" and "CSV", each
downloading the same report in its own format. Everywhere else in Polaris an
export is one Export button that opens a menu where the format is picked (the
audit feed, billing statements, Office documents, Analytics, Polar threads).

## Cause

Each Hospitality screen that exports drew its own pair of buttons, one per
format, instead of the Export menu the rest of Polaris uses. The Menu screen did
the same inside its "More" menu, with an "Export to Excel" and an "Export to CSV"
item.

## Changed

- `apps/hospitality/src/screens/export-menu.tsx`: one shared control, an Export
  button (Download icon, the `TOUCH` floors, `data-primary-action` passed
  through) that opens "Excel (.xlsx)" and "CSV (.csv)", and the same choice as a
  submenu for a menu that is already open. The screen keeps writing the file
  through its own `onExport`.
- Replaced the per-format buttons with it, with the same formats, file names,
  data and disabled conditions:
  - `reports-screen.tsx`: the sales report (still the screen's primary action).
  - `invoice-book.tsx`: the invoice book.
  - `stock-ledger.tsx`: the stock report (still the primary action).
  - `clock-report.tsx`: the monthly clock-in report.
  - `menu-screen.tsx`: the catalog export in the "More" menu is an Export
    submenu, still for managers only.
- Messages: `exportMenu.export`, `exportMenu.xlsx`, `exportMenu.csv` added in
  both languages; `reports.exportAs`, `reports.excel`, `reports.csv`,
  `menu.exportExcel`, `menu.exportCsv` removed.

## Verified

- `test/hospitality/screens/export-menu.test.tsx`: the Export button opens
  Excel then CSV and hands back the picked format, stays disabled with nothing to
  export, keeps a screen's primary-action mark and the touch floors, and works as
  a submenu; and a guard over every Hospitality source that no button or menu
  item exports a single literal format, that neither language has a per-format
  export label, and that the five screens export through the shared control.
- `primary-action`, `copy-actions`, `invoice-screens`, `clock-screen`,
  `menu-tiles`, `menu-search`, `touch-targets`, `first-run`, `reports-venues`,
  `report-xlsx`, the i18n guards and the layout guards pass.

## Not verified

- Rendering against a live server or in a browser: Docker is not available on
  the development machine, and the files written are unchanged code paths.

## Left as they are

Single-format exports are one button already and are not this bug: the
customers' marketing CSV (`customers-screen.tsx`), a purchase order's CSV
(`stock-purchasing.tsx`) and the stock import's sample file (`stock-items.tsx`).
Outside Hospitality no screen offers per-format export buttons side by side;
those with several formats already use an Export menu.
