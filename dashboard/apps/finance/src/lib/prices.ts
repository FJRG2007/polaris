/**
 * Supplier unit prices on a shelf: every purchase line's price per kg, l or
 * unit, compared with the last one for the same supplier and article.
 *
 * A supplier is a contact, known first by its tax id and then by the names it
 * has been written as; an article is the supplier's, known by its code and
 * then by its name. What a line could not be matched to with confidence waits
 * for a person (`status = 'review'`) and never alerts; a confident rise above
 * the shelf's threshold is an alert, and the people who record its purchases
 * hear about it. The arithmetic and the matching are `model/unit-price.ts`.
 *
 * Server-only.
 */

import { financeTFor } from "./i18n";
import { own } from "./own-permission";
import { orgAbilities } from "./access";
import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import type { PricesView, PriceView } from "../model/views";
import { formatUnitPrice } from "../model/unit-price-format";
import type { PriceInput, PriceListInput } from "../model/schemas";
import * as pricing from "../model/unit-price";

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof financeDb>>["transaction"]>[0]>[0];
type Source = "manual" | "document" | "automation" | "feed";

export const PRICE_RISE_EVENT = "finance.price-rise";

const ACCENTED = "áàäâãéèëêíìïîóòöôõúùüûñç";
const PLAIN = "aaaaaeeeeiiiiooooouuuunc";

async function thresholdOf(tx: Tx, shelf: string): Promise<number> {
    const [row] = await tx.query<{ price_alert_bps: number | null }>("SELECT price_alert_bps FROM settings WHERE shelf_key = $1", shelf);
    return row?.price_alert_bps ?? pricing.DEFAULT_ALERT_BPS;
}

/** The contacts a document could be from: the same tax id, or a name sharing its longest word. */
async function supplierCandidates(tx: Tx, shelf: string, taxId: string, name: string): Promise<pricing.SupplierCandidate[]> {
    const tax = pricing.taxIdKey(taxId);
    const word = pricing.supplierKey(name).toLowerCase().split(" ").sort((a, b) => b.length - a.length)[0] ?? "";
    if (!tax && word.length < 2) return [];
    const rows = await tx.query<{ id: string; name: string; tax_id: string; aliases: string[] | null }>(
        `SELECT id::text AS id, name, tax_id, aliases
           FROM contact
          WHERE shelf_key = $1
            AND (($2 <> '' AND tax_id <> '' AND right(upper(regexp_replace(tax_id, '[^A-Za-z0-9]', '', 'g')), length($2)) = $2)
              OR ($3 <> '' AND (translate(lower(name), $4, $5) LIKE '%' || $3 || '%'
                OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE translate(lower(a), $4, $5) LIKE '%' || $3 || '%'))))
          ORDER BY lower(name)
          LIMIT 200`,
        shelf,
        tax,
        word.replace(/[%_\\]/g, (match) => `\\${match}`),
        ACCENTED,
        PLAIN
    );
    return rows.map((row) => ({ id: row.id, name: row.name, taxId: row.tax_id, aliases: row.aliases ?? [] }));
}

/** A supplier first seen on this document, as a contact; a taken name gets its tax id beside it. */
async function createSupplier(tx: Tx, shelf: string, name: string, taxId: string): Promise<string> {
    const base = name || taxId;
    for (const candidate of [base, `${base} (${taxId || "2"})`]) {
        const [row] = await tx.query<{ id: string }>(
            `INSERT INTO contact (shelf_key, name, tax_id, auto_created) VALUES ($1, $2, $3, true)
             ON CONFLICT (shelf_key, lower(name)) DO NOTHING RETURNING id::text AS id`,
            shelf,
            candidate.slice(0, 120),
            taxId
        );
        if (row) return row.id;
    }
    throw new FinanceRefusal("errors.duplicateName");
}

/** Teaches a confident supplier what this document called it: a new name as an alias, a missing tax id. */
async function learnSupplier(tx: Tx, shelf: string, contactId: string, name: string, taxId: string): Promise<void> {
    const [row] = await tx.query<{ name: string; tax_id: string; aliases: string[] | null }>(
        "SELECT name, tax_id, aliases FROM contact WHERE id = $1::uuid AND shelf_key = $2",
        contactId,
        shelf
    );
    if (!row) return;
    const known = [row.name, ...(row.aliases ?? [])].map(pricing.supplierKey);
    const alias = name && !known.includes(pricing.supplierKey(name)) ? name.slice(0, 160) : null;
    const tax = !row.tax_id && taxId ? taxId : null;
    if (!alias && !tax) return;
    await tx.execute(
        `UPDATE contact SET aliases = CASE WHEN $3::text IS NULL THEN aliases ELSE array_append(aliases, $3::text) END,
                            tax_id = COALESCE($4::text, tax_id), updated_at = now()
          WHERE id = $1::uuid AND shelf_key = $2`,
        contactId,
        shelf,
        alias,
        tax
    );
}

interface ArticleRow {
    id: string;
    article_key: string;
    code: string;
}

/** The supplier's article for this line's name and unit, made when it is new. */
async function ensureArticle(tx: Tx, shelf: string, contactId: string, description: string, code: string, unit: pricing.BaseUnit, keySuffix = ""): Promise<string> {
    const key = `${pricing.articleKey(description) || description.toLowerCase().slice(0, 120)}${keySuffix}`;
    const [row] = await tx.query<{ id: string }>(
        `INSERT INTO supplier_article (shelf_key, contact_id, name, article_key, code, base_unit) VALUES ($1, $2::uuid, $3, $4, $5, $6)
         ON CONFLICT (contact_id, article_key, base_unit) DO UPDATE SET code = CASE WHEN supplier_article.code = '' THEN EXCLUDED.code ELSE supplier_article.code END
         RETURNING id::text AS id`,
        shelf,
        contactId,
        description.slice(0, 300),
        key,
        code,
        unit
    );
    return row!.id;
}

interface PreviousRow {
    id: string;
    base_unit: pricing.BaseUnit;
    base_price_milli: unknown;
}

async function previousPrice(tx: Tx, articleId: string, before: string, currency: string, except: string | null = null): Promise<PreviousRow | null> {
    const [row] = await tx.query<PreviousRow>(
        `SELECT id::text AS id, base_unit, base_price_milli FROM price_observation
          WHERE article_id = $1::uuid AND currency = $3 AND status IN ('first', 'ok', 'alert') AND observed_on <= $2::date
            AND ($4::uuid IS NULL OR id <> $4::uuid)
          ORDER BY observed_on DESC, created_at DESC
          LIMIT 1`,
        articleId,
        before,
        currency,
        except
    );
    return row ?? null;
}

export interface RecordedPrice {
    readonly id: string;
    readonly status: pricing.PriceStatus;
    readonly changeBps: number | null;
    readonly reason: pricing.ReviewReason | null;
    /** The supplier it was matched to, or the candidate a review waits on. */
    readonly contactId?: string | null;
    /** Seen before under the same external key: nothing was recorded this time. */
    readonly repeated?: boolean;
}

/**
 * Records one purchase line's price and decides whether it is fine, an alert,
 * or for review. With `externalKey` (a feed's own id for the line) a line seen
 * before is answered as it was, never recorded twice.
 */
export async function recordPrice(actor: FinanceActor, input: PriceInput, source: Source = "manual", externalKey: string | null = null): Promise<RecordedPrice> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    const measured = pricing.measureLine({ quantity: input.quantity, unit: input.unit, packSize: input.packSize, description: input.description });
    const net = pricing.netGoodsCents(input);
    const milli = pricing.baseUnitPriceMilli(net, measured);
    if (milli === null) throw new FinanceRefusal("prices.noQuantity");
    const recorded = await db.transaction(async (tx) => {
        if (externalKey) {
            const [seen] = await tx.query<{ id: string; status: pricing.PriceStatus; change_bps: number | null; review_reason: pricing.ReviewReason | null; contact_id: string | null }>(
                "SELECT id::text AS id, status, change_bps, review_reason, contact_id::text AS contact_id FROM price_observation WHERE shelf_key = $1 AND external_key = $2",
                shelf,
                externalKey
            );
            if (seen) return { id: seen.id, status: seen.status, changeBps: seen.change_bps, reason: seen.review_reason, contactId: seen.contact_id, repeated: true };
        }
        const threshold = await thresholdOf(tx, shelf);
        const supplier = pricing.identifySupplier({ taxId: input.supplierTaxId, name: input.supplierName }, await supplierCandidates(tx, shelf, input.supplierTaxId, input.supplierName));
        let supplierLevel: pricing.MatchLevel = supplier.level;
        let contactId = supplier.id;
        if (!contactId) {
            contactId = await createSupplier(tx, shelf, input.supplierName, input.supplierTaxId);
            supplierLevel = "confident";
        } else if (supplierLevel === "confident") {
            await learnSupplier(tx, shelf, contactId, input.supplierName, input.supplierTaxId);
        }
        const articles = await tx.query<ArticleRow>(
            "SELECT id::text AS id, article_key, code FROM supplier_article WHERE contact_id = $1::uuid ORDER BY created_at LIMIT 5000",
            contactId
        );
        const article = pricing.matchArticle({ code: input.code, description: input.description }, articles.map((row) => ({ id: row.id, key: row.article_key, code: row.code })));
        let articleId = article.id;
        let articleLevel: pricing.MatchLevel = article.level;
        // A new article is only made once the supplier is certain; a guessed supplier waits for a person.
        if (!articleId && supplierLevel === "confident") {
            articleId = await ensureArticle(tx, shelf, contactId, input.description, input.code, measured.unit);
            articleLevel = "confident";
        }
        const previous = articleId ? await previousPrice(tx, articleId, input.date, input.currency) : null;
        const assessed = pricing.assessPrice({
            supplier: supplierLevel,
            article: articleLevel,
            measured,
            currentMilli: milli,
            previous: previous ? { unit: previous.base_unit, milli: cents(previous.base_price_milli) } : null,
            thresholdBps: threshold
        });
        const [row] = await tx.query<{ id: string }>(
            `INSERT INTO price_observation (shelf_key, contact_id, article_id, supplier_name, supplier_tax_id, description, code, observed_on, currency,
                                            quantity_milli, unit, pack_size, line_cents, discount_cents, vat_bps, includes_vat, deposit_cents, shipping_cents,
                                            net_cents, base_unit, base_amount_milli, base_price_milli, previous_id, change_bps, status, review_reason, source, created_by, external_key)
             VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23::uuid, $24, $25, $26, $27, $28, $29)
             RETURNING id::text AS id`,
            shelf,
            contactId,
            articleId,
            input.supplierName,
            input.supplierTaxId,
            input.description,
            input.code,
            input.date,
            input.currency,
            Math.max(1, Math.round(input.quantity * 1000)),
            input.unit,
            input.packSize,
            input.lineCents,
            input.discountCents,
            input.vatBps,
            input.includesVat,
            input.depositCents,
            input.shippingCents,
            net,
            measured.unit,
            Math.max(1, Math.round(measured.amount * 1000)),
            milli,
            previous?.id ?? null,
            assessed.changeBps,
            assessed.status,
            assessed.reason,
            source,
            actor.user.id,
            externalKey
        );
        return { id: row!.id, status: assessed.status, changeBps: assessed.changeBps, reason: assessed.reason, contactId, repeated: false };
    });
    if (recorded.status === "alert" && !recorded.repeated) void tellPriceRise(actor, recorded.id);
    return recorded;
}

interface ObservationRow {
    id: string;
    observed_on: unknown;
    contact_id: string | null;
    supplier: string | null;
    supplier_name: string;
    article_id: string | null;
    article: string | null;
    description: string;
    currency: string;
    quantity_milli: unknown;
    unit: string;
    pack_size: string;
    line_cents: unknown;
    discount_cents: unknown;
    vat_bps: number;
    deposit_cents: unknown;
    shipping_cents: unknown;
    net_cents: unknown;
    base_unit: pricing.BaseUnit;
    base_price_milli: unknown;
    previous_milli: unknown;
    previous_on: unknown;
    change_bps: number | null;
    status: pricing.PriceStatus;
    review_reason: pricing.ReviewReason | null;
    source: Source;
}

const OBSERVATION_SELECT = `
    SELECT o.id::text AS id, o.observed_on, o.contact_id::text AS contact_id, c.name AS supplier, o.supplier_name,
           o.article_id::text AS article_id, a.name AS article, o.description, o.currency, o.quantity_milli, o.unit, o.pack_size,
           o.line_cents, o.discount_cents, o.vat_bps, o.deposit_cents, o.shipping_cents, o.net_cents, o.base_unit, o.base_price_milli,
           p.base_price_milli AS previous_milli, p.observed_on AS previous_on, o.change_bps, o.status, o.review_reason, o.source
      FROM price_observation o
      LEFT JOIN contact c ON c.id = o.contact_id
      LEFT JOIN supplier_article a ON a.id = o.article_id
      LEFT JOIN price_observation p ON p.id = o.previous_id`;

function toView(row: ObservationRow): PriceView {
    return {
        id: row.id,
        date: day(row.observed_on),
        supplierId: row.contact_id,
        supplierName: row.supplier ?? row.supplier_name,
        articleId: row.article_id,
        articleName: row.article,
        description: row.description,
        currency: row.currency,
        quantity: cents(row.quantity_milli) / 1000,
        unit: row.unit,
        packSize: row.pack_size,
        lineCents: cents(row.line_cents),
        discountCents: cents(row.discount_cents),
        vatBps: row.vat_bps,
        depositCents: cents(row.deposit_cents),
        shippingCents: cents(row.shipping_cents),
        netCents: cents(row.net_cents),
        baseUnit: row.base_unit,
        basePriceMilli: cents(row.base_price_milli),
        previousMilli: row.previous_milli === null || row.previous_milli === undefined ? null : cents(row.previous_milli),
        previousDate: row.previous_on ? day(row.previous_on) : null,
        changeBps: row.change_bps,
        status: row.status,
        reviewReason: row.review_reason,
        source: row.source
    };
}

/** What needs a look (alerts and reviews), or every price; newest first, 300 at most. */
export async function readPrices(actor: FinanceActor, input: PriceListInput): Promise<PricesView> {
    const db = await financeDb();
    const search = input.search.replace(/[%_\\]/g, (match) => `\\${match}`);
    const [rows, counts, settings] = await Promise.all([
        db.query<ObservationRow>(
            `${OBSERVATION_SELECT}
              WHERE o.shelf_key = $1
                AND ($2 = 'all' OR o.status IN ('alert', 'review'))
                AND ($3 = '' OR o.description ILIKE '%' || $3 || '%' OR o.supplier_name ILIKE '%' || $3 || '%' OR c.name ILIKE '%' || $3 || '%')
              ORDER BY o.observed_on DESC, o.created_at DESC
              LIMIT 300`,
            actor.shelf.key,
            input.view,
            search
        ),
        db.query<{ status: pricing.PriceStatus; n: unknown }>(
            "SELECT status, COUNT(*) AS n FROM price_observation WHERE shelf_key = $1 AND status IN ('alert', 'review') GROUP BY status",
            actor.shelf.key
        ),
        db.query<{ price_alert_bps: number | null }>("SELECT price_alert_bps FROM settings WHERE shelf_key = $1", actor.shelf.key)
    ]);
    const count = (status: pricing.PriceStatus) => cents(counts.find((row) => row.status === status)?.n ?? 0);
    return {
        thresholdBps: settings[0]?.price_alert_bps ?? pricing.DEFAULT_ALERT_BPS,
        alerts: count("alert"),
        reviews: count("review"),
        rows: rows.map(toView)
    };
}

interface ReviewRow {
    id: string;
    contact_id: string | null;
    article_id: string | null;
    supplier_name: string;
    supplier_tax_id: string;
    description: string;
    code: string;
    observed_on: unknown;
    currency: string;
    base_unit: pricing.BaseUnit;
    base_price_milli: unknown;
    review_reason: pricing.ReviewReason | null;
}

/**
 * A person's answer to a price held for review. "same" takes the guess - the
 * supplier and article it was matched to - and compares it; "new" makes it a
 * supplier or article of its own, whose first price this is; "dismiss" keeps
 * it out of every comparison.
 */
export async function reviewPrice(actor: FinanceActor, id: string, decision: "same" | "new" | "dismiss"): Promise<RecordedPrice> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    const decided = await db.transaction(async (tx) => {
        const [row] = await tx.query<ReviewRow>(
            `SELECT id::text AS id, contact_id::text AS contact_id, article_id::text AS article_id, supplier_name, supplier_tax_id, description, code,
                    observed_on, currency, base_unit, base_price_milli, review_reason
               FROM price_observation WHERE id = $1::uuid AND shelf_key = $2 AND status = 'review' FOR UPDATE`,
            id,
            shelf
        );
        if (!row) throw new FinanceRefusal("errors.notFound");
        const date = day(row.observed_on);
        if (decision === "dismiss") {
            await tx.execute("UPDATE price_observation SET status = 'dismissed' WHERE id = $1::uuid", id);
            return { id, status: "dismissed" as const, changeBps: null, reason: row.review_reason };
        }
        let contactId = row.contact_id;
        let articleId = row.article_id;
        if (decision === "new") {
            if (row.review_reason === "supplier" || !contactId) {
                contactId = await createSupplier(tx, shelf, row.supplier_name, row.supplier_tax_id);
                articleId = await ensureArticle(tx, shelf, contactId, row.description, row.code, row.base_unit);
            } else {
                // Its own name first; only when that name is the article it was mistaken for does it get a mark of its own.
                articleId = await ensureArticle(tx, shelf, contactId, row.description, row.code, row.base_unit);
                if (articleId === row.article_id) articleId = await ensureArticle(tx, shelf, contactId, row.description, row.code, row.base_unit, ` #${id.slice(0, 8)}`);
            }
            await tx.execute(
                "UPDATE price_observation SET contact_id = $2::uuid, article_id = $3::uuid, previous_id = NULL, change_bps = NULL, status = 'first', review_reason = NULL WHERE id = $1::uuid",
                id,
                contactId,
                articleId
            );
            return { id, status: "first" as const, changeBps: null, reason: null };
        }
        if (!contactId) throw new FinanceRefusal("prices.nothingToConfirm");
        if (row.review_reason === "supplier") await learnSupplier(tx, shelf, contactId, row.supplier_name, "");
        articleId ??= await ensureArticle(tx, shelf, contactId, row.description, row.code, row.base_unit);
        const previous = await previousPrice(tx, articleId, date, row.currency, id);
        if (previous && previous.base_unit !== row.base_unit) throw new FinanceRefusal("prices.unitsDiffer");
        const assessed = pricing.assessPrice({
            supplier: "confident",
            article: "confident",
            measured: { unit: row.base_unit, amount: 1, certain: true },
            currentMilli: cents(row.base_price_milli),
            previous: previous ? { unit: previous.base_unit, milli: cents(previous.base_price_milli) } : null,
            thresholdBps: await thresholdOf(tx, shelf)
        });
        await tx.execute(
            "UPDATE price_observation SET contact_id = $2::uuid, article_id = $3::uuid, previous_id = $4::uuid, change_bps = $5, status = $6, review_reason = NULL WHERE id = $1::uuid",
            id,
            contactId,
            articleId,
            previous?.id ?? null,
            assessed.changeBps,
            assessed.status
        );
        return { id, status: assessed.status, changeBps: assessed.changeBps, reason: null };
    });
    if (decided.status === "alert") void tellPriceRise(actor, decided.id);
    return decided;
}

export async function setPriceThreshold(actor: FinanceActor, thresholdBps: number): Promise<void> {
    const db = await financeDb();
    await db.execute(
        `INSERT INTO settings (shelf_key, mode, price_alert_bps) VALUES ($1, $2, $3)
         ON CONFLICT (shelf_key) DO UPDATE SET price_alert_bps = EXCLUDED.price_alert_bps, updated_at = now()`,
        actor.shelf.key,
        actor.shelf.orgId ? "business" : "personal",
        thresholdBps
    );
}

/** Whoever records this shelf's purchases: its owner, or the organization's people allowed to. */
async function purchasers(actor: FinanceActor): Promise<string[]> {
    if (!actor.shelf.orgId) return [actor.user.id];
    const orgId = actor.shelf.orgId;
    const holders = new Set([...(await host.accessHolders.usersWithPermission(own("finance.purchases"))), ...(await host.accessHolders.usersWithPermission(own("finance.manage")))]);
    const allowed = await Promise.all(
        [...holders].slice(0, 200).map(async (userId) => {
            const access = await host.workspaceScope.orgAccess({ id: userId, isAdmin: false }, orgId).catch(() => null);
            return access && orgAbilities(access.permissions).purchases ? userId : null;
        })
    );
    return allowed.filter((userId): userId is string => userId !== null);
}

/** The bell for a confident rise. Best-effort: a price is recorded whether or not anybody hears of it. */
async function tellPriceRise(actor: FinanceActor, id: string): Promise<void> {
    try {
        const db = await financeDb();
        const [row] = await db.query<ObservationRow>(`${OBSERVATION_SELECT} WHERE o.id = $1::uuid AND o.shelf_key = $2`, id, actor.shelf.key);
        if (!row) return;
        const price = toView(row);
        await Promise.allSettled(
            (await purchasers(actor)).map(async (userId) => {
                const { t, locale } = await financeTFor(userId);
                const unit = t(`prices.per.${price.baseUnit}`);
                return host.notificationsDispatch.notify({
                    userId,
                    event: PRICE_RISE_EVENT,
                    title: t("prices.alertTitle", { article: price.articleName ?? price.description, supplier: price.supplierName }),
                    body: t("prices.alertBody", {
                        change: new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format((price.changeBps ?? 0) / 10_000),
                        before: price.previousMilli === null ? "-" : formatUnitPrice(price.previousMilli, price.currency, locale, unit),
                        now: formatUnitPrice(price.basePriceMilli, price.currency, locale, unit)
                    }),
                    href: "/finance/prices",
                    level: "warning",
                    metadata: { observationId: price.id, shelf: actor.shelf.key },
                    dedupKey: `${PRICE_RISE_EVENT}:${price.id}`
                });
            })
        );
    } catch (error) {
        console.error("finance: a price rise could not be told:", error);
    }
}

