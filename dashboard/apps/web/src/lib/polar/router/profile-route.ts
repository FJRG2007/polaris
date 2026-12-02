/**
 * What a routed call asks of the routing: which profile and strategy its
 * model id names (`auto`, `auto:<strategy>`, `auto:<profile>`), what the call
 * needs of a model, how its task type biases the weights, and which model the
 * conversation is already on. And the order a profile puts its candidates in.
 *
 * Server-only.
 */

import { isFreeModel } from "@/lib/polar/credit";
import { coolingOf } from "@/lib/polar/router/health";
import { statsOf } from "@/lib/polar/router/stats";
import type { PolarModelOption } from "@/lib/polar/models";
import { NO_NEEDS, readsImages, supportsTools, type CallNeeds } from "@/lib/polar/router/capabilities";
import { HANDOFF_WINDOW_MS, lastAnswerer, stillSticky, type StickyModel } from "@/lib/polar/router/sticky";
import { rankCandidates, type Candidate, type RankRequest, type TaskType } from "@/lib/polar/router/scoring";
import {
    STICKY_MINUTES_DEFAULT,
    TASK_SHARE_DEFAULT,
    parseRouteAlias,
    resolveRouteAlias,
    type PolarRouting,
    type RouteProfile,
    type RouteStrategy
} from "@/lib/polar/routing";

/** What a caller knows of a call before it is routed. */
export interface RouteAsk {
    /** The conversation it continues: a thread, an API conversation. */
    conversation?: string | null;
    taskType?: TaskType;
    needs?: CallNeeds;
    /** "chat", "helper", "api", ... */
    surface?: string;
}

/** A call's routing, decided. */
export interface RouteRequest {
    profile: RouteProfile;
    strategy: RouteStrategy;
    task: TaskType;
    taskShare: number;
    needs: CallNeeds;
    /** The model the conversation sticks to, within the routing's window. */
    sticky: StickyModel | null;
    /** The model that answered the conversation last (for a day), for the
     *  handoff note; null when the note is off. */
    previous: StickyModel | null;
    conversation: string | null;
    surface: string;
}

/** Most candidates a ranking reorders; the rest keep Automatic's order behind them. */
export const RANKED_MOST = 16;

/** The conversation's last answerer, for stickiness and the handoff note. */
export async function conversationModels(
    userId: string,
    routing: Pick<PolarRouting, "stickyMinutes" | "handoffNote">,
    conversation: string | null | undefined,
    now = Date.now()
): Promise<{ sticky: StickyModel | null; previous: StickyModel | null }> {
    if (!conversation) return { sticky: null, previous: null };
    const minutes = routing.stickyMinutes ?? STICKY_MINUTES_DEFAULT;
    const handoff = routing.handoffNote ?? true;
    const window = Math.max(handoff ? HANDOFF_WINDOW_MS : 0, minutes * 60_000);
    const last = await lastAnswerer(userId, conversation, window, now);
    return {
        sticky: stillSticky(last, minutes, now) ? last : null,
        previous: handoff ? last : null
    };
}

/** The routing a model id asks for, or "unknown_profile" for an `auto:<name>`
 *  naming no profile this routing has. A model id that is not an alias - the
 *  Automatic choice of an older client - is the active profile. */
export async function routeRequestFor(
    userId: string,
    routing: PolarRouting,
    modelId: string,
    ask: RouteAsk = {},
    now = Date.now()
): Promise<RouteRequest | "unknown_profile"> {
    const alias = parseRouteAlias(modelId) ?? { kind: "active" as const };
    const resolved = resolveRouteAlias(routing, alias);
    if (!resolved) return "unknown_profile";
    const { sticky, previous } = await conversationModels(userId, routing, ask.conversation, now);
    return {
        profile: resolved.profile,
        strategy: resolved.strategy,
        task: ask.taskType ?? "auto",
        taskShare: routing.taskShare ?? TASK_SHARE_DEFAULT,
        needs: ask.needs ?? NO_NEEDS,
        sticky,
        previous,
        conversation: ask.conversation ?? null,
        surface: ask.surface ?? "chat"
    };
}

/** A model option as the ranking reads it. */
export function candidateOf(option: PolarModelOption, now = Date.now()): Candidate {
    const cooling = coolingOf({ provider: option.provider, model: option.model }, isFreeModel(option), now);
    return {
        provider: option.provider,
        model: option.model,
        contextTokens: option.providerContextTokens ?? option.contextTokens,
        reasoning: option.reasoning,
        tools: supportsTools(option),
        vision: readsImages(option),
        costInput: option.costInput,
        costOutput: option.costOutput,
        free: isFreeModel(option),
        headroom: cooling ? 0 : 1
    };
}

/**
 * `items` in the order a call routed by `request` asks them: the first
 * `RANKED_MOST` ranked by the strategy (`scoring.ts`), the rest behind them as
 * they came; then the conversation's sticky model, when it is among them, moved
 * to the front. Pure apart from `random` and the stats it reads.
 */
export function orderForRoute<T>(
    items: readonly T[],
    optionOf: (item: T) => PolarModelOption,
    request: Pick<RouteRequest, "strategy" | "task" | "taskShare" | "sticky"> & { pool: RouteProfile["pool"] },
    random: () => number = Math.random
): T[] {
    const rank: RankRequest = {
        strategy: request.strategy,
        task: request.task,
        taskShare: request.taskShare,
        pool: request.pool,
        random
    };
    const head = items.slice(0, RANKED_MOST);
    const ranked = [
        ...rankCandidates(head, (item) => {
            const option = optionOf(item);
            return { candidate: candidateOf(option), stats: statsOf(option.provider, option.model) };
        }, rank),
        ...items.slice(RANKED_MOST)
    ];
    const sticky = request.sticky;
    if (!sticky) return ranked;
    const at = ranked.findIndex((item) => {
        const option = optionOf(item);
        return option.provider === sticky.provider && option.model === sticky.model;
    });
    if (at <= 0) return ranked;
    return [ranked[at]!, ...ranked.slice(0, at), ...ranked.slice(at + 1)];
}
