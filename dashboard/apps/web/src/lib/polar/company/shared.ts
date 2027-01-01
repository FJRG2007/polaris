/**
 * What the Access screen and its actions pass each other. Safe in the browser.
 */

import { z } from "zod";
import * as rules from "./rules";

export const scopeSchema = z.discriminatedUnion("level", [
    z.object({ level: z.literal("instance") }),
    z.object({ level: z.literal("org"), ownerId: z.string().uuid() })
]);
export type AccessScope = z.infer<typeof scopeSchema>;

export const savePolicySchema = z.object({
    scopeType: z.enum(rules.SCOPE_TYPES),
    scopeId: z.string().uuid(),
    /** Null takes the group's rule away. */
    policy: rules.policySchema.nullable()
});

export const saveLimitSchema = z.object({
    scopeType: z.enum(rules.LIMIT_SCOPE_TYPES),
    scopeId: z.string().uuid(),
    provider: z.string().trim().max(120).default(""),
    model: z.string().trim().max(300).default(""),
    metric: z.enum(rules.METRICS),
    period: z.enum(rules.PERIODS),
    amount: z.number().positive().max(1e12)
});

export const decideSchema = z.object({
    id: z.string().uuid(),
    approve: z.boolean(),
    amount: z.number().positive().max(1e12).optional()
});

export interface GroupView {
    scopeType: rules.ScopeType;
    scopeId: string;
    name: string;
    policy: rules.Policy | null;
}

export interface LimitView {
    id: string;
    scopeType: rules.LimitScopeType;
    scopeId: string;
    name: string;
    provider: string;
    model: string;
    metric: rules.Metric;
    period: rules.Period;
    amount: number;
    /** The organization's pool this period; null where each person has their own. */
    used: number | null;
    unpriced: number;
}

export interface RequestView {
    id: string;
    who: string;
    metric: rules.Metric;
    period: rules.Period;
    amount: number;
}

export interface ProviderChoice {
    slug: string;
    name: string;
    models: { id: string; name: string }[];
}

export interface AccessPage {
    groups: GroupView[];
    limits: LimitView[];
    requests: RequestView[];
    agents: { id: string; name: string }[];
    people: { id: string; name: string }[];
    providers: ProviderChoice[];
}
