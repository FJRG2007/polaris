/**
 * One change to several products picked on the menu (move to a category, sold
 * out or back on at a venue, a tax class, selling hours, the station their lines
 * print at, shared option group sets attached or taken off), in one transaction,
 * kept in the menu's trail (HospitalityCatalogChange, kind "edit") with what
 * each product had before - which is what Undo reads. Prices change through
 * `applyBulkPrice` (lib/catalog), which previews and undoes the same way.
 *
 * Server-only.
 */

import { z } from "zod";
import type { Actor } from "./audit";
import { Prisma } from "@polaris/db";
import { prisma } from "./catalog-owner";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import type { BulkEditInput } from "../model/schemas";
import { nextSets } from "../model/modifiers";

const editBefore = z.array(
    z.object({
        id: z.string(),
        categoryId: z.string(),
        taxClass: z.string().nullable(),
        schedule: z.unknown(),
        /** Missing on a change recorded before stations could be set in bulk. */
        station: z.string().nullable().optional(),
        /** Missing on a change recorded before shared sets could be attached in bulk. */
        modifierSets: z.array(z.string()).optional(),
        venueAvailable: z.boolean().nullable()
    })
);

type ProductFields = Prisma.HospitalityProductUncheckedUpdateManyInput;

/** The most shared sets one product uses, as the product form allows. */
const MAX_SETS = 10;

const jsonOrNull = (value: unknown) => (value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue));

/** Applies `input` to every product it names; availability is the venue's, as the menu's own sold-out button sets it. */
export async function applyBulkEdit(input: BulkEditInput, actor: Actor): Promise<{ changed: number; changeId: string }> {
    const ids = [...new Set(input.ids)];
    const venueId = input.available !== undefined ? (input.venueId ?? null) : null;
    const changeId = await prisma.$transaction(
        async (tx) => {
            if (input.categoryId && !(await tx.hospitalityCategory.findUnique({ where: { id: input.categoryId }, select: { id: true } })))
                throw new HospitalityRefusal("bulkEdit.categoryGone");
            const attach = [...new Set(input.attachSets ?? [])];
            const detach = [...new Set(input.detachSets ?? [])];
            if (attach.length > 0 && (await tx.hospitalityModifierSet.count({ where: { id: { in: attach } } })) !== attach.length)
                throw new HospitalityRefusal("bulkEdit.setGone");
            const rows = await tx.hospitalityProduct.findMany({
                where: { id: { in: ids } },
                select: { id: true, categoryId: true, taxClass: true, schedule: true, station: true, modifierSets: true }
            });
            if (rows.length !== ids.length) throw new HospitalityRefusal("menu.productGone");
            const own = venueId
                ? await tx.hospitalityPriceOverride.findMany({ where: { venueId, productId: { in: ids } }, select: { productId: true, available: true } })
                : [];
            const venueAvailable = new Map(own.map((o) => [o.productId, o.available]));
            const before = rows.map((r) => ({
                id: r.id,
                categoryId: r.categoryId,
                taxClass: r.taxClass,
                schedule: r.schedule,
                station: r.station,
                modifierSets: r.modifierSets,
                venueAvailable: venueAvailable.get(r.id) ?? null
            }));
            const data: ProductFields = {
                ...(input.categoryId ? { categoryId: input.categoryId } : {}),
                ...(input.taxClass !== undefined ? { taxClass: input.taxClass } : {}),
                ...(input.schedule !== undefined ? { schedule: jsonOrNull(input.schedule) } : {}),
                ...(input.station !== undefined ? { station: input.station } : {})
            };
            if (Object.keys(data).length > 0) await tx.hospitalityProduct.updateMany({ where: { id: { in: ids } }, data });
            if (attach.length > 0 || detach.length > 0) {
                const next = new Map(rows.map((r) => [r.id, nextSets(r.modifierSets, attach, detach)]));
                if ([...next.values()].some((sets) => sets.length > MAX_SETS)) throw new HospitalityRefusal("bulkEdit.tooManySets");
                for (const r of rows) {
                    const sets = next.get(r.id)!;
                    if (sets.join() !== r.modifierSets.join()) await tx.hospitalityProduct.update({ where: { id: r.id }, data: { modifierSets: sets } });
                }
            }
            if (venueId && input.available !== undefined) {
                for (const productId of ids) {
                    await tx.hospitalityPriceOverride.upsert({
                        where: { venueId_productId: { venueId, productId } },
                        create: { venueId, productId, available: input.available },
                        update: { available: input.available }
                    });
                }
            }
            const { ids: _ids, ...set } = input;
            const row = await tx.hospitalityCatalogChange.create({
                data: {
                    kind: "edit",
                    actorId: actor.device ? null : actor.id,
                    actorName: actor.name,
                    payload: { set, venueId, before } as unknown as Prisma.InputJsonValue
                },
                select: { id: true }
            });
            return row.id;
        },
        { timeout: 60_000 }
    );
    publishHospitalityChange({ venueId, actorId: actor.id, topic: "menu" });
    return { changed: ids.length, changeId };
}

/**
 * Puts a bulk edit back, once: each field goes back only where the product
 * still has what the edit gave it, so anything edited since keeps the edit.
 * The undo is a record of its own, unique per change, so two people pressing
 * Undo together revert it once.
 */
export async function undoBulkEdit(changeId: string, actor: Actor): Promise<{ reverted: number }> {
    const result = await prisma
        .$transaction(
            async (tx) => {
                const change = await tx.hospitalityCatalogChange.findUnique({ where: { id: changeId }, select: { kind: true, payload: true } });
                if (!change || change.kind !== "edit") throw new HospitalityRefusal("prices.undoGone");
                const payload = (change.payload ?? {}) as { set?: Omit<BulkEditInput, "ids">; venueId?: string | null; before?: unknown };
                const before = editBefore.safeParse(payload.before);
                if (!before.success || !payload.set) throw new HospitalityRefusal("prices.undoGone");
                const set = payload.set;
                const now = await tx.hospitalityProduct.findMany({
                    where: { id: { in: before.data.map((b) => b.id) } },
                    select: { id: true, categoryId: true, taxClass: true, schedule: true, station: true, modifierSets: true }
                });
                const current = new Map(now.map((p) => [p.id, p]));
                // A set deleted since the edit is not put back on anything.
                const putBack = [...new Set(before.data.flatMap((b) => b.modifierSets ?? []))];
                const liveSets = new Set(
                    putBack.length > 0 ? (await tx.hospitalityModifierSet.findMany({ where: { id: { in: putBack } }, select: { id: true } })).map((m) => m.id) : []
                );
                let reverted = 0;
                for (const b of before.data) {
                    const p = current.get(b.id);
                    if (!p) continue;
                    const data: ProductFields = {};
                    if (set.categoryId && p.categoryId === set.categoryId) data.categoryId = b.categoryId;
                    if (set.taxClass !== undefined && p.taxClass === set.taxClass) data.taxClass = b.taxClass;
                    if (set.schedule !== undefined && JSON.stringify(p.schedule ?? null) === JSON.stringify(set.schedule ?? null)) data.schedule = jsonOrNull(b.schedule);
                    if (set.station !== undefined && b.station !== undefined && p.station === set.station) data.station = b.station;
                    if (b.modifierSets && (set.attachSets?.length || set.detachSets?.length)) {
                        // Only what the edit did is taken back: a set attached since, or one removed since, stays as it is now.
                        const added = (set.attachSets ?? []).filter((id) => !b.modifierSets!.includes(id));
                        const removed = (set.detachSets ?? []).filter((id) => b.modifierSets!.includes(id));
                        const untouched = p.modifierSets.join() === nextSets(b.modifierSets, set.attachSets, set.detachSets).join();
                        const sets = (untouched ? b.modifierSets : nextSets(p.modifierSets, removed, added)).filter((id) => p.modifierSets.includes(id) || liveSets.has(id)).slice(0, MAX_SETS);
                        if (sets.join() !== p.modifierSets.join()) data.modifierSets = sets;
                    }
                    if (Object.keys(data).length > 0) await tx.hospitalityProduct.updateMany({ where: { id: b.id }, data });
                    if (set.available !== undefined && payload.venueId) {
                        await tx.hospitalityPriceOverride.updateMany({
                            where: { venueId: payload.venueId, productId: b.id, available: set.available },
                            data: { available: b.venueAvailable ?? true }
                        });
                    }
                    reverted++;
                }
                await tx.hospitalityCatalogChange.create({
                    data: {
                        kind: "edit.undo",
                        revertsId: changeId,
                        actorId: actor.device ? null : actor.id,
                        actorName: actor.name,
                        payload: { count: reverted } as Prisma.InputJsonValue
                    }
                });
                return { reverted, venueId: payload.venueId ?? null };
            },
            { timeout: 60_000 }
        )
        .catch((caught: unknown) => {
            // Two undos at once: the second one's record collides on revertsId.
            if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002") throw new HospitalityRefusal("prices.undoDone");
            throw caught;
        });
    publishHospitalityChange({ venueId: result.venueId, actorId: actor.id, topic: "menu" });
    return { reverted: result.reverted };
}
