"use server";

/**
 * The model marketplace for a person, an organization they administer or the
 * whole deployment. Every call names its scope and `lib/marketplace/picks.ts`
 * checks it; searching the public catalog needs only a signed-in account that
 * may use Polar.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { marketSearchSchema } from "@/lib/marketplace/search";
import { searchMarket } from "@/lib/marketplace/refresh";
import { pickScopeSchema } from "@/lib/marketplace/pick-scope";
import { polarChatHref } from "@/lib/polar/chat-link";
import { addPick, authorizeScope, cardsFor, ensureUsable, listPicks, removePick } from "@/lib/marketplace/picks";

const scoped = z.object({ scope: pickScopeSchema.default({ kind: "account" }) });
const entrySchema = scoped.extend({ entryId: z.string().min(1).max(300) });

export async function searchMarketAction(input: unknown) {
    const user = await requireUser();
    const { scope, ...search } = marketSearchSchema.extend(scoped.shape).parse(input);
    await authorizeScope(user, scope);
    const page = await searchMarket(search);
    return { items: await cardsFor(user, scope, page.items), nextCursor: page.nextCursor };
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
