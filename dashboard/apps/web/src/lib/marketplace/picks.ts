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
import { listOrgsByIds, orgIdsWhere, requireOrgPermission } from "@/lib/orgs/org-service";
import { takesTypedModels } from "@/lib/polar/models";
import { picksFor } from "@/lib/marketplace/picks-read";
import { ownerKeyOf, type PickScope } from "@/lib/marketplace/pick-scope";
import { pickTarget, type PickTarget } from "@/lib/marketplace/pick-provider";
import type { MarketCard } from "@/lib/marketplace/search";
import type { SessionUser } from "@/lib/session";

/** The organization permission that lets somebody offer models to its members. */
export const ORG_MODELS_PERMISSION = "settings.manage";

const providers = {
    slugForPrefix: (prefix: string) => modelProviders().find(entry => entry.modelPrefix === prefix)?.slug ?? null,
    takesTypedModels
};

export function targetOf(entry: { id: string; source: string; modelId: string }): PickTarget | null {
    return pickTarget(entry, providers);
}

/** Refuses a caller the scope does not belong to; otherwise the row owner. */
export async function authorizeScope(
    user: SessionUser,
    scope: PickScope
): Promise<{ ownerKey: string; userId: string | null; orgId: string | null }> {
    if (!(await polarAccessFor(user.id)).use) throw new Error("Polar is not available to this account");
    const ownerKey = ownerKeyOf(scope, user.id);
    if (scope.kind === "instance") {
        if (!user.isAdmin) throw new Error("Only an administrator can add models for the deployment");
        return { ownerKey, userId: null, orgId: null };
    }
    if (scope.kind === "org") {
        await requireOrgPermission({ id: user.id, isAdmin: user.isAdmin }, scope.orgId, ORG_MODELS_PERMISSION);
        return { ownerKey, userId: null, orgId: scope.orgId };
    }
    return { ownerKey, userId: user.id, orgId: null };
}

/** The organizations this person may add models for, named. Their own
 *  memberships only: an instance administrator manages the deployment's list
 *  from Management, not every organization's from here. */
export async function offeredOrgs(user: SessionUser): Promise<{ id: string; name: string }[]> {
    return listOrgsByIds(await orgIdsWhere({ id: user.id, isAdmin: false }, ORG_MODELS_PERMISSION));
}

export interface MarketItem extends MarketCard {
    /** What chat would call it, or null when chat cannot reach this model. */
    use: { provider: string; providerName: string; model: string; hasKey: boolean } | null;
    /** Whether it is on the list of the scope being viewed. */
    added: boolean;
}

/** The cards with, for this viewer, whether chat reaches them, whether they
 *  hold a key for it, and whether the scope in view already lists them. */
export async function cardsFor(user: SessionUser, scope: PickScope, cards: MarketCard[]): Promise<MarketItem[]> {
    if (cards.length === 0) return [];
    const [sources, picked] = await Promise.all([
        polarKeySources(user.id).catch(() => new Map<string, string>()),
        prisma.modelMarketPick.findMany({
            where: { ownerKey: ownerKeyOf(scope, user.id), entryId: { in: cards.map(card => card.id) } },
            select: { entryId: true }
        })
    ]);
    const added = new Set(picked.map(row => row.entryId));
    return cards.map(card => {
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

export async function removePick(user: SessionUser, scope: PickScope, entryId: string): Promise<void> {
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
    return rows.map(row => ({ ...row, providerName: modelProviderName(row.provider) }));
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
    const covered = (await picksFor(user.id)).some(pick => pick.provider === target.provider && pick.model === target.model);
    return covered ? target : addPick(user, { kind: "account" }, entryId);
}
