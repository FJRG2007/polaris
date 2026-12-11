# Hospitality REST API

[Leer en español](hospitality-api.es.md) - [Back to the developer guide](README.md)

Hospitality (the point of sale) answers a small, versioned REST API so another
system - accounting, a booking engine, a stock or purchasing tool - can read
the menu, orders, invoices, stock, bookings and sales of a Polaris, and push
the few things such a system writes: a booking, a stock movement, a product
sold out, a price. Any integration can be built on it; Polaris does not ship
one for a particular product.

Everything is under `/api/hospitality/v1/` on your Polaris address, takes and
answers JSON, and is never cached (`cache-control: no-store`).

## Authentication

Use a Polaris API key, made under **Account > API keys**, sent as a bearer
token:

```sh
curl -H "Authorization: Bearer plk_..." https://polaris.example.com/api/hospitality/v1/venues
```

The key acts as the person who made it, with the same checks every Polaris
API key gets: the account's network rules and the key's own address and
client locks, and its scopes cut to what that person holds today (a manager
moved to waiter loses the manager scope on their keys at once). A key reaches
the venues its owner reaches on the screens, and nothing a screen would not
show them. Writes are made as that person, so they appear in the venue's
audit trail and on the screens live, exactly as if made there.

Two scopes, the same two permissions the app uses:

| Scope                | What the screens let it do                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `hospitality.use`    | Read the menu, the floor and its orders, run the host stand, sell a product out at one venue. |
| `hospitality.manage` | Change the menu and prices, read the reports, the invoice book, stock and customers.          |

Each endpoint needs the scope of the screen that does the same thing; a
manager integration usually needs both. A key without it answers 403.

## Endpoints

| Method and path             | Scope        | What it does                                                                                                                                                                                                                                       |
| --------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /venues`               | use          | The venues, in the menu's order.                                                                                                                                                                                                                   |
| `GET /menu?venueId=`        | use          | One venue's menu: categories, and products with that venue's price, availability, allergens, modifiers, schedule and translations. Without `venueId`, the first venue.                                                                             |
| `PATCH /products/{id}`      | use / manage | Sell a product out or back on (`available`) at one venue (`venueId`, use) or on the whole menu (manage); change its menu `price` (manage).                                                                                                         |
| `GET /orders`               | use          | Orders of any day, oldest change first. Filters: `venueId`, `status` (`open`, `billed`, `paid`, `void`, `walkout`), `from`/`to` (opened), `updatedSince`.                                                                                          |
| `GET /orders/{id}`          | use          | One order with its lines, totals and taxes, payments, refunds and invoices.                                                                                                                                                                        |
| `GET /invoices`             | manage       | Full and rectifying invoices, in the order they were issued, each one whole. Filters: `venueId`, `from`/`to` (issued).                                                                                                                             |
| `GET /invoices/{id}`        | manage       | One invoice.                                                                                                                                                                                                                                       |
| `GET /sales`                | manage       | The sales report of the reports screen: one venue (`venueId`) or every venue added up per currency (`all=true`), over business days (`from`/`to` as `YYYY-MM-DD`, or `preset`: `today`, `yesterday`, `last7`, `last30`, `thisMonth`, `lastMonth`). |
| `GET /stock/items?venueId=` | manage       | Stock items with what is on hand at that venue. Filters: `q`, `category`, `low=true`.                                                                                                                                                              |
| `POST /stock/movements`     | manage       | A purchase received, an adjustment or waste.                                                                                                                                                                                                       |
| `GET /reservations`         | use          | Bookings and waiting parties, oldest change first. Filters: `venueId`, `status`, `from`/`to` (booking time), `updatedSince`.                                                                                                                       |
| `POST /reservations`        | use          | A booking or a waiting party, as the host stand takes it.                                                                                                                                                                                          |
| `GET /customers?venueId=`   | manage       | The customers of the venue's group, by name. Filter: `q`.                                                                                                                                                                                          |

Times are ISO 8601 with an offset (`2026-11-30T20:00:00Z`). Money is integer
cents of the venue's currency; tax rates are basis points (`1000` = 10 %).
Stock quantities are base units: one unit, a gram or a milliliter.

## Lists and pages

Every list answers `{ "data": [...], "nextCursor": "..." }`. Pass `take` for
the page size and `cursor` with the `nextCursor` you were given for the next
page; `nextCursor` is `null` on the last one. A cursor is opaque: keep it as it
came.

| List                | Default `take` | Most `take` |
| ------------------- | -------------- | ----------- |
| venues, orders      | 50             | 200         |
| reservations        | 50             | 200         |
| menu products       | 200            | 500         |
| stock items         | 100            | 200         |
| invoices, customers | 50             | 100         |

A `take` above the most is refused with 400, never silently cut.

Orders and reservations come **oldest change first**. To keep a copy in step,
read with `updatedSince` set to the `updatedAt` of the last row you stored and
follow the cursors to the end: a row that changes while you read comes round
again at the end, never skipped. Invoices never change once issued, so their
order is the order they were issued in.

```sh
curl -H "Authorization: Bearer $POLARIS_KEY" \
  "https://polaris.example.com/api/hospitality/v1/orders?status=paid&updatedSince=2026-11-30T00:00:00Z&take=100"
```

## Writes

### A product sold out, or its price

```sh
curl -X PATCH -H "Authorization: Bearer $POLARIS_KEY" -H "content-type: application/json" \
  -d '{"venueId":"<venue id>","available":false}' \
  https://polaris.example.com/api/hospitality/v1/products/<product id>
```

`price` is the menu's price (venues that set their own keep theirs). Send
`expectedPrice` with the price you last read and the change is refused with 409
if someone changed it since. A price change goes on the menu's history like a
bulk change from the menu screen, where it can be undone.

### A stock movement

```sh
curl -X POST -H "Authorization: Bearer $POLARIS_KEY" -H "content-type: application/json" \
  -d '{"id":"<a uuid you make>","venueId":"<venue id>","itemId":"<item id>","kind":"purchase","quantity":6000,"unitCost":180}' \
  https://polaris.example.com/api/hospitality/v1/stock/movements
```

`kind` is `purchase` (positive; `unitCost` in cents per unit, kilogram or
liter moves the average cost), `adjustment` (positive or negative) or `waste`
(positive, `reason` required). The low-stock alert and sold-out-by-stock run
after it as they do for the stock screen.

### A booking

```sh
curl -X POST -H "Authorization: Bearer $POLARIS_KEY" -H "content-type: application/json" \
  -d '{"id":"<a uuid you make>","venueId":"<venue id>","kind":"booking","name":"Ana López","phone":"+34600112233","partySize":4,"at":"2026-12-24T20:30:00Z"}' \
  https://polaris.example.com/api/hospitality/v1/reservations
```

A waiting party is `"kind":"waitlist"` with `quotedMinutes` instead of `at`.
`tableId` is optional; a booking can send `roomId` instead, for a whole room
held for a private event (not on a waitlist, and not together with
`tableId`). Sending the same booking again with other values updates it while
it is still to come. A reservation read back carries `online: true` when the
guest made it on the venue's public booking page.

### Retries

Both POSTs are idempotent by the `id` you make (a UUID): sending it again
records nothing and answers 200 with `"created": false`; the first time answers
201 with `"created": true`. An `id` already used for another venue (or another
stock item) answers 409. Make the id when you create the record on your side
and keep it, so a retry after a timeout is safe.

## Customers and privacy

A customer's phone, email, visits, spend and loyalty balance are handed over
only when they gave their marketing consent - the same rule as the customers
export. Anyone else is their `id` and `name` with `"marketingConsent": false`,
enough to match an order to them. Notes and allergies never leave through the
API. An erased customer is not listed.

## Limits

Each key may make, per minute: 240 calls, of which 30 writes and 20 sales
reports. Past that it is answered 429 with `retry-after` in seconds. A body is
at most 64 KB.

## Errors

Every error is:

```json
{
  "error": {
    "code": "not_found",
    "message": "There is nothing here with that id."
  }
}
```

The message is in the key owner's language; branch on `code`:

| Status | `code`         | When                                                                                                      |
| ------ | -------------- | --------------------------------------------------------------------------------------------------------- |
| 400    | `invalid`      | A query or body field is wrong; the message names it.                                                     |
| 401    | `unauthorized` | No key, an unknown or revoked one, or one used from where its owner's rules do not allow.                 |
| 403    | `forbidden`    | The key does not carry the scope the endpoint needs.                                                      |
| 404    | `not_found`    | No such venue, order, product, invoice or stock item.                                                     |
| 409    | `conflict`     | It changed since you read it (a price, a closed booking), or the `id` is already used for something else. |
| 422    | `refused`      | The venue's rules refused it; the message says why.                                                       |
| 429    | `rate_limited` | Over the key's budget; wait `retry-after` seconds.                                                        |
| 500    | `failed`       | Something failed on the server; try again.                                                                |

## Versions

The version is in the path. Fields may be added to `v1`; none is renamed or
taken away, and a change that would break a caller comes as `v2` alongside it.

## For Polaris developers

The routes live in `dashboard/apps/hospitality/src/routes/api/hospitality/v1/`;
`lib/api.ts` is what every route shares (the key through
`host.apiKeyAuth.authenticateApiKey`, the scope, the budget, the error shape),
and `model/api.ts` the pure rules (pages, cursors, error codes, what of a
customer is handed over). A new endpoint calls the same lib function the
matching screen calls and asks the same permission; tests are in
`apps/web/test/hospitality/lib/api-routes.test.ts`.
