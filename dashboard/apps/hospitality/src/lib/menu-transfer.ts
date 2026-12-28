/**
 * A venue's items exported as a file (model/menu-bundle) and imported into
 * another venue, of this Polaris or another one: previewed item by item with
 * the duplicate rule of model/duplicates, written in one transaction, kept on
 * the menu's trail with everything it created, and undone once.
 *
 * What a venue sells is the shared menu plus the own menus of its areas; an
 * import writes into the shared menu or into one area's own menu of the
 * destination venue.
 *
 * Server-only.
 */

import { z } from "zod";
import type { Actor } from "./audit";
import { Prisma } from "@polaris/db";
import { prisma } from "./catalog-owner";
import { readBuffet } from "../model/buffet";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { readSetMenu } from "../model/set-menus";
import * as mb from "../model/menu-bundle";
import { readDayPrices } from "../model/menu-days";
import { TAX_CLASSES } from "../model/tax-presets";
import { readSchedule } from "../model/availability";
import { readTranslations } from "../model/menu-translations";
import { readCategoryIcon, refuseOfferedDishes } from "./catalog";
import { modifierGroupSchema, CATEGORY_COLORS } from "../model/schemas";

const groupList = z.array(modifierGroupSchema);
const readGroups = (raw: unknown) => {
    const parsed = groupList.safeParse(raw ?? []);
    return parsed.success ? parsed.data : [];
};

const PRODUCT_FIELDS = {
    id: true,
    areaId: true,
    categoryId: true,
    name: true,
    description: true,
    price: true,
    taxRateBp: true,
    taxClass: true,
    allergens: true,
    imageUrl: true,
    sku: true,
    station: true,
    modifiers: true,
    available: true,
    schedule: true,
    translations: true,
    setMenu: true,
    openPrice: true,
    buffet: true,
    dayPrices: true,
    upsellId: true,
    modifierSets: true
} as const;

async function venueOrRefuse(venueId: string) {
    const venue = await prisma.hospitalityVenue.findFirst({ where: { id: venueId, archivedAt: null }, select: { id: true, name: true, currency: true } });
    if (!venue) throw new HospitalityRefusal("menuTransfer.venueGone");
    const areas = await prisma.hospitalityArea.findMany({ where: { venueId }, select: { id: true }, take: 200 });
    return { venue, areaIds: areas.map((a) => a.id) };
}

/** Everything `venueId` sells, at its price there, as a menu file; `left` counts the rows it could not carry. */
export async function exportVenueMenu(venueId: string): Promise<{ bundle: mb.MenuBundle; left: number }> {
    const { venue, areaIds } = await venueOrRefuse(venueId);
    const [products, overrides] = await Promise.all([
        prisma.hospitalityProduct.findMany({
            where: { OR: [{ areaId: null }, { areaId: { in: areaIds } }] },
            select: PRODUCT_FIELDS,
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            take: mb.MENU_BUNDLE_MAX_PRODUCTS
        }),
        prisma.hospitalityPriceOverride.findMany({ where: { venueId }, select: { productId: true, price: true, available: true }, take: 10_000 })
    ]);
    const own = new Map(overrides.map((o) => [o.productId, o]));
    const categoryIds = [...new Set(products.map((p) => p.categoryId))];
    const setIds = [...new Set(products.flatMap((p) => p.modifierSets))];
    const [categories, sets] = await Promise.all([
        prisma.hospitalityCategory.findMany({
            where: { id: { in: categoryIds } },
            select: { id: true, name: true, color: true, icon: true, station: true, imageUrl: true, translations: true, schedule: true },
            orderBy: [{ position: "asc" }, { createdAt: "asc" }]
        }),
        setIds.length
            ? prisma.hospitalityModifierSet.findMany({ where: { id: { in: setIds } }, select: { id: true, name: true, groups: true }, orderBy: [{ position: "asc" }] })
            : Promise.resolve([])
    ]);
    const colors: readonly string[] = CATEGORY_COLORS;
    const classes: readonly string[] = TAX_CLASSES;
    const raw = {
        format: mb.MENU_BUNDLE_FORMAT,
        version: mb.MENU_BUNDLE_VERSION,
        currency: venue.currency,
        venue: venue.name.slice(0, 80),
        categories: categories.map((c) => ({
            key: c.id,
            name: c.name,
            color: colors.includes(c.color) ? c.color : "slate",
            icon: readCategoryIcon(c.icon),
            station: c.station || "kitchen",
            imageUrl: c.imageUrl,
            translations: readTranslations(c.translations),
            schedule: readSchedule(c.schedule)
        })),
        modifierSets: sets.map((s) => ({ key: s.id, name: s.name, groups: readGroups(s.groups) })),
        products: products.map((p) => {
            const o = own.get(p.id);
            return {
                key: p.id,
                category: p.categoryId,
                name: p.name,
                description: p.description,
                price: o?.price ?? p.price,
                taxRateBp: p.taxRateBp,
                taxClass: p.taxClass && classes.includes(p.taxClass) ? p.taxClass : null,
                allergens: p.allergens,
                sku: p.sku,
                station: p.station,
                imageUrl: p.imageUrl,
                modifiers: readGroups(p.modifiers),
                available: p.available && (o?.available ?? true),
                translations: readTranslations(p.translations),
                setMenu: readSetMenu(p.setMenu),
                openPrice: p.openPrice,
                buffet: readBuffet(p.buffet),
                dayPrices: readDayPrices(p.dayPrices),
                upsellId: p.upsellId,
                modifierSets: p.modifierSets,
                schedule: readSchedule(p.schedule)
            };
        })
    };
    // Each row through the schema an import reads it with, so a file this writes always imports; a row
    // stored before a limit existed (an eleventh option group, a longer name) is left out and counted, never
    // the reason the whole venue cannot be exported.
    const categoriesOk = raw.categories.flatMap((c) => {
        const row = mb.bundleCategorySchema.safeParse(c);
        return row.success ? [row.data] : [];
    });
    const known = new Set(categoriesOk.map((c) => c.key));
    const productsOk = raw.products.flatMap((p) => {
        const row = mb.bundleProductSchema.safeParse(p);
        return row.success && known.has(row.data.category) ? [row.data] : [];
    });
    const setsOk = raw.modifierSets.flatMap((s) => {
        const row = mb.bundleModifierSetSchema.safeParse(s);
        return row.success ? [row.data] : [];
    });
    const left = raw.products.length - productsOk.length;
    if (left > 0) console.warn(`hospitality: ${left} item(s) of venue ${venueId} could not be written to the menu file`);
    const parsed = mb.menuBundleSchema.safeParse({ ...raw, categories: categoriesOk, products: productsOk, modifierSets: setsOk });
    if (!parsed.success) {
        console.error("hospitality: the menu file could not be written:", parsed.error.issues.slice(0, 5));
        throw new HospitalityRefusal("menuTransfer.exportFailed");
    }
    return { bundle: parsed.data, left };
}

/** Where an import writes: a venue, and one of its areas' own menus or the shared one (null). */
export interface ImportDestination {
    readonly venueId: string;
    readonly areaId: string | null;
}

async function destinationMenu(dest: ImportDestination) {
    const { venue, areaIds } = await venueOrRefuse(dest.venueId);
    if (dest.areaId && !areaIds.includes(dest.areaId)) throw new HospitalityRefusal("menuTransfer.areaGone");
    const [categories, sets, products, overrides] = await Promise.all([
        prisma.hospitalityCategory.findMany({ select: { id: true, name: true }, take: 500 }),
        prisma.hospitalityModifierSet.findMany({ select: { id: true, name: true }, take: 200 }),
        prisma.hospitalityProduct.findMany({
            where: { OR: [{ areaId: null }, { areaId: { in: areaIds } }] },
            select: { id: true, categoryId: true, name: true, sku: true, price: true },
            take: mb.MENU_BUNDLE_MAX_PRODUCTS
        }),
        prisma.hospitalityPriceOverride.findMany({ where: { venueId: dest.venueId }, select: { productId: true, price: true, available: true }, take: 10_000 })
    ]);
    const own = new Map(overrides.map((o) => [o.productId, o]));
    return {
        venue,
        own,
        menu: {
            categories,
            modifierSets: sets,
            products: products.map((p) => ({ ...p, price: own.get(p.id)?.price ?? p.price }))
        }
    };
}

export interface ImportPreview {
    readonly plan: mb.ImportPlan;
    readonly signature: string;
    /** The file's currency when it is not the destination's: its prices are taken as they are. */
    readonly otherCurrency: string | null;
}

export async function previewMenuImport(bundle: mb.MenuBundle, dest: ImportDestination): Promise<ImportPreview> {
    const { venue, menu } = await destinationMenu(dest);
    const plan = mb.planMenuImport(bundle, menu);
    return { plan, signature: mb.planSignature(plan), otherCurrency: bundle.currency === venue.currency ? null : bundle.currency };
}

const priceStep = z.object({
    productId: z.string().uuid(),
    from: z.object({ price: z.number().int().nullable(), available: z.boolean() }).nullable(),
    to: z.number().int()
});
const importPayload = z.object({
    venueId: z.string().uuid(),
    products: z.array(z.string().uuid()),
    categories: z.array(z.string().uuid()),
    modifierSets: z.array(z.string().uuid()),
    prices: z.array(priceStep)
});

export interface ImportOutcome {
    readonly added: number;
    readonly repriced: number;
    readonly skipped: number;
    readonly changeId: string | null;
    /** The menu row each bundle key became or matched, for an importer that keeps its own codes. */
    readonly ids?: ImportedIds;
}

export interface ImportedIds {
    readonly products: Record<string, string>;
    readonly categories: Record<string, string>;
    readonly modifierSets: Record<string, string>;
}

/**
 * Writes the import as previewed: `signature` is the plan the person looked
 * at, and a menu that changed since refuses the import, to be previewed again.
 */
export async function applyMenuImport(
    bundle: mb.MenuBundle,
    dest: ImportDestination,
    signature: string,
    choices: Readonly<Record<string, mb.ImportAction>>,
    actor: Actor
): Promise<ImportOutcome> {
    const { own, menu } = await destinationMenu(dest);
    const plan = mb.planMenuImport(bundle, menu);
    if (mb.planSignature(plan) !== signature) throw new HospitalityRefusal("menuTransfer.moved");
    const actions = mb.resolveActions(plan, choices);
    const adding = bundle.products.filter((p) => actions.get(p.key) === "add");
    const repricing = plan.items.filter((i) => actions.get(i.key) === "price" && i.match);
    if (adding.length === 0 && repricing.length === 0) {
        const products: Record<string, string> = {};
        for (const item of plan.items) if (item.match) products[item.key] = item.match.id;
        const ids = { products, categories: { ...plan.categories.reuse }, modifierSets: { ...plan.modifierSets.reuse } };
        return { added: 0, repriced: 0, skipped: plan.items.length, changeId: null, ids };
    }
    const result = await prisma.$transaction(
        async (tx) => {
            const base = Date.now();
            const categoryIds = new Map(Object.entries(plan.categories.reuse));
            const createdCategories: string[] = [];
            const usedCategories = new Set(adding.map((p) => p.category));
            for (const [i, key] of plan.categories.create.entries()) {
                if (!usedCategories.has(key)) continue;
                const c = bundle.categories.find((x) => x.key === key)!;
                const made = await tx.hospitalityCategory.create({
                    data: {
                        name: c.name,
                        color: c.color,
                        icon: c.icon ?? "utensils",
                        station: c.station,
                        imageUrl: c.imageUrl ?? null,
                        position: base + i,
                        ...(c.translations ? { translations: c.translations as Prisma.InputJsonValue } : {}),
                        ...(c.schedule ? { schedule: c.schedule as Prisma.InputJsonValue } : {})
                    },
                    select: { id: true }
                });
                categoryIds.set(key, made.id);
                createdCategories.push(made.id);
            }
            const setIds = new Map(Object.entries(plan.modifierSets.reuse));
            const createdSets: string[] = [];
            const usedSets = new Set(adding.flatMap((p) => p.modifierSets ?? []));
            for (const [i, key] of plan.modifierSets.create.entries()) {
                if (!usedSets.has(key)) continue;
                const s = bundle.modifierSets.find((x) => x.key === key)!;
                const made = await tx.hospitalityModifierSet.create({
                    data: { name: s.name, groups: s.groups as unknown as Prisma.InputJsonValue, position: base + i },
                    select: { id: true }
                });
                setIds.set(key, made.id);
                createdSets.push(made.id);
            }
            // Every item of the file that points at one of the destination's: the ones kept and the ones added.
            const productIds = new Map<string, string>();
            for (const item of plan.items) if (item.match && actions.get(item.key) !== "add") productIds.set(item.key, item.match.id);
            const created: string[] = [];
            for (const [i, p] of adding.entries()) {
                const made = await tx.hospitalityProduct.create({
                    data: {
                        areaId: dest.areaId,
                        categoryId: categoryIds.get(p.category)!,
                        name: p.name,
                        description: p.description,
                        price: p.price,
                        taxRateBp: p.taxRateBp,
                        taxClass: p.taxClass,
                        allergens: p.allergens,
                        sku: p.sku,
                        station: p.station,
                        imageUrl: p.imageUrl,
                        modifiers: p.modifiers as unknown as Prisma.InputJsonValue,
                        available: p.available,
                        openPrice: p.openPrice ?? false,
                        position: base + i,
                        ...(p.schedule ? { schedule: p.schedule as Prisma.InputJsonValue } : {}),
                        ...(p.translations ? { translations: p.translations as Prisma.InputJsonValue } : {}),
                        ...(p.dayPrices && p.dayPrices.length ? { dayPrices: p.dayPrices as unknown as Prisma.InputJsonValue } : {})
                    },
                    select: { id: true }
                });
                productIds.set(p.key, made.id);
                created.push(made.id);
            }
            // References last, once every item has its id here.
            for (const p of adding) {
                if (!p.setMenu && !p.buffet && !p.upsellId && !(p.modifierSets ?? []).length) continue;
                const refs = mb.remapProductRefs(p, { products: productIds, categories: categoryIds, modifierSets: setIds });
                await tx.hospitalityProduct.update({
                    where: { id: productIds.get(p.key)! },
                    data: {
                        setMenu: refs.setMenu ? (refs.setMenu as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
                        buffet: refs.buffet ? (refs.buffet as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
                        upsellId: refs.upsellId ?? null,
                        modifierSets: refs.modifierSets ?? []
                    },
                    select: { id: true }
                });
            }
            const prices: z.infer<typeof priceStep>[] = [];
            for (const item of repricing) {
                const productId = item.match!.id;
                const before = own.get(productId);
                await tx.hospitalityPriceOverride.upsert({
                    where: { venueId_productId: { venueId: dest.venueId, productId } },
                    create: { venueId: dest.venueId, productId, price: item.price, available: true },
                    update: { price: item.price }
                });
                prices.push({ productId, from: before ? { price: before.price, available: before.available } : null, to: item.price });
            }
            const payload: z.infer<typeof importPayload> = {
                venueId: dest.venueId,
                products: created,
                categories: createdCategories,
                modifierSets: createdSets,
                prices
            };
            const row = await tx.hospitalityCatalogChange.create({
                data: {
                    kind: "menuImport",
                    actorId: actor.device ? null : actor.id,
                    actorName: actor.name,
                    payload: { ...payload, areaId: dest.areaId, source: bundle.venue } as unknown as Prisma.InputJsonValue
                },
                select: { id: true }
            });
            const ids = { products: Object.fromEntries(productIds), categories: Object.fromEntries(categoryIds), modifierSets: Object.fromEntries(setIds) };
            return { added: created.length, repriced: prices.length, changeId: row.id, ids };
        },
        { timeout: 120_000, maxWait: 10_000 }
    );
    publishHospitalityChange({ venueId: dest.venueId, actorId: actor.id, topic: "menu" });
    return { ...result, skipped: plan.items.length - result.added - result.repriced };
}

/**
 * Takes an import back, once: the items it added go, with the categories and
 * option groups it created once nothing else uses them, and the prices it set
 * return. An item sold or edited since stays, and is counted as kept.
 */
export async function undoMenuImport(changeId: string, actor: Actor): Promise<{ removed: number; kept: number }> {
    const change = await prisma.hospitalityCatalogChange.findUnique({ where: { id: changeId }, select: { kind: true, payload: true, at: true } });
    if (!change || change.kind !== "menuImport") throw new HospitalityRefusal("prices.undoGone");
    const parsed = importPayload.safeParse(change.payload);
    if (!parsed.success) throw new HospitalityRefusal("prices.undoGone");
    const payload = parsed.data;
    const [sold, edited] = await Promise.all([
        prisma.hospitalityOrderLine.findMany({ where: { productId: { in: payload.products } }, select: { productId: true }, distinct: ["productId"] }),
        prisma.hospitalityProduct.findMany({ where: { id: { in: payload.products }, updatedAt: { gt: new Date(change.at.getTime() + 60_000) } }, select: { id: true } })
    ]);
    const keep = new Set([...sold.flatMap((l) => (l.productId ? [l.productId] : [])), ...edited.map((p) => p.id)]);
    const going = payload.products.filter((id) => !keep.has(id));
    // A set menu made since that offers one of them names itself, to be changed first.
    await refuseOfferedDishesOutside(new Set(going), new Set(payload.products));
    const result = await prisma
        .$transaction(
            async (tx) => {
                await tx.hospitalityPriceOverride.deleteMany({ where: { productId: { in: going } } });
                await tx.hospitalityAreaOverride.deleteMany({ where: { productId: { in: going } } });
                await tx.hospitalityRecipe.deleteMany({ where: { productId: { in: going } } });
                await tx.hospitalityStockHold.deleteMany({ where: { productId: { in: going } } });
                await tx.hospitalityStockItem.updateMany({ where: { productId: { in: going } }, data: { productId: null } });
                await tx.hospitalityProduct.updateMany({ where: { upsellId: { in: going } }, data: { upsellId: null } });
                const removed = (await tx.hospitalityProduct.deleteMany({ where: { id: { in: going } } })).count;
                for (const id of payload.categories) {
                    if ((await tx.hospitalityProduct.count({ where: { categoryId: id } })) === 0) await tx.hospitalityCategory.deleteMany({ where: { id } });
                }
                for (const id of payload.modifierSets) {
                    // Kept while a product or a category still uses it.
                    const used = (await tx.hospitalityProduct.count({ where: { modifierSets: { has: id } } })) + (await tx.hospitalityCategory.count({ where: { modifierSets: { has: id } } }));
                    if (used === 0) await tx.hospitalityModifierSet.deleteMany({ where: { id } });
                }
                for (const step of payload.prices) {
                    if (step.from) {
                        await tx.hospitalityPriceOverride.updateMany({
                            where: { venueId: payload.venueId, productId: step.productId, price: step.to },
                            data: { price: step.from.price, available: step.from.available }
                        });
                    } else {
                        await tx.hospitalityPriceOverride.deleteMany({ where: { venueId: payload.venueId, productId: step.productId, price: step.to, available: true } });
                    }
                }
                await tx.hospitalityCatalogChange.create({
                    data: {
                        kind: "menuImport.undo",
                        revertsId: changeId,
                        actorId: actor.device ? null : actor.id,
                        actorName: actor.name,
                        payload: { removed, kept: keep.size } as Prisma.InputJsonValue
                    }
                });
                return { removed, kept: keep.size };
            },
            { timeout: 120_000, maxWait: 10_000 }
        )
        .catch((caught: unknown) => {
            if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002") throw new HospitalityRefusal("prices.undoDone");
            throw caught;
        });
    publishHospitalityChange({ venueId: payload.venueId, actorId: actor.id, topic: "menu" });
    return result;
}

/** Refuses while a set menu the import did not add offers one of `gone`; the import's own set menus go with it. */
async function refuseOfferedDishesOutside(gone: ReadonlySet<string>, imported: ReadonlySet<string>): Promise<void> {
    if (gone.size === 0) return;
    const offering = await prisma.hospitalityProduct.findMany({
        where: { setMenu: { not: Prisma.DbNull }, id: { notIn: [...imported] } },
        select: { id: true, setMenu: true },
        take: 2000
    });
    const outside = offering.some((p) => readSetMenu(p.setMenu)?.courses.some((c) => c.options.some((o) => gone.has(o.productId))));
    if (outside) await refuseOfferedDishes(gone);
}
