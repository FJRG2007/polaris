/**
 * Venues linked from another installed app through the `venue-ledger/1` feed
 * (declared in both manifests; core names neither app). A link books one
 * venue to one cost center and one account on a business shelf: each day's
 * sales as income, each month's refunds as an expense, each received purchase
 * as an expense to its supplier, and every purchase line as a supplier price.
 *
 * A first link reads the last 13 months back; later syncs read every month
 * after the last one that came back complete, so a month still running is
 * read again until it is over. Everything booked carries the feed's own key
 * (`external_key`), so reading a month twice changes what it booked instead of
 * adding it again - a sync that dies halfway is simply run again.
 *
 * Server-only.
 */

import { recordPrice } from "./prices";
import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import * as ledger from "../model/venue-ledger";
import type { VenueLinkView, VenueMetricsView, VenueProviderView } from "../model/views";

const CONSUMER = "finance";
/** How long a link's figures are taken as current before opening the screen reads them again. */
const FRESH_MS = 15 * 60 * 1000;

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof financeDb>>["transaction"]>[0]>[0];

async function read<T>(actor: FinanceActor, provider: string, input: Record<string, unknown>, schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }): Promise<T> {
    const answer = await host.appFeeds.read(CONSUMER, provider, ledger.VENUE_LEDGER, actor.user.id, input);
    if (answer.refused) throw new FinanceRefusal("venues.providerRefused", { reason: answer.refused });
    const parsed = schema.safeParse(answer.output);
    if (!parsed.success) {
        console.error(`finance: ${provider} answered ${ledger.VENUE_LEDGER} off the contract`);
        throw new FinanceRefusal("venues.offContract");
    }
    return parsed.data;
}

/** The apps that can link a venue here, each with the venues the reader may link; empty off a business shelf. */
export async function venueProviders(actor: FinanceActor): Promise<VenueProviderView[]> {
    if (!actor.shelf.orgId || !actor.can.manage) return [];
    const providers = await host.appFeeds.providers(CONSUMER, ledger.VENUE_LEDGER, actor.user.id);
    return Promise.all(
        providers.map(async (provider) => {
            try {
                const { venues } = await read(actor, provider.app, { op: "venues" }, ledger.venuesAnswer);
                return { app: provider.app, appName: provider.appName, venues: venues.map((venue) => ({ id: venue.id, name: venue.name, currency: venue.currency })), error: null };
            } catch (caught) {
                return { app: provider.app, appName: provider.appName, venues: [], error: caught instanceof FinanceRefusal ? caught.key : "venues.offContract" };
            }
        })
    );
}

interface LinkRow {
    id: string;
    provider: string;
    venue_id: string;
    venue_name: string;
    currency: string;
    cost_center_id: string | null;
    cost_center: string | null;
    account_id: string | null;
    account: string | null;
    synced_through: string;
    last_sync_at: Date | null;
    last_error: string;
}

const LINK_SELECT = `
    SELECT l.id::text AS id, l.provider, l.venue_id, l.venue_name, l.currency, l.cost_center_id::text AS cost_center_id, c.name AS cost_center,
           l.account_id::text AS account_id, a.name AS account, l.synced_through, l.last_sync_at, l.last_error
      FROM venue_link l
      LEFT JOIN cost_center c ON c.id = l.cost_center_id
      LEFT JOIN account a ON a.id = l.account_id`;

function linkView(row: LinkRow): VenueLinkView {
    return {
        id: row.id,
        provider: row.provider,
        venueId: row.venue_id,
        venueName: row.venue_name,
        currency: row.currency,
        costCenterId: row.cost_center_id,
        costCenterName: row.cost_center,
        accountId: row.account_id,
        accountName: row.account,
        syncedThrough: row.synced_through,
        lastSyncAt: row.last_sync_at ? new Date(row.last_sync_at).toISOString() : null,
        lastError: row.last_error
    };
}

export async function listVenueLinks(actor: FinanceActor): Promise<VenueLinkView[]> {
    const db = await financeDb();
    const rows = await db.query<LinkRow>(`${LINK_SELECT} WHERE l.shelf_key = $1 ORDER BY lower(l.venue_name) LIMIT 200`, actor.shelf.key);
    return rows.map(linkView);
}

/**
 * Links a venue the reader may read in its app: to a cost center (an existing
 * one, or a new one named after the venue) and an account (likewise, a cash
 * account in the venue's currency). Linking the same venue twice is refused.
 */
export async function linkVenue(actor: FinanceActor, input: { provider: string; venueId: string; costCenterId: string | null; accountId: string | null }): Promise<string> {
    if (!actor.shelf.orgId) throw new FinanceRefusal("venues.businessOnly");
    const providers = await venueProviders(actor);
    const venue = providers.find((one) => one.app === input.provider)?.venues.find((one) => one.id === input.venueId);
    if (!venue) throw new FinanceRefusal("venues.venueGone");
    const db = await financeDb();
    try {
        return await db.transaction(async (tx) => {
            const own = async (table: "cost_center" | "account", id: string | null) => {
                if (!id) return null;
                const [row] = await tx.query<{ id: string }>(`SELECT id::text AS id FROM ${table} WHERE id = $1::uuid AND shelf_key = $2`, id, actor.shelf.key);
                if (!row) throw new FinanceRefusal("errors.notFound");
                return row.id;
            };
            const costCenterId =
                (await own("cost_center", input.costCenterId)) ??
                (
                    await tx.query<{ id: string }>(
                        `INSERT INTO cost_center (shelf_key, name, code) VALUES ($1, $2, '')
                         ON CONFLICT DO NOTHING RETURNING id::text AS id`,
                        actor.shelf.key,
                        venue.name.slice(0, 120)
                    )
                )[0]?.id ??
                (await tx.query<{ id: string }>("SELECT id::text AS id FROM cost_center WHERE shelf_key = $1 AND lower(name) = lower($2) LIMIT 1", actor.shelf.key, venue.name))[0]?.id ??
                null;
            const accountId =
                (await own("account", input.accountId)) ??
                (
                    await tx.query<{ id: string }>(
                        `INSERT INTO account (shelf_key, name, kind, currency) VALUES ($1, $2, 'cash', $3)
                         ON CONFLICT DO NOTHING RETURNING id::text AS id`,
                        actor.shelf.key,
                        venue.name.slice(0, 120),
                        venue.currency
                    )
                )[0]?.id ??
                (await tx.query<{ id: string }>("SELECT id::text AS id FROM account WHERE shelf_key = $1 AND lower(name) = lower($2) LIMIT 1", actor.shelf.key, venue.name))[0]?.id ??
                null;
            const [row] = await tx.query<{ id: string }>(
                `INSERT INTO venue_link (shelf_key, provider, venue_id, venue_name, currency, cost_center_id, account_id, linked_by)
                 VALUES ($1, $2, $3, $4, $5, $6::uuid, $7::uuid, $8::uuid) RETURNING id::text AS id`,
                actor.shelf.key,
                input.provider,
                venue.id,
                venue.name,
                venue.currency,
                costCenterId,
                accountId,
                actor.user.id
            );
            return row!.id;
        });
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("venues.alreadyLinked");
        throw caught;
    }
}

/** Unlinks a venue. What it booked stays, as any movement does; its figures go with the link. */
export async function unlinkVenue(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("DELETE FROM venue_link WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

async function bookMovement(
    tx: Tx,
    actor: FinanceActor,
    link: LinkRow,
    key: string,
    movement: { type: "income" | "expense"; amountCents: number; date: string; concept: string; contactId: string | null }
): Promise<void> {
    if (movement.amountCents <= 0) {
        await tx.execute("DELETE FROM movement WHERE shelf_key = $1 AND external_key = $2", actor.shelf.key, key);
        return;
    }
    await tx.execute(
        `INSERT INTO movement (shelf_key, account_id, cost_center_id, type, amount_cents, currency, date, concept, contact_id, source, external_key, created_by)
         VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7::date, $8, $9::uuid, 'feed', $10, $11::uuid)
         ON CONFLICT (shelf_key, external_key) WHERE external_key IS NOT NULL
         DO UPDATE SET amount_cents = EXCLUDED.amount_cents, date = EXCLUDED.date, concept = EXCLUDED.concept,
                       contact_id = COALESCE(movement.contact_id, EXCLUDED.contact_id), updated_at = now()`,
        actor.shelf.key,
        link.account_id,
        link.cost_center_id,
        movement.type,
        movement.amountCents,
        link.currency,
        movement.date,
        movement.concept.slice(0, 300),
        movement.contactId,
        key,
        actor.user.id
    );
}

/** Stores one month the feed answered: its figures, its days and what it books. */
async function storeMonth(actor: FinanceActor, link: LinkRow, month: ledger.MonthAnswer, words: { sales: (day: string) => string; refunds: (month: string) => string; purchase: (number: number) => string }): Promise<void> {
    const db = await financeDb();
    const base = `venue:${link.id}`;
    // Every line's price first: each finds (or makes) its supplier, which the purchase is booked to.
    const supplierOf = new Map<string, string | null>();
    for (const order of month.purchases) {
        for (const line of order.lines) {
            if (!(line.quantity > 0) || !line.name) continue;
            const recorded = await recordPrice(
                actor,
                {
                    supplierName: order.supplier.name,
                    supplierTaxId: order.supplier.taxId.replace(/[\s.\-/]/g, "").toUpperCase(),
                    description: line.name,
                    code: line.code,
                    date: (order.receivedAt ?? `${month.month}-01`).slice(0, 10),
                    currency: link.currency,
                    quantity: line.quantity,
                    unit: line.unit,
                    packSize: "",
                    lineCents: ledger.lineCents(line),
                    discountCents: 0,
                    vatBps: 0,
                    includesVat: false,
                    depositCents: 0,
                    shippingCents: 0
                },
                "feed",
                `${base}:line:${line.id}`
            ).catch((caught: unknown) => {
                if (caught instanceof FinanceRefusal) return null;
                throw caught;
            });
            if (recorded?.contactId && !supplierOf.has(order.id)) supplierOf.set(order.id, recorded.contactId);
        }
    }
    const purchasesCents = month.purchases.reduce((sum, order) => sum + order.lines.reduce((lines, line) => lines + ledger.lineCents(line), 0), 0);
    await db.transaction(async (tx) => {
        for (const entry of month.days) {
            await tx.execute(
                `INSERT INTO venue_day (link_id, day, sales_cents, orders, covers) VALUES ($1::uuid, $2::date, $3, $4, $5)
                 ON CONFLICT (link_id, day) DO UPDATE SET sales_cents = EXCLUDED.sales_cents, orders = EXCLUDED.orders, covers = EXCLUDED.covers`,
                link.id,
                entry.day,
                entry.sales,
                entry.orders,
                entry.covers
            );
            await bookMovement(tx, actor, link, `${base}:sales:${entry.day}`, { type: "income", amountCents: entry.sales, date: entry.day, concept: `${link.venue_name} - ${words.sales(entry.day)}`, contactId: null });
        }
        await bookMovement(tx, actor, link, `${base}:refunds:${month.month}`, { type: "expense", amountCents: month.totals.refunds, date: `${month.month}-01`, concept: `${link.venue_name} - ${words.refunds(month.month)}`, contactId: null });
        for (const order of month.purchases) {
            const amount = order.lines.reduce((sum, line) => sum + ledger.lineCents(line), 0);
            await bookMovement(tx, actor, link, `${base}:purchase:${order.id}`, {
                type: "expense",
                amountCents: amount,
                date: (order.receivedAt ?? `${month.month}-01`).slice(0, 10),
                concept: `${words.purchase(order.number)} - ${order.supplier.name}`,
                contactId: supplierOf.get(order.id) ?? null
            });
        }
        await tx.execute(
            `INSERT INTO venue_month (link_id, month, complete, gross_cents, sales_cents, discounts_cents, tips_cents, refunds_cents, purchases_cents, orders, covers, categories, suppliers, updated_at)
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, now())
             ON CONFLICT (link_id, month) DO UPDATE SET complete = EXCLUDED.complete, gross_cents = EXCLUDED.gross_cents, sales_cents = EXCLUDED.sales_cents,
                 discounts_cents = EXCLUDED.discounts_cents, tips_cents = EXCLUDED.tips_cents, refunds_cents = EXCLUDED.refunds_cents,
                 purchases_cents = EXCLUDED.purchases_cents, orders = EXCLUDED.orders, covers = EXCLUDED.covers,
                 categories = EXCLUDED.categories, suppliers = EXCLUDED.suppliers, updated_at = now()`,
            link.id,
            month.month,
            month.complete,
            month.totals.gross,
            month.totals.sales,
            month.totals.discounts,
            month.totals.tips,
            month.totals.refunds,
            purchasesCents,
            month.totals.orders,
            month.totals.covers,
            JSON.stringify(month.categories.map((category) => ({ name: category.name, cents: category.gross }))),
            JSON.stringify(ledger.purchasesBySupplier(month.purchases).map((supplier) => ({ name: supplier.name, cents: supplier.cents })))
        );
    });
}

/**
 * Reads every month a link still needs from its app and stores it. Stops at
 * the first month that fails, keeping what came before, and says why on the
 * link; the next sync starts from there.
 */
export async function syncVenue(actor: FinanceActor, linkId: string, words: Parameters<typeof storeMonth>[3], now = new Date()): Promise<{ months: number }> {
    const db = await financeDb();
    const [link] = await db.query<LinkRow>(`${LINK_SELECT} WHERE l.id = $1::uuid AND l.shelf_key = $2`, linkId, actor.shelf.key);
    if (!link) throw new FinanceRefusal("errors.notFound");
    const current = now.toISOString().slice(0, 7);
    let syncedThrough = link.synced_through;
    let months = 0;
    try {
        for (const month of ledger.monthsToSync(link.synced_through, current)) {
            const answer = await read(actor, link.provider, { op: "month", venueId: link.venue_id, month }, ledger.monthAnswer);
            await storeMonth(actor, link, answer, words);
            months += 1;
            // Months are read oldest first and the first running one ends the run, so every month before it is complete.
            if (answer.complete) syncedThrough = month;
            if (!answer.complete) break;
        }
        await db.execute("UPDATE venue_link SET synced_through = $2, last_sync_at = now(), last_error = '' WHERE id = $1::uuid", linkId, syncedThrough);
    } catch (caught) {
        const reason = caught instanceof FinanceRefusal ? caught.key : "venues.syncFailed";
        if (!(caught instanceof FinanceRefusal)) console.error("finance: a venue sync failed:", caught);
        await db.execute("UPDATE venue_link SET synced_through = $2, last_sync_at = now(), last_error = $3 WHERE id = $1::uuid", linkId, syncedThrough, reason);
        if (caught instanceof FinanceRefusal) throw caught;
        throw new FinanceRefusal("venues.syncFailed");
    }
    return { months };
}

/** Syncs every link on the shelf not read in the last 15 minutes; one failing never stops the others. */
export async function syncStaleVenues(actor: FinanceActor, words: Parameters<typeof storeMonth>[3]): Promise<number> {
    const links = await listVenueLinks(actor);
    const stale = links.filter((link) => !link.lastSyncAt || Date.now() - Date.parse(link.lastSyncAt) > FRESH_MS);
    const results = await Promise.allSettled(stale.map((link) => syncVenue(actor, link.id, words)));
    return results.filter((result) => result.status === "fulfilled").length;
}

/** A linked venue's figures for `from`..`to` (months), with its days and the price alerts its purchases raised. */
export async function readVenueMetrics(actor: FinanceActor, linkId: string, from: string, to: string): Promise<VenueMetricsView> {
    const db = await financeDb();
    const [link] = await db.query<LinkRow>(`${LINK_SELECT} WHERE l.id = $1::uuid AND l.shelf_key = $2`, linkId, actor.shelf.key);
    if (!link) throw new FinanceRefusal("errors.notFound");
    const [months, days, alerts] = await Promise.all([
        db.query<{
            month: string;
            sales_cents: unknown;
            purchases_cents: unknown;
            tips_cents: unknown;
            refunds_cents: unknown;
            discounts_cents: unknown;
            orders: number;
            covers: number;
            categories: { name: string; cents: number }[];
            suppliers: { name: string; cents: number }[];
        }>(
            `SELECT month, sales_cents, purchases_cents, tips_cents, refunds_cents, discounts_cents, orders, covers, categories, suppliers
               FROM venue_month WHERE link_id = $1::uuid AND month BETWEEN $2 AND $3 ORDER BY month`,
            linkId,
            from,
            to
        ),
        db.query<{ day: unknown; sales_cents: unknown }>(
            "SELECT day, sales_cents FROM venue_day WHERE link_id = $1::uuid AND day BETWEEN $2::date AND ($3 || '-28')::date + interval '4 days' ORDER BY day LIMIT 800",
            linkId,
            `${from}-01`,
            to
        ),
        db.query<{ id: string; description: string; supplier_name: string; change_bps: number | null; status: string; observed_on: unknown }>(
            `SELECT id::text AS id, description, supplier_name, change_bps, status, observed_on FROM price_observation
              WHERE shelf_key = $1 AND external_key LIKE $2 AND status IN ('alert', 'review') AND observed_on BETWEEN $3::date AND ($4 || '-28')::date + interval '4 days'
              ORDER BY observed_on DESC LIMIT 50`,
            actor.shelf.key,
            `venue:${linkId}:line:%`,
            `${from}-01`,
            to
        )
    ]);
    const stored = months.map((row) => ({
        month: row.month,
        salesCents: cents(row.sales_cents),
        purchasesCents: cents(row.purchases_cents),
        tipsCents: cents(row.tips_cents),
        refundsCents: cents(row.refunds_cents),
        discountsCents: cents(row.discounts_cents),
        orders: row.orders,
        covers: row.covers,
        categories: row.categories ?? [],
        suppliers: row.suppliers ?? []
    }));
    const lastDay = (month: string) => ledger.shiftMonth(month, 1);
    return {
        link: linkView(link),
        currency: link.currency,
        metrics: ledger.venueMetrics(stored),
        months: stored.map((month) => ({ month: month.month, salesCents: month.salesCents, purchasesCents: month.purchasesCents })),
        days: days.map((row) => ({ day: day(row.day), salesCents: cents(row.sales_cents) })).filter((row) => row.day.slice(0, 7) >= from && row.day.slice(0, 7) < lastDay(to)),
        alerts: alerts.map((row) => ({ id: row.id, description: row.description, supplierName: row.supplier_name, changeBps: row.change_bps, status: row.status === "alert" ? "alert" : "review", date: day(row.observed_on) }))
    };
}
