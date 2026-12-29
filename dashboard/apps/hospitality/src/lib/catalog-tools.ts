/**
 * Two menu tools a manager runs on purpose:
 *
 * - Merging a duplicate into the product kept (model/duplicates finds them; it
 *   never merges by itself). What the duplicate had at venues and areas, its
 *   recipe and its offers move to the one kept where that one has none of its
 *   own; then the duplicate goes. Its past sales keep its name on the tickets.
 * - Copying one venue's own prices and sold-out marks to another venue, as a
 *   chain copies a menu to a new location (Toast's multi-location menu copy,
 *   Lightspeed's shared menus). Previewed product by product, applied in one
 *   transaction, kept on the menu's trail with what the target had, and undone
 *   once.
 *
 * Server-only.
 */

import { z } from "zod";
import type { Actor } from "./audit";
import { Prisma } from "@polaris/db";
import { prisma } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { refuseOfferedDishes } from "./catalog";
import { publishHospitalityChange } from "./live";

/** Merges `dropId` into `keepId`, in one transaction. */
export async function mergeProducts(keepId: string, dropId: string, actor: Actor): Promise<void> {
    if (keepId === dropId) throw new HospitalityRefusal("duplicates.sameProduct");
    // A set menu offering the duplicate would offer a dish that is gone: named, so it is changed there first.
    await refuseOfferedDishes(new Set([dropId]));
    await prisma.$transaction(
        async (tx) => {
            const both = await tx.hospitalityProduct.findMany({ where: { id: { in: [keepId, dropId] } }, select: { id: true, name: true } });
            if (both.length !== 2) throw new HospitalityRefusal("menu.productGone");
            const venues = await tx.hospitalityPriceOverride.findMany({ where: { productId: dropId } });
            for (const o of venues) {
                await tx.hospitalityPriceOverride.upsert({
                    where: { venueId_productId: { venueId: o.venueId, productId: keepId } },
                    create: { venueId: o.venueId, productId: keepId, price: o.price, available: o.available },
                    update: {}
                });
            }
            const areas = await tx.hospitalityAreaOverride.findMany({ where: { productId: dropId } });
            for (const o of areas) {
                await tx.hospitalityAreaOverride.upsert({
                    where: { areaId_productId: { areaId: o.areaId, productId: keepId } },
                    create: { areaId: o.areaId, productId: keepId, price: o.price, available: o.available, listed: o.listed },
                    update: {}
                });
            }
            if ((await tx.hospitalityRecipe.count({ where: { productId: keepId } })) === 0)
                await tx.hospitalityRecipe.updateMany({ where: { productId: dropId }, data: { productId: keepId } });
            await tx.hospitalityRecipe.deleteMany({ where: { productId: dropId } });
            if (!(await tx.hospitalityStockItem.findFirst({ where: { productId: keepId }, select: { id: true } })))
                await tx.hospitalityStockItem.updateMany({ where: { productId: dropId }, data: { productId: keepId } });
            await tx.hospitalityStockItem.updateMany({ where: { productId: dropId }, data: { productId: null } });
            await tx.hospitalityStockHold.deleteMany({ where: { productId: dropId } });
            for (const promo of await tx.hospitalityPromotion.findMany({ where: { productIds: { has: dropId } }, select: { id: true, productIds: true } })) {
                await tx.hospitalityPromotion.update({
                    where: { id: promo.id },
                    data: { productIds: [...new Set(promo.productIds.map((id) => (id === dropId ? keepId : id)))] }
                });
            }
            await tx.hospitalityProduct.updateMany({ where: { upsellId: dropId }, data: { upsellId: keepId } });
            await tx.hospitalityPriceOverride.deleteMany({ where: { productId: dropId } });
            await tx.hospitalityAreaOverride.deleteMany({ where: { productId: dropId } });
            await tx.hospitalityProduct.delete({ where: { id: dropId } });
            await tx.hospitalityCatalogChange.create({
                data: {
                    kind: "merge",
                    actorId: actor.device ? null : actor.id,
                    actorName: actor.name,
                    payload: { keepId, dropId, names: both.map((p) => p.name) } as Prisma.InputJsonValue
                }
            });
        },
        { timeout: 60_000 }
    );
    publishHospitalityChange({ venueId: null, actorId: actor.id, topic: "menu" });
}

/** One product whose price or sold-out mark at the target would change. */
export interface VenueCopyRow {
    readonly productId: string;
    readonly name: string;
    /** The target's own price now (null: the menu's), and what it becomes. */
    readonly fromPrice: number | null;
    readonly toPrice: number | null;
    readonly fromAvailable: boolean;
    readonly toAvailable: boolean;
}

/** What copying `sourceId`'s own prices and sold-out marks to `targetId` would change. */
export async function previewVenueCopy(sourceId: string, targetId: string): Promise<VenueCopyRow[]> {
    if (sourceId === targetId) throw new HospitalityRefusal("venueCopy.same_venue");
    const [source, target] = await Promise.all([
        prisma.hospitalityPriceOverride.findMany({ where: { venueId: sourceId }, select: { productId: true, price: true, available: true }, take: 10_000 }),
        prisma.hospitalityPriceOverride.findMany({ where: { venueId: targetId }, select: { productId: true, price: true, available: true }, take: 10_000 })
    ]);
    const theirs = new Map(source.map((o) => [o.productId, o]));
    const mine = new Map(target.map((o) => [o.productId, o]));
    const ids = [...new Set([...theirs.keys(), ...mine.keys()])];
    const names = new Map(
        (await prisma.hospitalityProduct.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((p) => [p.id, p.name])
    );
    return ids.flatMap((productId) => {
        const name = names.get(productId);
        if (name === undefined) return [];
        const from = mine.get(productId);
        const to = theirs.get(productId);
        const row = {
            productId,
            name,
            fromPrice: from?.price ?? null,
            toPrice: to?.price ?? null,
            fromAvailable: from?.available ?? true,
            toAvailable: to?.available ?? true
        };
        return row.fromPrice === row.toPrice && row.fromAvailable === row.toAvailable ? [] : [row];
    });
}

const copySteps = z.array(
    z.object({ productId: z.string(), fromPrice: z.number().int().nullable(), toPrice: z.number().int().nullable(), fromAvailable: z.boolean(), toAvailable: z.boolean() })
);

/**
 * Applies the copy exactly as previewed: `seen` is the list the person looked
 * at, and a target row that moved since refuses the whole copy, to be
 * previewed again.
 */
export async function applyVenueCopy(
    sourceId: string,
    targetId: string,
    seen: readonly VenueCopyRow[],
    actor: Actor
): Promise<{ changed: number; changeId: string | null }> {
    const plan = await previewVenueCopy(sourceId, targetId);
    const key = (r: Pick<VenueCopyRow, "productId" | "fromPrice" | "toPrice" | "fromAvailable" | "toAvailable">) =>
        `${r.productId}:${r.fromPrice}:${r.toPrice}:${r.fromAvailable}:${r.toAvailable}`;
    const wanted = new Set(seen.map(key));
    if (plan.length !== seen.length || plan.some((r) => !wanted.has(key(r)))) throw new HospitalityRefusal("venueCopy.moved");
    if (plan.length === 0) return { changed: 0, changeId: null };
    const changeId = await prisma.$transaction(
        async (tx) => {
            for (const r of plan) {
                await tx.hospitalityPriceOverride.upsert({
                    where: { venueId_productId: { venueId: targetId, productId: r.productId } },
                    create: { venueId: targetId, productId: r.productId, price: r.toPrice, available: r.toAvailable },
                    update: { price: r.toPrice, available: r.toAvailable }
                });
            }
            const row = await tx.hospitalityCatalogChange.create({
                data: {
                    kind: "venueCopy",
                    actorId: actor.device ? null : actor.id,
                    actorName: actor.name,
                    payload: { sourceId, targetId, steps: plan } as unknown as Prisma.InputJsonValue
                },
                select: { id: true }
            });
            return row.id;
        },
        { timeout: 60_000 }
    );
    publishHospitalityChange({ venueId: targetId, actorId: actor.id, topic: "menu" });
    return { changed: plan.length, changeId };
}

/** Puts a copy back, once; a product edited at the target since keeps the edit. */
export async function undoVenueCopy(changeId: string, actor: Actor): Promise<{ reverted: number }> {
    const result = await prisma
        .$transaction(async (tx) => {
            const change = await tx.hospitalityCatalogChange.findUnique({ where: { id: changeId }, select: { kind: true, payload: true } });
            if (!change || change.kind !== "venueCopy") throw new HospitalityRefusal("prices.undoGone");
            const payload = (change.payload ?? {}) as { targetId?: string; steps?: unknown };
            const steps = copySteps.safeParse(payload.steps);
            if (!steps.success || !payload.targetId) throw new HospitalityRefusal("prices.undoGone");
            let reverted = 0;
            for (const s of steps.data) {
                const done = await tx.hospitalityPriceOverride.updateMany({
                    where: { venueId: payload.targetId, productId: s.productId, price: s.toPrice, available: s.toAvailable },
                    data: { price: s.fromPrice, available: s.fromAvailable }
                });
                reverted += done.count;
            }
            await tx.hospitalityCatalogChange.create({
                data: {
                    kind: "venueCopy.undo",
                    revertsId: changeId,
                    actorId: actor.device ? null : actor.id,
                    actorName: actor.name,
                    payload: { count: reverted } as Prisma.InputJsonValue
                }
            });
            return { reverted, targetId: payload.targetId };
        })
        .catch((caught: unknown) => {
            if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002") throw new HospitalityRefusal("prices.undoDone");
            throw caught;
        });
    publishHospitalityChange({ venueId: result.targetId, actorId: actor.id, topic: "menu" });
    return { reverted: result.reverted };
}
