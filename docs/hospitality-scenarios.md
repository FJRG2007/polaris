# Hospitality: venue scenarios

How the shape of a real business maps onto Hospitality's venues, areas and
rooms, which of those shapes work today, and what is still missing. The feature
ledger is [hospitality-parity.md](hospitality-parity.md); this page is about
situations, not features.

The model in one paragraph: a **venue** is a business unit with its own fiscal
identity (business name, tax ID, ticket and invoice series), till and Z
reports, staff, devices and stations. A venue has **areas** (outlets: a
rooftop bar, a terrace) with their own prices, menu, surcharge, minimum spend,
till and ticket texts, and **rooms** (the floor plan's tabs) that belong to an
area or to the venue itself. The menu is shared by every venue, priced per
venue and then per area.

## Matrix

| Scenario | Status | How it works here |
| --- | --- | --- |
| A room splits off and becomes its own restaurant | done | Settings -> Rooms -> Move to another venue -> A new venue. The new venue gets the name, tax ID and series typed for it and the settings and prices of the old one. The room, its tables, its area (when every room of the area moves), the stations that served only it, the staff and devices that worked only there, and its upcoming bookings go along; a review lists all of it before anything changes. Refused while a check is open on one of its tables, the area's own till is open, or a person who goes is clocked in |
| ...and its history stays correct | done | Sales never move. Every check, payment, invoice, Z report and clocking keeps the venue that made it, on that venue's numbering, so both books read exactly as before. Reports find a moved table's or area's name by id, so the old venue's history still names them. Toast documents the same rule for revenue centers: past reports do not change when a table is reassigned, and nothing is reassigned mid-order |
| ...and it can be put back | done | The move is recorded with what moved and from where; Undo in the list of moves returns exactly that, refused while a moved room has a check open. Checks taken in the meantime stay with the venue that took them. A venue the move made stays, with whatever it sold |
| Two venues merge into one | done | The same move with every room and an existing venue as the destination. Everything goes along; a station whose name the destination already uses stays behind and the destination's takes over. The emptied venue keeps its sales and numbering |
| The emptied venue disappears from the pickers after a merge | missing | There is no archive for a venue yet: it stays in the venue picker with no rooms |
| One room is a bar, another a dining room | done | Settings -> Rooms -> Serves as: Bar frees a paid table at once, Dining room keeps it to clean, Like the venue follows the venue's switch. Prices, menu, stations and till per room come from its area (below) |
| The same item at a different price per room (bar vs restaurant, terrace) | done (before) | An area's own price per product over the venue's, or a surcharge per item (percent or amount); Last.app documents the terrace surcharge, Lightspeed K-Series price lists by order profile, Square price overrides per location |
| Shared catalog across venues, price per venue | done (before) | The menu is shared; each venue overrides price and availability per product, each area again over the venue (Square: price overrides per location) |
| Seasonal terrace on and off | done | Settings -> Rooms: Open switch, or Only in season with two days of the year (also across New Year). A closed or out-of-season room leaves the floor and its table QR stops taking orders; a room with a check still open stays on the floor until it is paid. The season is read on the venue's business day, so the last night counts for its own day |
| Private event in a room | done | Reservations -> a booking for Whole room: every table of that room is held on the floor as a table booking holds one. Minimum spend and a set menu come from the room's area and the set menus |
| Happy hour in one area only | done | An offer's Areas: empty runs in the whole venue (every offer saved before), or only in the areas picked. Read from the area the check was taken in |
| Several concepts sharing one kitchen | done (before) | Each concept an area with its own menu (own or subset), prices and till; one kitchen station serving every room (Toast: menus by service area, prep stations by service area) |
| Concepts sold only for delivery (virtual brands) | missing | A delivery check has no area, so it cannot carry one concept's menu and prices |
| One business, several venues on one tax ID | done | Each venue numbers its own series. Saving a tax ID or series that another venue of the same tax ID already uses is refused, and so is a new venue made by a move: both would issue "T2026-000001", one number twice for one business. The AEAT allows a series per establishment, with numbers correlative within each series |
| A person who works in two venues | missing | A staff profile belongs to one venue; they need one profile in each |
| Verifactu / TicketBAI record signing per venue | missing (ledger) | Not part of this page: the series and numbering are per venue, the signed record chain is the open item in [hospitality-parity.md](hospitality-parity.md). The AEAT FAQ requires one chain per pair of billing system and taxpayer, independent of series |

## Sources

- Toast, [Create and Assign Revenue Centers](https://support.toasttab.com/en/article/Creating-and-Assigning-Revenue-Centers): table, service-area and device assignment, past reports unchanged by a reassignment, no change mid-order.
- Toast, [Create Service Areas and Table Setup](https://support.toasttab.com/en/article/Creating-Service-Areas-and-Table-Setup-1493049150430), [Menus by Service Area](https://support.toasttab.com/en/article/Menus-by-Service-Area), [Configure Custom Dining Options](https://support.toasttab.com/en/article/Dining-Options-1492794310377).
- Square, [Create item price overrides for multiple locations](https://squareup.com/help/us/en/article/8242-create-item-price-overrides-for-multiple-locations-in-square-dashboard).
- Lightspeed K-Series, [price lists](https://k-series-support.lightspeedhq.com/hc/articles/4402274951323): preset prices by location and order profile, a happy-hour profile switched on by schedule.
- Last.app, [Floor plan: How to Apply a Surcharge for Terrace Tables](https://help.last.app/portal/en/kb/articles/floor-plan-how-to-apply-a-surcharge-for-terrace-tables).
- AEAT, [Manual práctico de IVA, contenido general de las facturas](https://sede.agenciatributaria.gob.es/Sede/ayuda/manuales-videos-folletos/manuales-practicos/manual-iva-2026/capitulo-10-obligac-formales-suj-registro/obligaciones-materia-facturacion/contenido-general-facturas-ordinarias.html): separate series where justified, in particular for several establishments.
- AEAT, [VERI*FACTU FAQ for developers](https://sede.agenciatributaria.gob.es/static_files/AEAT_Desarrolladores/EEDD/IVA/VERI-FACTU/FAQs-Desarrolladores.pdf): one record chain per (billing system, taxpayer), chained by generation date regardless of series.
- Revo XEF, Agora and Cuiner: no readable public documentation on per-room prices, room moves or merges was found in this pass, so nothing here is claimed about them.
