/**
 * Who owns the catalog. Categories, shared option sets, products, stock items,
 * suppliers and the menu's change log belong to a shelf (lib/shelf): `orgId` is
 * an organization's, null is the shelf of the venues with no organization
 * (also every row written before rows had owners and not yet backfilled).
 *
 * The `prisma` exported here is the client every Hospitality file that touches
 * those tables uses: it adds the current owner to every filter and every new
 * row. The current owner is, in order: the venue the work names
 * (`inVenueCatalog`, `adoptVenueCatalog`), else the caller's open shelf
 * (`asCatalogOwner`), else the no-organization shelf. Outside any of them an
 * organization's catalog is therefore unreachable.
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { prisma as base } from "@polaris/db";

export type CatalogOwner = string | null;

export const OWNED_MODELS = [
    "hospitalityCategory",
    "hospitalityModifierSet",
    "hospitalityProduct",
    "hospitalityStockItem",
    "hospitalitySupplier",
    "hospitalityCatalogChange"
] as const;

const scope = new AsyncLocalStorage<{ owner: CatalogOwner }>();

export const catalogOwner = (): CatalogOwner => scope.getStore()?.owner ?? null;

/** Runs `work` on one owner's catalog. */
export function asCatalogOwner<T>(owner: CatalogOwner, work: () => T): T {
    return scope.run({ owner }, work);
}

export async function venueCatalogOwner(venueId: string): Promise<CatalogOwner> {
    // Fails closed: a venue that cannot be read lends no organization's catalog.
    const venue = await base.hospitalityVenue?.findFirst?.({ where: { id: venueId }, select: { orgId: true } });
    return venue?.orgId ?? null;
}

/** Runs `work` on the catalog a venue sells. The caller has already checked the venue is theirs to work in. */
export async function inVenueCatalog<T>(venueId: string, work: () => PromiseLike<T>): Promise<T> {
    const owner = await venueCatalogOwner(venueId);
    return scope.run({ owner }, async () => await work());
}

/** `inVenueCatalog` for work that names only its check. */
export async function inOrderCatalog<T>(orderId: string, work: () => PromiseLike<T>): Promise<T> {
    const order = await base.hospitalityOrder?.findFirst?.({ where: { id: orderId }, select: { venueId: true } });
    return order ? inVenueCatalog(order.venueId, work) : await work();
}

/** Moves the rest of the current work to the catalog of a venue its input names, once it passed the reach check. */
export async function adoptVenueCatalog(venueId: string): Promise<void> {
    const store = scope.getStore();
    if (store) store.owner = await venueCatalogOwner(venueId);
}

type Args = { where?: object; data?: object | object[]; create?: object } | undefined;
type Method = (args?: unknown) => unknown;

const FILTERED = new Set(["findMany", "findFirst", "findFirstOrThrow", "findUnique", "findUniqueOrThrow", "count", "aggregate", "groupBy", "update", "updateMany", "delete", "deleteMany", "upsert"]);

function owned(args: Args, method: string): unknown {
    const orgId = catalogOwner();
    if (method === "create") return { ...args, data: { ...args?.data, orgId } };
    if (method === "createMany") return { ...args, data: [args?.data ?? []].flat().map((row) => ({ ...row, orgId })) };
    if (!FILTERED.has(method)) return args;
    return { ...args, where: { ...args?.where, orgId }, ...(method === "upsert" ? { create: { ...args?.create, orgId } } : {}) };
}

function scopedModel<M extends object>(model: M): M {
    return new Proxy(model, {
        get(target, key) {
            const value = Reflect.get(target, key) as unknown;
            if (typeof value !== "function" || typeof key !== "string") return value;
            return (args?: unknown) => (value as Method).call(target, owned(args as Args, key));
        }
    });
}

function scopedClient<C extends object>(client: () => C): C {
    return new Proxy({} as C, {
        get(_, key) {
            const real = client();
            const value = Reflect.get(real, key) as unknown;
            if ((OWNED_MODELS as readonly unknown[]).includes(key)) return value && scopedModel(value as object);
            if (typeof value !== "function") return value;
            if (key !== "$transaction") return (value as Method).bind(real);
            return (work: unknown, ...rest: unknown[]) =>
                (value as (...all: unknown[]) => unknown).call(
                    real,
                    typeof work === "function" ? (tx: object) => (work as (tx: object) => unknown)(scopedClient(() => tx)) : work,
                    ...rest
                );
        }
    });
}

/** The database client with every catalog table held to the current owner. */
export const prisma: typeof base = scopedClient(() => base);
