/**
 * Which model answers a Polar turn, and what it hands on to when it cannot.
 *
 * One answer for every place Polar is asked: the Polar panel, an `@polar` in a
 * chat or a task comment. They used to plan differently - a mention always went
 * to Automatic, which plans only keys, so a person whose Polar answered on their
 * own Claude subscription (or on the model they picked) got "I couldn't answer
 * that just now" in Chat while the panel answered fine.
 */

import { prisma } from "@polaris/db";
import type { PolarAccess } from "@/lib/polar/access";
import { polarRouting } from "@/lib/polar/router/store";
import type { TurnSignals } from "@/lib/polar/automatic";
import { polarAgentDefault } from "@/lib/polar/agents/defaults";
import { pinnedByHand, turnStandIns } from "@/lib/polar/turn-fallback";
import { agentTurnChoices, polarTurnChoices, type AgentWork } from "@/lib/polar/agents/shared";
import {
    automaticChoice,
    isAutomatic,
    modelChoiceSchema,
    withoutKeyOwner,
    type ModelChoice
} from "@/lib/polar/shared";
import {
    followedBy,
    polarModelOptions,
    resolvePolarModel,
    sameModelElsewhere,
    type ModelRefusal,
    type ResolvedModel
} from "@/lib/polar/models";
import type { RouteAsk } from "@/lib/polar/router/profile-route";

export interface TurnPlan {
    resolved: ResolvedModel;
    /** The choice that resolved first. */
    choice: ModelChoice;
    /** The model asked for when it no longer exists and the first usable one stood in. */
    fellBackFrom: string | null;
    /** Set when the model asked for is one the company rules do not allow. */
    fellBackWhy?: "not_allowed";
    /** A model picked by hand that nothing else may answer for
     *  (`pinnedFallsBack` off): a refusal says so and where to change it. */
    keptToPick: boolean;
}

/**
 * Plan a turn for `picked`: the agent's or Polar's own model list first, the
 * first usable model when the picked one is gone, then the same model through
 * another provider and the turn's stand-ins (`turn-fallback.ts`).
 */
export async function planPolarTurn(
    userId: string,
    picked: ModelChoice,
    signals: TurnSignals,
    access: PolarAccess,
    agent: AgentWork | null = null,
    /** The conversation and what the turn needs of a model (`profile-route.ts`). */
    ask?: RouteAsk
): Promise<TurnPlan | ModelRefusal> {
    const resolve = (next: ModelChoice) =>
        ask
            ? resolvePolarModel(userId, next, signals, access, { ask })
            : resolvePolarModel(userId, next, signals, access);
    if (picked.keyOwner !== undefined) {
        const resolved = await resolve(picked);
        if (typeof resolved === "string") return resolved;
        return { resolved, choice: picked, fellBackFrom: null, keptToPick: false };
    }
    const polarWork = agent ? null : await polarAgentDefault(userId);
    const tries = agent ? agentTurnChoices(agent, picked) : polarTurnChoices(polarWork, picked);
    const listed = agent ?? polarWork;
    const keepsToList = listed?.modelPolicy === "required" && listed.models.length > 0;
    let choice: ModelChoice = tries[0] ?? picked;
    let resolved = await resolve(choice);
    for (const next of tries.slice(1)) {
        if (typeof resolved !== "string" || resolved === "group_limit") break;
        const attempt = await resolve(next);
        if (typeof attempt !== "string") {
            choice = next;
            resolved = attempt;
        }
    }
    let fellBackFrom: string | null = null;
    let fellBackWhy: "not_allowed" | undefined;
    if (resolved === "model_not_allowed") {
        const attempt = await resolve(automaticChoice(choice.intelligence));
        if (typeof attempt !== "string") {
            fellBackFrom = choice.model;
            fellBackWhy = "not_allowed";
            choice = automaticChoice(choice.intelligence);
            resolved = attempt;
        }
    }
    if (resolved === "unknown_model" && !keepsToList) {
        const first = (await polarModelOptions(userId, access))[0]?.models[0];
        if (first) {
            fellBackFrom = choice.model;
            choice = {
                ...withoutKeyOwner(choice),
                provider: first.provider,
                model: first.model,
                payer: null
            };
            resolved = await resolve(choice);
        }
    }
    if (typeof resolved === "string") return resolved;
    // A model group is its own list: nothing outside it stands in, so its
    // monthly limit holds.
    if (!resolved.automatic && resolved.routed?.steps[0]?.groupId) {
        return { resolved, choice, fellBackFrom, keptToPick: false };
    }
    const routing = pinnedByHand(picked, choice) ? await polarRouting(userId) : null;
    const later = turnStandIns(
        picked,
        tries,
        choice,
        keepsToList,
        automaticChoice(choice.intelligence),
        routing?.pinnedFallsBack ?? true
    );
    const others: ResolvedModel[] = [];
    const twin = resolved.automatic
        ? null
        : await sameModelElsewhere(userId, resolved.option, access);
    if (twin) others.push(twin);
    for (const next of later) {
        const attempt = await resolve(next);
        if (typeof attempt !== "string") others.push(attempt);
    }
    const keptToPick = routing !== null && !routing.pinnedFallsBack;
    // A model picked by hand and kept to itself is still handed on when it is
    // rate limited or overloaded, after it was retried: it could not answer at
    // all, and the answer says who did and why.
    const whenBusy: ResolvedModel[] = [];
    if (keptToPick && !keepsToList && !resolved.automatic) {
        const stand = await resolve(automaticChoice(choice.intelligence));
        if (typeof stand !== "string") whenBusy.push(stand);
    }
    return { resolved: followedBy(userId, resolved, others, whenBusy), choice, fellBackFrom, fellBackWhy, keptToPick };
}

/**
 * The model this person last talked to Polar with, which is what the panel
 * opens on; Automatic when they never picked one. One indexed read.
 */
export async function lastPolarChoice(userId: string): Promise<ModelChoice> {
    try {
        const row = await prisma.polarThread.findFirst({
            where: { userId, NOT: { choice: { equals: null as never } } },
            orderBy: { updatedAt: "desc" },
            select: { choice: true }
        });
        const parsed = modelChoiceSchema.safeParse(row?.choice);
        if (parsed.success && parsed.data.kind === "language") return parsed.data;
    } catch (error) {
        console.error("polar: could not read the last model choice", error);
    }
    return automaticChoice();
}

export { isAutomatic };
