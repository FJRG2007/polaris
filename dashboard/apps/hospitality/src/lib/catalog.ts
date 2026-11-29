/**
 * The shared menu and the venues that sell it. Every function is called by an
 * action that has already checked the permission and validated its input.
 *
 * Server-only.
 */

import { z } from "zod";
import { Prisma, prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { changedPrice } from "../model/pricing";
import { readLimits, type DiscountLimits } from "../model/discount-limits";
import { audit, type Actor } from "./audit";
import { effectiveRate, presetFor, readRates, type TaxClass, type TaxRates } from "../model/tax-presets";
import * as events from "./events";
import { publishHospitalityChange } from "./live";
import type { Allergen } from "../model/allergens";
import { readSchedule, type Schedule } from "../model/availability";
import { readCatalogCsv, writeCatalogCsv, type CsvProduct } from "../model/catalog-csv";
import { modifierGroupSchema, type BulkPriceInput, type CategoryInput, type ModifierGroup, type ProductInput, type VenueInput } from "../model/schemas";

export interface VenueView {
    readonly id: string;
    readonly name: string;
    readonly businessName: string;
    readonly taxId: string;
    readonly address: string;
    readonly currency: string;
    readonly footer: string;
    readonly ticketPrefix: string;
    /** ISO country or region ("ES", "ES-CN"); "" when never set. */
    readonly country: string;
    /** Null on a venue made before tax classes: its products keep their own rates. */
    readonly taxRates: TaxRates | null;
    readonly pricesIncludeTax: boolean;
    readonly cashRoundingCents: number;
    /** A paid table is free at once (true) or left to clean first (false). */
    readonly freeAfterPaying: boolean;
    /** The venue's own reasons; empty: the screen offers the built-in ones. */
    readonly voidReasons: string[];
    readonly compReasons: string[];
    /** What each role may discount alone, in basis points. */
    readonly discountLimits: DiscountLimits;
    /** IANA zone for the venue's clock; "" uses its country's. Missing on a cached copy. */
    readonly timeZone?: string;
}

export interface CategoryView {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly station: string;
}

export interface ProductView {
    readonly id: string;
    readonly categoryId: string;
    readonly name: string;
    readonly description: string;
    /** The venue's price when it overrides the menu's. */
    readonly price: number;
    readonly menuPrice: number;
    /** The rate it pays at this venue: its class's rate there, else its own. */
    readonly taxRateBp: number;
    /** The rate saved on the product, used where its class has no rate. */
    readonly ownTaxRateBp: number;
    readonly taxClass: TaxClass | null;
    readonly allergens: Allergen[];
    readonly sku: string | null;
    readonly station: string | null;
    readonly imageUrl: string | null;
    readonly modifiers: ModifierGroup[];
    /** False when the menu or this venue has it off ("86"). */
    readonly available: boolean;
    /** Units this venue sold in the last 30 days: service puts the best sellers first. */
    readonly sold: number;
    /** When it is sold; null (or missing on a cached copy) is always. */
    readonly schedule?: Schedule | null;
}

const SALES_WINDOW_MS = 30 * 24 * 60 * 60_000;

/** Units sold per product at a venue over the last 30 days, from paid orders, in one grouped query. */
async function salesOf(venueId: string): Promise<Map<string, number>> {
    const rows = await prisma.hospitalityOrderLine.groupBy({
        by: ["productId"],
        where: {
            productId: { not: null },
            status: { not: "void" },
            // Bounded through the order: paid at this venue within the window.
            order: { venueId, status: "paid", closedAt: { gte: new Date(Date.now() - SALES_WINDOW_MS) } }
        },
        _sum: { quantity: true }
    });
    return new Map(rows.flatMap((r) => (r.productId ? [[r.productId, r._sum.quantity ?? 0] as const] : [])));
}

export interface MenuView {
    readonly venues: VenueView[];
    readonly venueId: string | null;
    readonly categories: CategoryView[];
    readonly products: ProductView[];
}

const groups = z.array(modifierGroupSchema);

/** A stored modifiers column read total: anything unreadable is no modifiers. */
function readModifiers(raw: unknown): ModifierGroup[] {
    const parsed = groups.safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
}

const VENUE_SELECT = {
    id: true,
    name: true,
    businessName: true,
    taxId: true,
    address: true,
    currency: true,
    footer: true,
    ticketPrefix: true,
    country: true,
    taxRates: true,
    pricesIncludeTax: true,
    cashRoundingCents: true,
    freeAfterPaying: true,
    voidReasons: true,
    compReasons: true,
    discountLimits: true,
    timeZone: true
} as const;

/**
 * The venue a screen works on: the one asked for when it exists, else the
 * first. One indexed row, for screens that need the venue and not its menu.
 */
export async function resolveVenue(venueId: string | null): Promise<{ id: string; currency: string; cashRoundingCents: number; country: string } | null> {
    const select = { id: true, currency: true, cashRoundingCents: true, country: true } as const;
    const own = venueId ? await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select }) : null;
    return own ?? prisma.hospitalityVenue.findFirst({ select, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
}

/** A venue's own prices and its best sellers: what the menu needs beyond the shared catalogue. */
function venueExtras(venueId: string) {
    return Promise.all([prisma.hospitalityPriceOverride.findMany({ where: { venueId } }), salesOf(venueId)]);
}

const PRODUCT_SELECT = {
    id: true,
    categoryId: true,
    name: true,
    description: true,
    price: true,
    taxRateBp: true,
    taxClass: true,
    allergens: true,
    sku: true,
    station: true,
    imageUrl: true,
    modifiers: true,
    available: true,
    schedule: true
} as const;

/**
 * The menu as one venue sells it. When the caller already knows the venue (the
 * one this device used last) its prices and best sellers are read alongside
 * the catalogue instead of after it, so the whole read is one database round.
 */
export async function readMenu(venueId: string | null): Promise<MenuView> {
    const early = venueId ? venueExtras(venueId) : null;
    // Read only if the venue turns out to exist; never left to reject unobserved.
    early?.catch(() => undefined);
    const [rows, categories, products] = await Promise.all([
        prisma.hospitalityVenue.findMany({ select: VENUE_SELECT, orderBy: [{ position: "asc" }, { createdAt: "asc" }], take: 200 }),
        prisma.hospitalityCategory.findMany({
            select: { id: true, name: true, color: true, station: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 500
        }),
        prisma.hospitalityProduct.findMany({
            select: PRODUCT_SELECT,
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: 5000
        })
    ]);
    const venues: VenueView[] = rows.map((v) => ({ ...v, taxRates: readRates(v.taxRates), discountLimits: readLimits(v.discountLimits) }));
    const venue = venues.find((v) => v.id === venueId) ?? venues[0] ?? null;
    const [overrides, sales] = !venue
        ? [[], new Map<string, number>()]
        : early && venue.id === venueId
          ? await early
          : await venueExtras(venue.id);
    const byProduct = new Map(overrides.map((o) => [o.productId, o]));
    return {
        venues,
        venueId: venue?.id ?? null,
        categories,
        products: products.map((p) => {
            const own = byProduct.get(p.id);
            return {
                sold: sales.get(p.id) ?? 0,
                id: p.id,
                categoryId: p.categoryId,
                name: p.name,
                description: p.description,
                price: own?.price ?? p.price,
                menuPrice: p.price,
                taxRateBp: effectiveRate(p, venue?.taxRates ?? null),
                ownTaxRateBp: p.taxRateBp,
                taxClass: (p.taxClass as TaxClass | null) ?? null,
                allergens: p.allergens as Allergen[],
                sku: p.sku,
                station: p.station,
                imageUrl: p.imageUrl,
                modifiers: readModifiers(p.modifiers),
                available: p.available && (own?.available ?? true),
                schedule: readSchedule(p.schedule)
            };
        })
    };
}

const TAX_FIELDS = { currency: true, country: true, taxRates: true, pricesIncludeTax: true, cashRoundingCents: true } as const;

/**
 * Saves a venue. A new venue with a country and no rates of its own starts
 * from that country's preset. A change to its currency or taxes is audited
 * with what it was and what it became, in the same transaction.
 */
export async function saveVenue(input: VenueInput, actor: Actor): Promise<string> {
    const { id, taxRates, discountLimits, ...rest } = input;
    const preset = !id && input.country ? presetFor(input.country) : null;
    const data = {
        ...rest,
        ...(preset
            ? { pricesIncludeTax: input.pricesIncludeTax ?? preset.pricesIncludeTax, cashRoundingCents: input.cashRoundingCents ?? preset.cashRoundingCents }
            : {}),
        ...(discountLimits !== undefined ? { discountLimits: { ...discountLimits } as Prisma.InputJsonValue } : {}),
        ...(taxRates !== undefined ? { taxRates: taxRates as Prisma.InputJsonValue } : preset ? { taxRates: preset.rates as Prisma.InputJsonValue } : {})
    };
    const saved = await prisma.$transaction(async (tx) => {
        const before = id ? await tx.hospitalityVenue.findUnique({ where: { id }, select: TAX_FIELDS }) : null;
        const row = id
            ? await tx.hospitalityVenue.update({ where: { id }, data, select: { id: true, ...TAX_FIELDS } })
            : await tx.hospitalityVenue.create({ data, select: { id: true, ...TAX_FIELDS } });
        const after = { currency: row.currency, country: row.country, taxRates: row.taxRates, pricesIncludeTax: row.pricesIncludeTax, cashRoundingCents: row.cashRoundingCents };
        if (JSON.stringify(before) !== JSON.stringify(after)) {
            await audit(tx, actor, { venueId: row.id, kind: "venue.tax", payload: { before, after } });
        }
        return row;
    });
    publishHospitalityChange({ venueId: saved.id, actorId: actor.id, topic: "menu" });
    return saved.id;
}

export async function saveCategory(input: CategoryInput, actorId: string): Promise<string> {
    const { id, ...data } = input;
    const saved = id
        ? await prisma.hospitalityCategory.update({ where: { id }, data, select: { id: true } })
        : await prisma.hospitalityCategory.create({
              data: { ...data, position: Date.now() },
              select: { id: true }
          });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return saved.id;
}

export async function deleteCategory(id: string, actorId: string): Promise<void> {
    const used = await prisma.hospitalityProduct.count({ where: { categoryId: id } });
    if (used > 0) throw new HospitalityRefusal("menu.categoryNotEmpty");
    await prisma.hospitalityCategory.deleteMany({ where: { id } });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

export async function saveProduct(input: ProductInput, actorId: string): Promise<string> {
    const { id, modifiers, ...rest } = input;
    const data = { ...rest, modifiers: modifiers as unknown as Prisma.InputJsonValue };
    const saved = id
        ? await prisma.hospitalityProduct.update({ where: { id }, data, select: { id: true } })
        : await prisma.hospitalityProduct.create({ data: { ...data, position: Date.now() }, select: { id: true } });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return saved.id;
}

export async function deleteProduct(id: string, actorId: string): Promise<void> {
    await prisma.hospitalityProduct.deleteMany({ where: { id } });
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
}

/** On or off ("86", sold out) for one venue, or for the whole menu when `venueId` is null. */
export async function setAvailability(productId: string, venueId: string | null, available: boolean, actorId: string) {
    if (venueId) {
        await prisma.hospitalityPriceOverride.upsert({
            where: { venueId_productId: { venueId, productId } },
            create: { venueId, productId, available },
            update: { available }
        });
    } else {
        await prisma.hospitalityProduct.update({ where: { id: productId }, data: { available } });
    }
    publishHospitalityChange({ venueId, actorId, topic: "menu" });
    events.productAvailability(productId, venueId, available, new Date());
}

/** One price change over a category (or the whole menu), in one transaction. */
export async function bulkPrice(input: BulkPriceInput, actorId: string): Promise<number> {
    const products = await prisma.hospitalityProduct.findMany({
        where: input.categoryId ? { categoryId: input.categoryId } : undefined,
        select: { id: true, price: true }
    });
    const changes = products
        .map((p) => ({ id: p.id, price: changedPrice(p.price, input) }))
        .filter((p, i) => p.price !== products[i]?.price);
    await prisma.$transaction(
        changes.map((c) => prisma.hospitalityProduct.update({ where: { id: c.id }, data: { price: c.price } }))
    );
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return changes.length;
}

/**
 * Reads a menu spreadsheet. A category that does not exist yet is made; a
 * product is matched by its code when it has one, else by name inside its
 * category, and updated in place - so importing the same file twice changes
 * nothing, and importing a corrected one updates the prices.
 */
export async function importCatalog(csv: string, actorId: string) {
    const read = readCatalogCsv(csv);
    const categories = await prisma.hospitalityCategory.findMany({ select: { id: true, name: true } });
    const categoryId = new Map(categories.map((c) => [c.name.toLowerCase(), c.id]));
    let created = 0;
    let updated = 0;
    for (const row of read.products) {
        let category = categoryId.get(row.category.toLowerCase());
        if (!category) {
            category = (
                await prisma.hospitalityCategory.create({
                    data: { name: row.category, position: Date.now() + categoryId.size, station: row.station ?? "kitchen" },
                    select: { id: true }
                })
            ).id;
            categoryId.set(row.category.toLowerCase(), category);
        }
        const existing = await prisma.hospitalityProduct.findFirst({
            where: row.sku ? { sku: row.sku } : { categoryId: category, name: { equals: row.name, mode: "insensitive" } },
            select: { id: true }
        });
        const data = {
            categoryId: category,
            name: row.name,
            description: row.description,
            price: row.price,
            taxRateBp: row.taxRateBp,
            allergens: row.allergens,
            sku: row.sku,
            station: row.station,
            imageUrl: row.imageUrl,
            available: row.available
        };
        if (existing) {
            await prisma.hospitalityProduct.update({ where: { id: existing.id }, data });
            updated += 1;
        } else {
            await prisma.hospitalityProduct.create({ data: { ...data, position: Date.now() + created } });
            created += 1;
        }
    }
    publishHospitalityChange({ venueId: null, actorId, topic: "menu" });
    return { created, updated, skipped: read.skipped };
}

export async function exportCatalog(): Promise<string> {
    const menu = await readMenu(null);
    const names = new Map(menu.categories.map((c) => [c.id, c.name]));
    const rows: CsvProduct[] = menu.products.map((p) => ({
        category: names.get(p.categoryId) ?? "",
        name: p.name,
        price: p.menuPrice,
        taxRateBp: p.taxRateBp,
        allergens: p.allergens,
        sku: p.sku,
        description: p.description,
        available: p.available,
        station: p.station,
        imageUrl: p.imageUrl
    }));
    return writeCatalogCsv(rows);
}

/**
 * First run: a venue, a short sample menu and a room with eight tables, so a
 * restaurant can take an order in the first minute and edit from there. Does
 * nothing when a venue already exists.
 */
export async function seedSample(words: { venue: string; room: string; sample: string }, country: string, actor: Actor) {
    if ((await prisma.hospitalityVenue.count()) > 0) return;
    const actorId = actor.id;
    const preset = presetFor(country);
    const venue = {
        id: await saveVenue(
            { id: null, name: words.venue, businessName: "", taxId: "", address: "", currency: preset.currency || "EUR", footer: "", ticketPrefix: "T", country },
            actor
        )
    };
    const room = await prisma.hospitalityRoom.create({ data: { venueId: venue.id, name: words.room }, select: { id: true } });
    await prisma.hospitalityTable.createMany({
        data: Array.from({ length: 8 }, (_, i) => ({
            roomId: room.id,
            name: String(i + 1),
            x: (i % 4) * 3 + 1,
            y: Math.floor(i / 4) * 3 + 1,
            shape: i % 3 === 2 ? "round" : "square",
            seats: i % 4 === 3 ? 6 : 4
        }))
    });
    if ((await prisma.hospitalityProduct.count()) === 0) await importCatalog(words.sample, actorId);
    publishHospitalityChange({ venueId: venue.id, actorId, topic: "floor" });
}
