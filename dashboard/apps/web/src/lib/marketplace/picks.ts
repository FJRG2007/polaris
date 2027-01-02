/**
 * Adding a marketplace model for a person, an organization or the whole
 * deployment, and the check each scope needs. The card says what the viewer
 * may do (`cardsFor`); the actions check the same rule again before writing,
 * so a hidden button and a refused call never disagree.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { polarAccessFor, polarKeySources } from "@/lib/polar/access";
import { modelProviderName } from "@/lib/agents/model-key-providers";
import { modelProviders } from "@/lib/agents/agent-providers";
import { orgIdsWhere, requireOrgPermission } from "@/lib/orgs/org-service";
import { takesTypedModels } from "@/lib/polar/models";
import { readyWhere } from "@/lib/marketplace/ready";
import { picksFor } from "@/lib/marketplace/picks-read";
import { ownerKeyOf, type PickScope } from "@/lib/marketplace/pick-scope";
import { pickTarget, type PickTarget } from "@/lib/marketplace/pick-provider";
import type { MarketCard } from "@/lib/marketplace/search";
import type { SessionUser } from "@/lib/session";
import type { OnlineChoice } from "@/lib/marketplace/online-choice";

/** The organization permission that lets somebody offer models to its members. */
export const ORG_MODELS_PERMISSION = "settings.manage";

const providers = {
    slugForPrefix: (prefix: string) =>
        modelProviders().find((entry) => entry.modelPrefix === prefix)?.slug ?? null,
    prefixForSlug: (slug: string) =>
        modelProviders().find((entry) => entry.slug === slug)?.modelPrefix ?? null,
    takesTypedModels
};

export function targetOf(entry: {
    id: string;
    source: string;
    modelId: string;
}): PickTarget | null {
    return pickTarget(entry, providers);
}

/** The catalog rows the providers a person holds serve (`ready.ts`). */
export function readyRows(held: Iterable<string>) {
    return readyWhere(held, providers);
}

/** Refuses a caller the scope does not belong to; otherwise the row owner. */
export async function authorizeScope(
    user: SessionUser,
    scope: PickScope
): Promise<{ ownerKey: string; userId: string | null; orgId: string | null }> {
    if (!(await polarAccessFor(user.id)).use)
        throw new Error("Polar is not available to this account");
    const ownerKey = ownerKeyOf(scope, user.id);
    if (scope.kind === "instance") {
        if (!user.isAdmin)
            throw new Error("Only an administrator can add models for the deployment");
        return { ownerKey, userId: null, orgId: null };
    }
    if (scope.kind === "org") {
        await requireOrgPermission(
            { id: user.id, isAdmin: user.isAdmin },
            scope.orgId,
            ORG_MODELS_PERMISSION
        );
        return { ownerKey, userId: null, orgId: scope.orgId };
    }
    return { ownerKey, userId: user.id, orgId: null };
}

/** Whether this person may add models for any organization at all, which is
 *  all the screen needs to decide to offer the choice. */
export async function offersOrgs(user: SessionUser): Promise<boolean> {
    return (await orgIdsWhere({ id: user.id, isAdmin: false }, ORG_MODELS_PERMISSION)).length > 0;
}

const SCOPE_PAGE = 30;

/** One page of those organizations, by name, for a picker that never holds the
 *  whole list. The cursor is the last organization's id. */
export async function searchOfferedOrgs(
    user: SessionUser,
    input: { query: string; cursor: string | null }
): Promise<{ items: { id: string; name: string }[]; next: string | null }> {
    const ids = await orgIdsWhere({ id: user.id, isAdmin: false }, ORG_MODELS_PERMISSION);
    if (ids.length === 0) return { items: [], next: null };
    const rows = await prisma.organization.findMany({
        where: {
            id: { in: ids },
            ...(input.query ? { name: { contains: input.query, mode: "insensitive" } } : {})
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: { id: true, name: true },
        take: SCOPE_PAGE + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {})
    });
    const items = rows.slice(0, SCOPE_PAGE);
    return { items, next: rows.length > SCOPE_PAGE ? (items[items.length - 1]?.id ?? null) : null };
}

export interface MarketItem extends MarketCard {
    /** What chat would call it, or null when chat cannot reach this model. */
    use: { provider: string; providerName: string; model: string; hasKey: boolean } | null;
    /** Whether it is on the list of the scope being viewed. */
    added: boolean;
    /** How many providers offer this model (`lib/marketplace/providers.ts`); absent where not asked. */
    providers?: number;
    /** The names of the first few of those providers, for their marks; absent where not asked. */
    providerNames?: string[];
    /** How this viewer can use it online: a provider they hold a key for, or the one to add; absent where not asked. */
    online?: OnlineChoice;
}

/** The cards with, for this viewer, whether chat reaches them, whether they
 *  hold a key for it, and whether the scope in view already lists them. */
export async function cardsFor(
    user: SessionUser,
    scope: PickScope,
    cards: MarketCard[],
    keySources?: Promise<ReadonlyMap<string, unknown>>
): Promise<MarketItem[]> {
    if (cards.length === 0) return [];
    const [sources, picked] = await Promise.all([
        keySources ?? polarKeySources(user.id).catch(() => new Map<string, string>()),
        prisma.modelMarketPick.findMany({
            where: {
                ownerKey: ownerKeyOf(scope, user.id),
                entryId: { in: cards.map((card) => card.id) }
            },
            select: { entryId: true }
        })
    ]);
    const added = new Set(picked.map((row) => row.entryId));
    return cards.map((card) => {
        const target = targetOf(card);
        return {
            ...card,
            use: target
                ? {
                      provider: target.provider,
                      providerName: modelProviderName(target.provider),
                      model: target.model,
                      hasKey: sources.has(target.provider)
                  }
                : null,
            added: added.has(card.id)
        };
    });
}

export async function addPick(
    user: SessionUser,
    scope: PickScope,
    entryId: string
): Promise<PickTarget> {
    const owner = await authorizeScope(user, scope);
    const entry = await prisma.modelMarketEntry.findUnique({
        where: { id: entryId },
        select: { id: true, source: true, modelId: true, name: true }
    });
    const target = entry ? targetOf(entry) : null;
    if (!entry || !target) throw new Error("This model cannot be used in chat");
    await prisma.modelMarketPick.upsert({
        where: { ownerKey_entryId: { ownerKey: owner.ownerKey, entryId } },
        create: {
            ownerKey: owner.ownerKey,
            userId: owner.userId,
            orgId: owner.orgId,
            entryId,
            provider: target.provider,
            model: target.model,
            name: entry.name.slice(0, 200),
            addedById: user.id
        },
        update: {}
    });
    return target;
}

export async function removePick(
    user: SessionUser,
    scope: PickScope,
    entryId: string
): Promise<void> {
    const owner = await authorizeScope(user, scope);
    await prisma.modelMarketPick.deleteMany({ where: { ownerKey: owner.ownerKey, entryId } });
}

export interface PickedModel {
    entryId: string;
    name: string;
    provider: string;
    providerName: string;
}

export async function listPicks(user: SessionUser, scope: PickScope): Promise<PickedModel[]> {
    const owner = await authorizeScope(user, scope);
    const rows = await prisma.modelMarketPick.findMany({
        where: { ownerKey: owner.ownerKey },
        orderBy: { createdAt: "desc" },
        select: { entryId: true, name: true, provider: true },
        take: 200
    });
    return rows.map((row) => ({ ...row, providerName: modelProviderName(row.provider) }));
}

/** Makes sure chat lists this model for the person: adds it to their own
 *  models unless a scope that covers them already does. */
export async function ensureUsable(user: SessionUser, entryId: string): Promise<PickTarget> {
    const entry = await prisma.modelMarketEntry.findUnique({
        where: { id: entryId },
        select: { id: true, source: true, modelId: true }
    });
    const target = entry ? targetOf(entry) : null;
    if (!target) throw new Error("This model cannot be used in chat");
    const covered = (await picksFor(user.id)).some(
        (pick) => pick.provider === target.provider && pick.model === target.model
    );
    return covered ? target : addPick(user, { kind: "account" }, entryId);
}
