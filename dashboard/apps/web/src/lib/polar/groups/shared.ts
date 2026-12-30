/**
 * Model groups: a named, ordered list of models picked like one model.
 *
 * `fallback` asks the members in the order written; `rotation` spreads runs
 * over them. Either way the router walks on when one is refused
 * (`router/chain.ts`: rate limit, empty balance, rejected key, a window the
 * call does not fit) and passes over one that is still cooling down
 * (`router/health.ts`). A group holds which models and which stored key ids,
 * never a credential.
 *
 * The behavior follows OpenRouter's model fallbacks
 * (openrouter.ai/docs/guides/routing/model-fallbacks) and LiteLLM's router
 * groups with cooldowns (docs.litellm.ai/docs/routing).
 *
 * Client-safe and pure.
 */

import { z } from "zod";
import { FALLBACKS_MOST, routeTargetSchema, targetKey, type RouteTarget } from "@/lib/polar/routing";

/** The provider a group is picked under, in every model picker. */
export const MODEL_GROUP_PROVIDER = "group";

export const GROUP_MODES = ["fallback", "rotation"] as const;
export type GroupMode = (typeof GROUP_MODES)[number];

export const GROUPS_MOST = 30;
export const GROUP_NAME_MOST = 40;
export const GROUP_MEMBERS_MOST = FALLBACKS_MOST;
export const GROUP_USD_MOST = 1_000_000;
/** The column is a 32-bit integer. */
export const GROUP_TOKENS_MOST = 2_000_000_000;

export const groupMembersSchema = z
    .array(routeTargetSchema)
    .min(1)
    .max(GROUP_MEMBERS_MOST)
    .superRefine((list, context) => {
        const seen = new Set<string>();
        list.forEach((member, index) => {
            const key = targetKey(member);
            // A group inside a group would be a way round its cap.
            if (member.provider === MODEL_GROUP_PROVIDER || seen.has(key)) {
                context.addIssue({ code: "custom", path: [index], message: "member" });
            }
            seen.add(key);
        });
    });

export const groupInputSchema = z
    .object({
        name: z.string().trim().min(1).max(GROUP_NAME_MOST),
        mode: z.enum(GROUP_MODES),
        members: groupMembersSchema,
        monthlyUsd: z.number().positive().max(GROUP_USD_MOST).nullable(),
        monthlyTokens: z.number().int().positive().max(GROUP_TOKENS_MOST).nullable()
    })
    .strict();
export type GroupInput = z.infer<typeof groupInputSchema>;

export interface ModelGroup {
    id: string;
    name: string;
    mode: GroupMode;
    members: RouteTarget[];
    monthlyUsd: number | null;
    monthlyTokens: number | null;
}

/** What a group has used this month. */
export interface GroupSpend {
    usd: number;
    tokens: number;
}

/** Which of a group's limits its month has reached, or null. */
export function groupCapReached(
    group: Pick<ModelGroup, "monthlyUsd" | "monthlyTokens">,
    spend: GroupSpend
): "usd" | "tokens" | null {
    if (group.monthlyUsd !== null && spend.usd >= group.monthlyUsd) return "usd";
    if (group.monthlyTokens !== null && spend.tokens >= group.monthlyTokens) return "tokens";
    return null;
}

/** `list` starting at `turn`, the ones before it moved to the end. */
export function rotated<T>(list: readonly T[], turn: number): T[] {
    if (list.length === 0) return [];
    const at = turn % list.length;
    return [...list.slice(at), ...list.slice(0, at)];
}
