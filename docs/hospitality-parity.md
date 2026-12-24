# Hospitality - feature parity ledger

What restaurant and bar point-of-sale products offer, and where Polaris's
Hospitality app stands on each. Features only (behavior a restaurant uses), no
code, schema or wording taken from any product. Source: each product's public
feature pages and documentation, one pass, 2026-11-28.

Products: **Sq** Square for Restaurants, **To** Toast, **Ls** Lightspeed
Restaurant, **Rv** Revo XEF, **Ag** Agora, **La** Last.app, **Lo** Loyverse,
**Od** Odoo POS (restaurant), **TB** TouchBistro, **Su** SumUp / Zettle,
**Gl** Glop, **Ht** Hosteltactil, **Qa** Qamarero, **uC** uniCenta, **Fl** Floreant, **Ch** chromis.

Status: **done** (in the app), **partial**, **planned (Mn)**, **no** (out of
scope, reason given), **deferred** (the owner's decision, listed under
[Roadmap (later)](#roadmap-later)). Brought up to date with the code on 2026-12-04.

## A service day, end to end (checked 2026-11-30)

The loop a bar or restaurant runs every day, in order, against Revo XEF, Last.app,
Agora, Square for Restaurants and Toast. **Tested** names the tests in
`apps/web/test/hospitality` that cover it (screens render the real component; lib
tests run the service code against a mocked database; `real-db/service-flows`
needs PostgreSQL); **built** means it is in the app without a test of the step
itself. Nothing here has been run on a real printer, card terminal or handheld.

| Step | What staff do | Polaris |
| --- | --- | --- |
| Open | Staff sign in on a shared device (PIN optional), open the till with a float | tested (`staff-gate`, `cash`, `handover-and-limits`) |
| Floor | Rooms and tables with live state, open check per table, covers | tested (`floor-plan`, `open-table-race`, `covers`) |
| Order | Products by category color, search and barcode, sizes and extras, notes, course per line, seat per line, set menu | tested (`menu-search`, `modifiers`, `set-menu-picker`, `seats`, `order-layout`) |
| Send | Fire to kitchen and bar by station; KDS with timers, bump and recall; ESC/POS ticket per station | tested (`kitchen-screen`, `expo-screen`, `order-printing`, `printing`); **not run on a real printer** |
| Course | Hold and "marchar" the next course | tested (`courses`, `rounds`) |
| Sold out | 86 a product from any device, live everywhere | tested (`sold-out-round`) |
| Change | Void a sent line with a reason, comp ("invitación") with a reason, discounts within the role's cap or a senior PIN | tested (`void-order`, `comps-and-open-checks`, `handover-and-limits`) |
| Move | Move a check, join tables, move some items to another table | tested (`move-reprice`, `merge-paid-order`) |
| Bill | Pro-forma bill printed at the table, split by items or equal parts, tips | tested (`check-view`, `pricing-invariants`, `tip-pool`); pro-forma print not run on a real printer |
| Pay | Cash with change, card recorded as card, Bizum, mixed and partial payments, drawer kick | tested (`tender-payments`, `tenders`, `bizum`, `drawer-button`, `no-sale-drawer`); card terminal integration **deferred** (see Roadmap): the card amount is entered by hand and the terminal is used separately |
| Receipt | Simplified invoice with NIF, address, numbered series per venue and year, VAT per rate; QR to ask for a full invoice | tested (`receipt-page`, `invoice-screens`, `invoices`, `tax-payment`) |
| Refund | Return lines or money after payment, with a reason, rectifying invoice when a full invoice exists | tested (`refunds`, `refund-ticket`) |
| Close | Blind count, X live, numbered Z with totals by method and VAT breakdown, tips per person | tested (`cash`, `close-with-open-checks`, `z-closed-alert`, `shift-ticket`) |
| Offline | Server restart, internet down, LAN drop: orders and payments queue on the device and replay once | tested (`offline-queue`, `offline-replay`, `degraded-modes`, `device-offline`); **not run on real devices** |

Found and fixed on 2026-11-30: on the dark theme every `dark:` class of the
dashboard was dead (the dark theme puts no class on `<html>`), so the menu's
product tiles, the kitchen's message bar and the waiter's guest-request list
were white with white text. The standard view now draws at Polaris's own
density; touch mode floors targets at 44 px and the basic view at 56 px.

Gaps that stay open are all in [Roadmap (later)](#roadmap-later): Verifactu and
TicketBAI, integrated card terminals (with card payment on the kiosk and online
payment of table orders), cash machines, and product-specific CoverManager and
Gstock connectors. The public booking page closed on 2026-12-04.

## Catalog

| Feature | Products | Polaris |
| --- | --- | --- |
| Products and categories, colors per category | all | done (M1) |
| Product images (upload, camera, paste) on the order grid | Sq To Ls Rv La Lo Od TB Su Gl | done (choose, camera, drop or paste; cropped square to WebP; stored on the NAS when there is one); category pictures picked the same way, on the order screen's chips and the guest menu |
| Variants / sizes (cana, doble, jarra) | all | done (sizes and extras edited in the product dialog: required groups, up to N, price per option) |
| Modifier groups (required/optional, min/max, extra price) | all | done (M1) |
| Allergens (14 EU allergens) per product | Rv Ag La Ls Gl Ht | done (M1) |
| Descriptions and menu translations for tourists | Rv La Ls Od | done (name and description per product and category in en, es, fr, de, it, pt; `name_xx`/`description_xx` columns in the CSV/XLSX export and import; the guest menu opens in the browser's language) |
| Tax rates per product (IVA 10 / 21 / 4 / 0) | all | done (M1) |
| Import / export CSV and XLSX | Sq To Ls Rv Ag Lo Od Gl uC Ch | done (CSV with `;` or `,`, and native .xlsx both ways; import from Square, Toast, Lightspeed, Loyverse and Odoo exports by their published columns, and from any other till by a column match kept per layout; reviewed before writing, importing twice adds nothing) |
| Bulk price update (percent / fixed, per category) | Ls Rv Ag Gl Ht | done (filter by category or name, rounding rules incl. .99 / x.x9, old -> new preview with per-product opt-out, refused if a price moved since, one-step undo that keeps later edits) |
| Duplicate product warning | - | done (same code, same name, or similar name, from the loaded menu as you type and re-checked by the server; side-by-side compare in import review) |
| Duplicate scan and merge | - | done (menu-wide, no false positives: same code, or same name, category and price in the same area; merge into the one picked or keep both, never automatic) |
| Copy a menu between locations | To Ls | done (a venue's items with categories, option groups and prices to a file or straight into another venue, previewed with the duplicate rule, one transaction, Undo; venue price copy kept apart) |
| Bulk edit of picked items | To Ls | done (select mode on the menu: price set / +- amount / +- percent, category, sold out, tax class, hours; preview and Undo) |
| Time-based prices / happy hour | To Ls Rv Ag La Gl | done (offers by day and time, `model/promotions.ts`; products sold by hours, `model/availability.ts`) |
| Menu of the day (fixed-price set menu with choices) | Rv Ag La Gl Ht | done (a set menu product with courses of real dishes, N per course or skippable, a supplement per dish; one line at the set or area price taxed at its own class; each chosen dish fires to its own station and course and shows which menu it is part of; a sold-out dish is refused; a step picker on the order screen; days and hours from the product's schedule) |
| Combos | Sq To Ls Od uC | done (a combo offer: slots at a fixed price, applied on the check) |
| Barcode / scanner input | Sq Lo Od Su uC Ch | done (an exact code + Enter adds the item; a USB/Bluetooth scanner is caught with no field focused; camera button where the browser reads barcodes) |

## Floor and orders

| Feature | Products | Polaris |
| --- | --- | --- |
| Floor plan with rooms / terrace, tables placed by drag | Sq To Ls Rv Ag La Od TB Gl Ht Fl | done (M2: rooms, drag on a grid) |
| Table shapes, seats, rename | Sq To Ls Rv Od TB Fl | done (M2) |
| Live table status (free / open / bill asked) | all restaurant ones | done (M2: free, open, not sent, bill asked) |
| Merge and split tables, move an order to another table | To Ls Rv Ag TB Gl Fl | done (move all of it, join an open table, or move some items and quantities to split a table) |
| Order taking on phone / tablet / handheld | Sq To Ls Rv Ag La Od TB Gl Ht | done (M2: phone full screen, tablet/desktop side by side) |
| Handheld (PDA) terminal flow, one-hand, small screen, PWA | To Rv Ag Gl Ht | done (installable `/hospitality-link` with its manifest, device roles, and the page kept by the service worker so a reload with the server down still opens it) |
| Courses and "marchar" (fire the next course) | To Ls Rv Ag TB Gl | done (M2: course per line, Send fires) |
| Notes and modifiers per line | all | done (option picker with required groups and limits, kitchen note per line) |
| Covers (number of guests) | To Ls Rv TB Fl | done (seats of the table by default, editable on the check) |
| Takeaway and delivery orders | Sq To Ls Rv La Lo Od TB | done: numbered takeaways with the calling screen and a receipt page that tells the guest when it is ready (Web Push when allowed); own-driver delivery taken by phone (repeat customers found by phone), fee / free-from / minimum per venue, received -> kitchen -> ready -> on the way -> delivered, a Delivery board, a driver slip with the change to carry and a map QR, driver cash in the Z, channels in the X/Z and reports |
| Self-order QR at the table / kiosk | Sq To Ls Rv La Od | done (a QR per table, off until the manager turns it on; basket with choices and notes, priced and checked again on the server; a waiter's OK by default or straight to the kitchen; call the waiter and ask for the bill; a counter kiosk for takeaway with its pickup number; paid at the till) |
| Reservations and waiting list | Sq To Ls Rv TB | done (host stand: bookings and waitlist) |
| Public booking page | Sq To Ls Rv TB | done (2026-12-04): `/hospitality-link/b/<link>`, off until a manager turns it on in Settings > Guests, with the largest party guests may book (bigger groups are asked to contact the venue), a link to put on the website and a printable QR, and a new link when the old one must stop; the guest gives name, phone, people, day and time on the venue's clock and a note; booked at least 30 minutes ahead and at most 60 days; one booking however often the page retries; limited per address and per venue; lands in Reservations marked Online and the stand hears of it at once. Venues have no opening-hours setting, so the page takes any time in that window and the stand cancels one that does not suit; tested (`public-booking`, `booking-form`, `public-booking-migration`) |
| Multi-terminal sync in real time | all | done (menu, sold-out, orders, kitchen and till live over the LAN) |

## Kitchen

| Feature | Products | Polaris |
| --- | --- | --- |
| Kitchen / bar display per station | Sq To Ls Rv Ag La Od TB Gl | done (M3) |
| Timers and color by age | Sq To Ls Rv Od TB | done (M3: green, amber 10 min, red 20 min) |
| Bump (mark done), recall | Sq To Ls Rv Od TB | done (M3: tap to bump, undo instead of confirm) |
| Pass / expo screen: what is ready per check, serve it, undo | Sq To Ls Rv TB | done (P2: Pass tab and linked-device work for POS and kitchen screens; ready checks first; served and undo) |
| Pending dishes across tickets, prep times, late tickets | Sq To Ls Od | done (P2: in-progress strip with totals per dish, median prep time per dish over the last hour, Behind badge on tickets past their usual time) |
| Messages between kitchen, bar and floor | To Ls Rv | done (P2: presets or a short text, acknowledged with Got it, seen-by shown to the sender) |
| New-ticket sound, screen kept awake | Sq To Ls Od | done (P2: chime per new ticket with a mute switch, Wake Lock on kitchen, pass and calling screens) |
| Kitchen ticket printing per station | all | done (ESC/POS over the network, a durable print queue deduplicated by job, station and backup printers) |
| One dish across several stations (the patty at the griddle, the fries at the fryer), ready only when every station has bumped its part | To | done (2026-12-16, off unless an option names a station): each station sees only its part with the dish's name; the pass offers the dish whole, saying which station is still to bump; with no pass the parts are served together when the last one is bumped; a set menu's dishes are not an assembly. Tested (`assembly`, `service-steps`). Product pages not read for this row |
| Fire by prep time: a course's dishes released staggered so they finish together | To | done (2026-12-16, off by default, per venue with a per-station choice): each product has a prep time in minutes; the longest of a sent course starts at once, the others wait the difference; the release time is stored on the line, so a restart loses nothing; held lines are grayed on the pass with "Fires in N min" and "Fire now" lets them out early; the station's ticket counts from its release. Paper tickets still print when sent. Tested (`fire-by-prep`, `service-steps`) |
| A kitchen screen pinned to one station | To Sq | done (2026-12-16): Devices > Pin to a station on a kitchen screen; it shows only that station and no picker, enforced on the server. Default: not pinned. Tested (`service-steps`) |
| Bump bar (physical kitchen keypad) | To Sq Ls | done (2026-12-16): next and previous ticket, bump selected, undo last bump, page up and down, number keys select tickets 1 to 10, on the kitchen screen and the pass; a ring on the selected ticket; keys set per device in Keys; never taken while typing, with a modifier or over a dialog. Bars such as the Logic Controls KB1700 and KB9000 are fully programmable keypads whose layout depends on the legend sheet, so the keys are configurable rather than fixed. Not run with a real bar. Tested (`bump-bar`) |

## Service model (2026-12-01)

How Spanish bars serve: rounds of drinks and counter tapas served by the waiter
or barman with no ticket, dishes "marchados" to a kitchen, several bars (barra,
sala, terraza) sharing one kitchen, regulars on a "cuenta de barra". What the
products were checked against, 2026-12-01: Toast's prep stations and item
routing rules by service area (doc.toasttab.com, "Routing with prep stations",
"Using item routing rules"); Qamarero's print routes by category and zone
(intercom.help/qamarero, "Configurar rutas de impresion"); Lightspeed's bar
tabs and direct-sale mode, Square's open tabs (their bar POS pages). Agora,
Revo XEF, Last.app, Cuiner, Glop, ICG and Camarero10 publish no documentation
of these settings that could be read; their columns are left out rather than
guessed. Settings: the Settings page, Service steps and Stations.

| Feature | Products | Polaris |
| --- | --- | --- |
| Drinks and counter tapas served by whoever takes the order, no ticket | Ls | done: route "Served directly" on a category, overridable per product; the line is served the moment it is sent, never on a screen or printer, its stock still taken; a takeaway of only such lines is ready at once |
| Stations per venue (kitchen, bar, others) with their printers and screens | To | done: a venue's stations with a stable key, kitchen / bar / other; the kitchen screen, pass labels and printers list them by name |
| Rooms mapped to stations (each room its own bar, one shared kitchen, a terrace kitchen) | To Qa | done: a station serves some rooms (none: all); a line goes to the first station of its route's kind serving the room of its table; a room no station lists still gets its dishes made by the first one |
| Service steps on or off per venue (preparation, pass, table cleaning) | - | done: preparation off serves everything directly (a pub with no kitchen), pass off makes a station's bump served, cleaning off frees a paid table at once; kitchen and pass screens say when their step is off |
| Preparation by printed ticket only, no kitchen screen (per venue, or per station: the bar prints while the kitchen uses its screen) | To Sq | done: Preparation is Kitchen screen, Print the ticket only or No kitchen; a print-only line still routes and prints at its station's printer, is served as it is sent (no screen, no pass, never marked ready), and the check pays with nobody bumping it; a print-only station with no printer, or one that is offline, is said to the waiter at Send with Print again; the kitchen and pass screens say orders only print, with the link to change it for a manager. Checked 2026-12-02 against Toast's "KDS workflow with a single expediter KDS device and prep station printers" (prep stations on printers, tracking only at the expo screen) and Square's "Configure printer profile for kitchen routing" (station printers by category, no KDS needed). Agora, Revo XEF and Last.app: no readable documentation found |
| Bar tabs by name or place at the counter | Ls Sq | done: Bar tab on the floor opens a check by name or one tap on a free "Bar N"; open tabs listed on the floor; rounds, split, pay and walk-out as at a table; Move puts it on a table |
| Per-variant routing (a size or option to another station) | To | done: an option can name the station that makes it; it goes there as a free line of its own tied to the dish (fires, seats and voids with it). See [hospitality-menus-and-extras.md](hospitality-menus-and-extras.md); tested (`menus-extras`, `modifiers-extras`) |
| Reusable modifier groups shared by many products | Sq To Ls | done: shared groups in Settings > Menus and extras, picked as chips in the product dialog; tested (`menus-extras`, `shared-option-recipes`) |
| Print the X report, reprint a past Z | - | done (2026-12-04): Print X report on the till (a manager; closes nothing, leaves the expected cash off so the count stays blind, lists the checks still open); Past Z reports lists closed shifts newest first, a page of 30 at a time, each printed again marked as a copy; tested (`x-and-past-z`, `past-z-reports`, `shift-ticket`) |

## Payments and cash

| Feature | Products | Polaris |
| --- | --- | --- |
| Discounts: line / order, percent / amount, reasons | all | done (order and line, percent or amount, with a reason) |
| Discounts gated by permission | Sq To Ls Rv Ag Od TB | done (caps per role, a senior's PIN above them) |
| Split bill (by item, equal parts) | Sq To Ls Rv Ag Od TB Su | done (by item, remembering what is paid; equal parts; whole bill) |
| Cash, card, mixed payments, change due | all | done (M3: quick notes, change, partial payments) |
| Tips | Sq To Ls TB Su | done (suggested percents per venue or a typed amount at payment; per person and pooled on the X/Z) |
| Card terminal integration | Sq To Ls Rv Su | deferred (owner, 2026-12-04; see Roadmap): the terminal is a separate device and the amount is recorded as card |
| Shift open with float, close with count | Sq Ls Rv Ag Lo Od Gl Ht uC Ch | done (M3) |
| Cash in / out with reason | Ls Rv Ag Lo Od Gl uC Ch | done (M3) |
| Blind count | Ls Rv Ag Gl | done (M3: expected shown only after the count) |
| X and Z reports | Rv Ag Gl Ht uC Ch Fl | done (M3/M4: X live, Z numbered per venue; printing via the printer layer) |
| Shift handover between staff | Rv Ag Gl Ht | done (M3: open orders carry to the next shift) |
| Bizum and the venue's own tenders | Rv Ag Gl Ht | done (Bizum and custom tenders per venue, in the X/Z) |
| Cash drawer kick | all | done (on a cash payment, change, cash refund and cash in/out sent at once; a No sale button with its reason in the log) |
| Gift cards: sell, partial redemption, balance, top up | Sq To Ls Rv Ag | done (2026-12-02: stored value sold at the till or in Settings, paid in as many goes as it takes, topped up; balance and history per card; a refund goes back onto the card; sales and top-ups on the X/Z apart from sales) |
| Vouchers / promo codes with rules | Sq To Ls Rv Ag | done (2026-12-02: percent, amount, free items, 2x1/3x2; only or all-but some categories (drinks apart); minimum spend; days and hours; kind of order; guests it covers; max discount; one use, several or unlimited; dates; venues; issued one or a campaign at a time; applied on top of the promotions engine to the lines no promotion took) |
| Unique codes, printed (thermal + PDF) with QR | Sq To Rv | done (16 characters, no look-alikes, a check character that catches every single typo; 73 bits from a cryptographic source; only a hash stored; printed on the till printer with a QR the scanner reads, or as a page to print or save as PDF) |
| Redeem by scan or typing, with the reason it is refused | Sq To Ls | done (typo, unknown, void, other venue, not yet, expired, used, empty, in use on another check, not enough, wrong kind, day/time, kind of order, minimum spend, guests, nothing qualifies) |
| Void and reissue, audit trail | Sq To | done (a new code moves the balance and voids the old one; append-only moves per card plus the audit log) |
| Gift card liability report | Sq To | done (owed on live cards, expired with money, sold and spent over 30 days) |
| Offline redemption without double spend | To | done (2026-12-04 review): reading a card for a check holds that money or use for 4 hours, so a payment queued offline finds it on arrival; the database refuses a balance below zero; a payment that no longer fits is refused on arrival and the check stays open owing it. Limit by design: a device cannot redeem a card it never read online, since a balance it never saw is one it would have to guess, which is the double spend this row rules out |

## Fiscal (Spain)

| Feature | Products | Polaris |
| --- | --- | --- |
| Simplified invoice numbering, unbroken series per year | Rv Ag La Gl Ht | done (M3: per venue and year, counter in the closing transaction) |
| Full invoice to a company on request | Rv Ag La Gl Ht | done (a full invoice replacing the simplified ticket, its own unbroken series per venue and year, one per check; money given back after it gets a rectifying invoice of its own series; NIF/NIE/CIF checked; printed on the till and as an A4 page; the book of invoices issued exported to Excel/CSV) |
| Verifactu (chained hash + QR, AEAT submission) | Rv Ag La Gl Ht | deferred (owner, 2026-12-04; see Roadmap): tickets are not Verifactu records yet, and nothing here signs invoices or claims to |
| TicketBAI (Basque Country) | Rv Ag Gl | deferred with Verifactu (see Roadmap) |
| Gift cards as multi-purpose vouchers | Rv Ag | done (2026-12-02: selling a gift card is not a sale - no VAT, no ticket number, no invoice record; the check it pays is invoiced as always, and a discount voucher lowers that check's price. Follows EU Directive 2016/1065 as read by the AEAT draft resolution on vouchers; confirm with the venue's tax adviser, and once Verifactu lands a gift card sale must stay out of its records) |

## Offline

| Feature | Products | Polaris |
| --- | --- | --- |
| Works with no internet on the local network | Rv Ag Gl Ht uC Fl Ch Lo | done (M1: served by the venue's own Polaris; no external call in the path) |
| Device keeps taking orders when it loses the LAN | Sq To Ls Lo | done (M4: IndexedDB queue, replay with device-made ids) |

## Degraded modes

The venue keeps serving through every failure below. Each screen shows a
banner while something is degraded ("Sin conexion: N pendientes" with the
server away, "Enviando N" while the queue drains) and clears it once all is
live. Recovery is automatic: the queue on each device replays in order on
the `online` event, when the screen is shown again and every 15 seconds, and
every write carries ids made on the device, stored once by the database, so a
replay changes nothing twice. Tests: `apps/web/test/hospitality/model/degraded-modes.test.ts`
and `offline-replay.test.ts`.

| Failure | What keeps working | What does not, until it is back | Recovery |
| --- | --- | --- | --- |
| Polaris update or restart | Every screen stays up; orders, rounds, kitchen marks, payments and cash movements are kept on the device (IndexedDB, survives the reload the update causes) | Nothing new from other devices reaches the screen | Queue replays in order; a request applied before the answer was lost is a no-op |
| Server down for minutes | Same as a restart: waiters keep taking orders, the kitchen keeps the tickets it last showed (kept across a reload) and marks them, the till takes cash and records cash in/out, and says a payment is saved on the device | New orders from other devices do not reach the kitchen; card terminals that need the server; a ticket number for a payment taken offline (given when it lands) | Same as a restart |
| Internet down | Everything: devices talk to the venue's own Polaris on the LAN and no Hospitality screen or action calls anything outside it | Nothing in Hospitality | Nothing to do |
| Printer down | Orders and payments are unaffected; printing is a job of its own | Paper tickets for that printer | Print jobs are deduplicated by job id, so a retry never prints twice; a station can have a backup printer |
| One device dead | Every other device; what it had already sent is on the server | The work still queued on that device | Its queue is in its own storage and replays, once, when it is back; nothing else waits on it |

## Stock, staff, customers

| Feature | Products | Polaris |
| --- | --- | --- |
| Stock with recipes (escandallos), low-stock alerts | Ls Rv Ag Lo Od Gl uC | done (items with units and conversions, recipes per product and option with cost and margin, an append-only ledger taken on Send or on close, waste on remakes, one alert per crossing, optional automatic sold-out, count sheets on a phone with the camera scanner, stock report) |
| Suppliers and purchase orders | Ls Rv Ag Lo Od Gl uC | done (drafts suggested to par per supplier; draft / sent / partial / received / canceled; receiving at weighted-average cost; print, CSV, copy or the device's mail app) |
| Staff roles and permissions | all | done (M1: `hospitality.use`, `hospitality.manage` in Capabilities); staff profiles without accounts done (shared device modes below) |
| Staff clock-in | Sq To Ls Rv Ag Lo TB | done (Clock tab on the dashboard and every staff device; PIN or an NFC tag; breaks; offline at the device's time; append-only with managers' corrections; monthly report with overtime, Excel/CSV and a printable signed sheet) |
| Customer accounts / loyalty | Sq To Ls Rv La Lo Od TB | done (customers found at the till by name, phone or card; points per euro or a stamp card per venue group, off by default; rewards through the check's discount, taken back on refunds; dated marketing consent, export of consenting customers, erase that keeps the sales; a card page with QR) |
| Sales reports by product / waiter / hour | all | done (hour, day, waiter, table, area, product, category, method and channel; one venue or all of them; Excel/CSV) |

## Ease of use

| Feature | Products | Polaris |
| --- | --- | --- |
| First-run setup with a sample menu and floor | Sq Lo TB | done (M1: sample menu, venue and 8 tables in one tap) |
| Big touch targets, colour-coded, few words | all | done (M1: standard and simple view, one flag, remembered per device) |

## Owner additions (2026-11-28)

| Feature | Products | Polaris |
| --- | --- | --- |
| Multi-venue: own floor, devices, staff, printers, cash; shared menu with per-venue price and availability; reports across venues | Ls Rv Ag La Od | done (every table venue-scoped, per-venue price/availability, "All your venues" in the reports read on each venue's zone and business day and never summed across currencies) |
| Sold out ("86") in one tap from any device, live | Sq To Ls Rv La | done (M1, per venue) |
| Availability by day/time, per channel, stock-driven sold out | To Ls Rv La | done (days and hours per product; dine-in, takeaway and delivery; sold out by stock when the venue turns it on) |
| Device linking by QR and short code (reusing Polaris device sign-in), revocable per-device tokens, last seen | Sq To Ls Rv | done (the device shows a QR that opens Devices with its code filled in; roles, revocation, last seen) |
| Staff profiles without a Polaris account; shared device modes none (default), tap, tap + PIN, shift | Sq To Ls Rv Ag | done (staff in the venue settings, PIN optional; the device names who is serving, asks again after each Send in tap and PIN modes, keeps the person for a shift) |
| Three layouts: handheld portrait, tablet landscape, desktop management | Sq To Ls Rv | done |
| Promotions: 2x1, combos, % or fixed off, happy hour, promo codes, dates, stacking, roles | To Ls Rv Ag La | done |
| Tips: per venue, suggested %, on ticket and payment, split among staff, in cash close | Sq To Ls TB Su | done (a pool per venue: not pooled by default, equal, by hours or by role points, split to the cent and kept with the close) |
| Service charge, terrace surcharge, minimum spend, rounding, per-venue receipt texts | To Ls Rv Ag | done (minimum spend shown, not enforced) |
| Kiosk / QR self-order, menu translations | Sq To Ls Rv La Od | done |
| Reservations, waiting list | Sq To Ls Rv TB | done |
| Stock, recipes (escandallos), low-stock alerts, suppliers, purchase orders | Ls Rv Ag Lo Od Gl uC | done |
| Clock-in, customer accounts, loyalty, delivery/takeaway, menu of the day | various | done |

## Numier ecosystem (target customer's current system)

The owner's first customer runs Numier (Sevilla) and finds it hard to set up,
unreliable on the handhelds, slow to add products to, and impossible to use
without a training course. Everything below has to exist here and be doable
with no training: guided first steps, working defaults, undo. Features only, as
Numier describes them publicly; nothing of its code or wording is used.

| Numier module | What a venue uses it for | Polaris |
| --- | --- | --- |
| TPV | The main till: tables, orders, payments, cash | done (M1-M4: menu, floor, orders, kitchen, payments, till X/Z, offline queue) |
| PDA | An Android order taker with payment on it | done: installable, linked by QR or code, works through a server outage; card payment on the handheld depends on the terminal integration below |
| COCINA | Kitchen monitor: touch, pass control, pending dishes | done: kitchen display (bump/recall per line, timers, color by age), station display on a linked TV, pass screen, pending dishes and prep times, station messages, new-ticket sound (P2) |
| ONLINE | Managing every venue from anywhere | done: the venue's own Polaris reached through Polaris's remote access, relay and domains, with no router configuration by the owner; reports across venues |
| KIOSCO | Self-service kiosk paying by card | done for ordering: a counter kiosk takes the order and gives the number to pay with at the till. Paying on the kiosk itself is deferred with the card terminals (see Roadmap) |
| CARTA DIGITAL | QR menu for customers with live availability | done: `/hospitality-link/m/<link>`, off until a manager turns it on; pictures, prices, the 14 allergens with a filter, translations, sold out refreshed every 20 s; printable QR and a link that can be changed |
| PEDIDOS | Order and pay at the table from the customer's phone; delivery and take away | done for ordering: from the table's QR, delivery and takeaway. Paying online is deferred (see Roadmap) |
| INVENTARIO | Phone as an inventory scanner: barcode by camera, counts | done: count sheets on a phone with the camera scanner where the browser has one, variance and its cost |
| FACTURA QR | QR on the ticket so the customer issues their own full invoice | done: the receipt page asks for the customer's details and issues the invoice at once, until the end of the following month by default (per venue: 7, 15, 30, 90 days or off) |
| CONTROL HORARIO | Staff time clock, NFC with a PIN fallback; Spain's registro de jornada | done: PIN everywhere, Web NFC on Android Chrome; kept four years by the database itself |
| CASH | Cash machines (CashGuard, Cashlogy) | roadmap (researched 2026-12-04): neither publishes an integration protocol; see Roadmap |
| API | Integrations with other systems | done: a versioned REST API at `/api/hospitality/v1` (venues, menu, sold out and prices, orders, the invoice book, sales, stock items and movements, reservations, consenting customers) with Polaris API keys and the scope of the matching screen; cursor pages with caps, per-key limits, idempotent writes; documented in `docs/developers/hospitality-api.md`. Any accounting, booking or stock tool can connect through it; no product-specific connector ships |
| Verifactu | Signed, chained invoice records sent to the tax agency; required to sell in Spain from 2027 | deferred (owner, 2026-12-04; see Roadmap). Nothing here signs invoices or claims to |
| Card terminals: Redsys, Dojo | Card payment sent to the terminal, result back on the order | deferred (owner, 2026-12-04; see Roadmap) |
| CoverManager | Reservations | reservations and a public booking page done; bookings can be pushed through the REST API. A CoverManager connector is on the roadmap: no public API reference (see Roadmap) |
| Gstock | Stock and purchasing | stock and purchasing done, readable and writable through the REST API. A Gstock connector is on the roadmap: no public API reference (see Roadmap) |

## Roadmap (later)

Not in the app, each for the reason given. Nothing on a screen claims any of them.

| Item | Status | Why it waits |
| --- | --- | --- |
| Verifactu (signed, chained records sent to the AEAT) and TicketBAI | deferred (owner, 2026-12-04) | After Hospitality and Finance are at 100%. Required to sell in Spain from 2027; the series and numbering it builds on are done |
| Integrated card terminals (Redsys, Dojo, SumUp, Stripe Terminal), card payment on the PDA | deferred (owner, 2026-12-04) | Later: bars rarely use Stripe-like terminals. Today the amount is typed on the till and the terminal runs on its own, as most Spanish bars work |
| Card payment on the self-service kiosk | deferred with the terminals | Needs the terminal integration above |
| Online payment of table and takeaway orders | deferred (owner, 2026-12-04) | Needs a payment provider; ordering itself is done and paid at the till |
| Cash machines (CashGuard, Cashlogy) | roadmap, no public protocol | Searched 2026-12-04: neither Azkoyen (Cashlogy) nor CashGuard publishes an integration protocol or SDK. The integrations found go through a licensed gateway installed on a Windows PC (a third-party Odoo module for Cashlogy) or through API credentials handed out by the machine's installer (ROLLER), and Golfmanager asks for a signed authorization first. Needs the manufacturer's documentation under agreement and a machine to test against |
| CoverManager connector | roadmap, no public API reference | API access is given by CoverManager support on request; no official reference is published. Bookings already enter Polaris through its REST API and the public booking page |
| Gstock connector | roadmap, no public API reference | Gstock issues a client id and secret per restaurant through the POS distributor; no public reference is published. Stock and purchasing are readable and writable through Polaris's REST API |
| Hospitality tables in their own schema (`app_hospitality`) | roadmap, needs a data-layer rewrite | The apps that keep their own schema (Finance) reach it with raw SQL through the host's app database, and an app migration may not name another schema, so it cannot carry rows out of `public`. Hospitality's 56 tables are read and written through the core Prisma client in about 515 places, and the core schema must stay SQLite-portable, which rules out Prisma's multi-schema mode. Moving them is a rewrite of the app's data layer plus a core migration that copies the rows, to be done on its own branch |
