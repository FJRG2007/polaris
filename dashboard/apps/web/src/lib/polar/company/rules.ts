/**
 * The company rules as pure functions: what a policy allows, how the policies of
 * one person combine, and which spending limits apply to them.
 *
 * Groups (everyone, a team, a role) add up. An organization's own policy is the
 * ceiling over that. No policy at all allows everything.
 */

import { z } from "zod";
import { INTELLIGENCE_LEVELS, type Intelligence } from "@/lib/polar/shared";

export const FEATURES = ["chat", "code", "voice", "media", "agents", "computer"] as const;
export type Feature = (typeof FEATURES)[number];

export const SCOPE_TYPES = ["everyone", "org", "team", "role"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];
export const LIMIT_SCOPE_TYPES = [...SCOPE_TYPES, "user"] as const;
export type LimitScopeType = (typeof LIMIT_SCOPE_TYPES)[number];

/** The scope id of "everyone", and the counter owner of a pooled limit. */
export const NOBODY_ID = "00000000-0000-0000-0000-000000000000";

export const providerRuleSchema = z.object({
    provider: z.string().trim().min(1).max(120),
    /** Null is every model of the provider. */
    models: z.array(z.string().trim().min(1).max(300)).min(1).max(500).nullable()
});

/** Null in any field means "no restriction". */
export const policySchema = z.object({
    providers: z.array(providerRuleSchema).max(200).nullable().default(null),
    features: z.array(z.enum(FEATURES)).max(FEATURES.length).nullable().default(null),
    agents: z.array(z.string().uuid()).max(500).nullable().default(null),
    maxEffort: z.enum(INTELLIGENCE_LEVELS).nullable().default(null),
    /** Sites Polar never uses in a browser, each with its subdomains. Absent in
     *  a policy saved before this existed. */
    blockedSites: z.array(z.string().trim().toLowerCase().min(1).max(260)).max(500).optional()
});
export type Policy = z.infer<typeof policySchema>;

export const UNRESTRICTED: Policy = { providers: null, features: null, agents: null, maxEffort: null };

const rank = (level: Intelligence) => INTELLIGENCE_LEVELS.indexOf(level);

/** ChatGPT and Claude plan accounts are named `<provider>:<account>`; a rule
 *  names the provider and covers each of them. */
const baseProvider = (slug: string) => slug.split(":")[0]!;

function unionList<T>(a: T[] | null, b: T[] | null): T[] | null {
    return a === null || b === null ? null : [...new Set([...a, ...b])];
}

function intersectList<T>(a: T[] | null, b: T[] | null): T[] | null {
    if (a === null) return b;
    if (b === null) return a;
    const kept = new Set(b);
    return a.filter((item) => kept.has(item));
}

function providerMap(list: NonNullable<Policy["providers"]>): Map<string, string[] | null> {
    const map = new Map<string, string[] | null>();
    for (const rule of list) {
        map.set(rule.provider, map.has(rule.provider) ? unionList(map.get(rule.provider)!, rule.models) : rule.models);
    }
    return map;
}

const fromMap = (map: Map<string, string[] | null>) => [...map].map(([provider, models]) => ({ provider, models }));

/** A block from any policy holds: the opposite of how permissions add up. */
function blockedBy(a: Policy, b: Policy): Pick<Policy, "blockedSites"> {
    const all = [...new Set([...(a.blockedSites ?? []), ...(b.blockedSites ?? [])])];
    return all.length > 0 ? { blockedSites: all } : {};
}

/** Whether a host is on a blocked list, itself or as a subdomain of one. */
export function siteBlocked(blocked: readonly string[], host: string): boolean {
    const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
    return blocked.some((entry) => {
        if (entry === "*.") return true;
        const base = entry.replace(/^\*\./, "").replace(/:\d+$/, "");
        return name === base || name.endsWith(`.${base}`);
    });
}

function addUp(a: Policy, b: Policy): Policy {
    const providers =
        a.providers === null || b.providers === null ? null : fromMap(providerMap([...a.providers, ...b.providers]));
    return {
        ...blockedBy(a, b),
        providers,
        features: unionList(a.features, b.features),
        agents: unionList(a.agents, b.agents),
        maxEffort:
            a.maxEffort === null || b.maxEffort === null
                ? null
                : rank(a.maxEffort) > rank(b.maxEffort)
                  ? a.maxEffort
                  : b.maxEffort
    };
}

function capBy(a: Policy, ceiling: Policy): Policy {
    let providers = a.providers ?? ceiling.providers;
    if (a.providers !== null && ceiling.providers !== null) {
        const top = providerMap(ceiling.providers);
        providers = [];
        for (const [provider, models] of providerMap(a.providers)) {
            if (!top.has(provider)) continue;
            const both = intersectList(models, top.get(provider)!);
            if (both === null || both.length > 0) providers.push({ provider, models: both });
        }
    }
    const efforts = [a.maxEffort, ceiling.maxEffort].filter((level): level is Intelligence => level !== null);
    return {
        ...blockedBy(a, ceiling),
        providers,
        features: intersectList(a.features, ceiling.features),
        agents: intersectList(a.agents, ceiling.agents),
        maxEffort: efforts.sort((x, y) => rank(x) - rank(y))[0] ?? null
    };
}

/**
 * What one person may use: the union of the policies of the groups they are in
 * (nothing restricted when none of them has one), then held under every
 * organization's own policy.
 */
export function effectivePolicy(groups: readonly Policy[], ceilings: readonly Policy[]): Policy {
    const granted = groups.length === 0 ? UNRESTRICTED : groups.reduce(addUp);
    return ceilings.reduce(capBy, granted);
}

export function allowsProvider(policy: Policy, provider: string): boolean {
    if (policy.providers === null) return true;
    return policy.providers.some((rule) => rule.provider === provider || rule.provider === baseProvider(provider));
}

export function allowsModel(policy: Policy, provider: string, model: string): boolean {
    if (policy.providers === null) return true;
    return policy.providers.some(
        (rule) =>
            (rule.provider === provider || rule.provider === baseProvider(provider)) &&
            (rule.models === null || rule.models.includes(model))
    );
}

export const allowsFeature = (policy: Policy, feature: Feature): boolean =>
    policy.features === null || policy.features.includes(feature);

export const allowsAgentsFeature = (policy: Policy | undefined): boolean =>
    allowsFeature(policy ?? UNRESTRICTED, "agents");

export const allowsAgent = (policy: Policy, agentId: string): boolean =>
    allowsFeature(policy, "agents") && (policy.agents === null || policy.agents.includes(agentId));

export function capEffort(level: Intelligence, max: Intelligence | null | undefined): Intelligence {
    return max && rank(level) > rank(max) ? max : level;
}

/** A routing or client preference for how hard to think, held under the most
 *  allowed. Words that are not a level ("off", "inherit") pass as they are. */
export function capRouteReasoning<T extends string | undefined>(value: T, max: Intelligence | null | undefined): T {
    if (!max || value === undefined) return value;
    const order = ["low", "medium", "high", "xhigh", "max"];
    const top = order[rank(max)]!;
    return (order.indexOf(value) > order.indexOf(top) ? top : value) as T;
}

export const METRICS = ["usd", "tokens"] as const;
export type Metric = (typeof METRICS)[number];
export const PERIODS = ["day", "week", "month"] as const;
export type Period = (typeof PERIODS)[number];

export interface Limit {
    id: string;
    scopeType: LimitScopeType;
    scopeId: string;
    /** "" is every provider; `model` "" is every model of it. */
    provider: string;
    model: string;
    metric: Metric;
    period: Period;
    amount: number;
}

export const limitCovers = (limit: Pick<Limit, "provider" | "model">, provider: string, model: string): boolean =>
    (limit.provider === "" || limit.provider === provider || limit.provider === baseProvider(provider)) &&
    (limit.model === "" || limit.model === model);

/**
 * Which of the rows that name this person or their groups hold them. An
 * organization's own limit always does (it is one pool for everybody in it). A
 * person's own limit stands in place of their groups'; among groups the most
 * generous wins.
 */
export function applicableLimits<T extends Limit>(rows: readonly T[]): T[] {
    const pooled = rows.filter((row) => row.scopeType === "org");
    const best = new Map<string, T>();
    for (const row of rows) {
        if (row.scopeType === "org") continue;
        const key = [row.provider, row.model, row.metric, row.period].join("|");
        const held = best.get(key);
        if (!held || (row.scopeType === "user" && held.scopeType !== "user")) best.set(key, row);
        else if (held.scopeType !== "user" && row.amount > held.amount) best.set(key, row);
    }
    return [...pooled, ...best.values()];
}

/** The start of the calendar period `now` is in, UTC; weeks start on Monday. */
export function periodStart(period: Period, now: Date = new Date()): Date {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    if (period === "month") return new Date(Date.UTC(year, month, 1));
    const back = period === "week" ? (now.getUTCDay() + 6) % 7 : 0;
    return new Date(Date.UTC(year, month, now.getUTCDate() - back));
}
