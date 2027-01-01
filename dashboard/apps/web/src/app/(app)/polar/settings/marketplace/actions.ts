"use server";

/**
 * The model marketplace for a person, an organization they administer or the
 * whole deployment. Every call names its scope and `lib/marketplace/picks.ts`
 * checks it; searching the public catalog needs only a signed-in account that
 * may use Polar.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { marketSearchSchema, marketWhere } from "@/lib/marketplace/search";
import { PLACE_ORDERS } from "@/lib/marketplace/place-order";
import { targetRefSchema } from "@/lib/polar/local-models/targets";
import { placeOfUser, rankedCards, rankedFor, runsWellIds } from "@/lib/marketplace/place-search";
import { searchMarket } from "@/lib/marketplace/refresh";
import { pickScopeSchema } from "@/lib/marketplace/pick-scope";
import { polarChatHref } from "@/lib/polar/chat-link";
import { marketFacets, type PlacedFacets } from "@/lib/marketplace/facets";
import { modelProvidersOf, providerSummaries } from "@/lib/marketplace/providers";
import { onlineChoices } from "@/lib/marketplace/online";
import { polarKeySources } from "@/lib/polar/access";
import {
    addPick,
    authorizeScope,
    cardsFor,
    ensureUsable,
    listPicks,
    readyRows,
    removePick,
    searchOfferedOrgs
} from "@/lib/marketplace/picks";

const scoped = z.object({ scope: pickScopeSchema.default({ kind: "account" }) });
const entrySchema = scoped.extend({ entryId: z.string().min(1).max(300) });

const searchSchema = marketSearchSchema.extend({
    ...scoped.shape,
    /** The machine the orders and "runs well" are about. */
    place: targetRefSchema.nullish(),
    order: z.enum(PLACE_ORDERS).nullish(),
    runsWell: z.boolean().nullish()
});

export async function searchMarketAction(input: unknown) {
    const user = await requireUser();
    const { scope, place: ref, order, runsWell, ...search } = searchSchema.parse(input);
    await authorizeScope(user, scope);
    const sources = polarKeySources(user.id).catch(() => new Map<string, string>());
    const ready = search.ready ? readyRows((await sources).keys()) : undefined;
    // A machine that is not the person's, or not measured, narrows and orders nothing.
    const place = ref ? await placeOfUser(user, ref) : null;
    const where = marketWhere(search, ready);
    const well = ref && place ? await runsWellIds(ref, place, where) : null;
    const narrowed = runsWell && well ? new Set(well) : null;
    let page;
    if (ref && place && order) {
        const ranked = await rankedFor(ref, place, order, where);
        page = await rankedCards(
            narrowed ? ranked.filter((entry) => narrowed.has(entry.id)) : ranked,
            search.cursor,
            search.take
        );
    } else {
        page = await searchMarket(
            search,
            ready,
            narrowed ? { id: { in: [...narrowed] } } : undefined
        );
    }
    const [items, providers, online] = await Promise.all([
        cardsFor(user, scope, page.items, sources),
        providerSummaries(page.items),
        sources.then((held) => onlineChoices(page.items, held))
    ]);
    return {
        items: items.map((item) => ({
            ...item,
            providers: providers[item.id]?.count ?? 0,
            providerNames: providers[item.id]?.names ?? [],
            online: online[item.id]
        })),
        nextCursor: page.nextCursor,
        /** How many of the matching models run well on the place, or null without one. */
        runsWell: well?.length ?? null
    };
}

/** The providers that offer a model, with what the router measured of each, for the model drawer. */
export async function marketProvidersAction(input: unknown) {
    const user = await requireUser();
    await authorizeScope(user, { kind: "account" });
    const { entryId } = z.object({ entryId: z.string().min(1).max(300) }).parse(input);
    return modelProvidersOf(entryId);
}

const scopeSearchSchema = z.object({
    query: z.string().trim().max(100).default(""),
    cursor: z.string().uuid().nullish()
});

/** The organizations this person may add models for, a page at a time and
 *  narrowed by name, for the scope picker. */
export async function searchScopesAction(input: unknown) {
    const user = await requireUser();
    await authorizeScope(user, { kind: "account" });
    const { query, cursor } = scopeSearchSchema.parse(input);
    return searchOfferedOrgs(user, { query, cursor: cursor ?? null });
}

/** What the filter bar offers: the catalog's own counts, and how many of its
 *  models this person's providers already serve. */
export async function marketFacetsAction(): Promise<PlacedFacets> {
    const user = await requireUser();
    await authorizeScope(user, { kind: "account" });
    // Sorted, so two people with the same providers ask the same question.
    return marketFacets(
        polarKeySources(user.id).then((held) => readyRows([...held.keys()].sort()))
    );
}

export async function listPicksAction(input: unknown) {
    const user = await requireUser();
    return listPicks(user, scoped.parse(input).scope);
}

export async function addPickAction(input: unknown): Promise<void> {
    const user = await requireUser();
    const { scope, entryId } = entrySchema.parse(input);
    await addPick(user, scope, entryId);
}

export async function removePickAction(input: unknown): Promise<void> {
    const user = await requireUser();
    const { scope, entryId } = entrySchema.parse(input);
    await removePick(user, scope, entryId);
}

/** Lists the model for the caller if chat does not already, and says where to open it. */
export async function openInChatAction(input: unknown): Promise<{ href: string }> {
    const user = await requireUser();
    const { entryId } = entrySchema.pick({ entryId: true }).parse(input);
    await authorizeScope(user, { kind: "account" });
    const target = await ensureUsable(user, entryId);
    return { href: polarChatHref(target.provider, target.model) };
}
