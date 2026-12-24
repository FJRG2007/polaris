/**
 * How Polar routes a call when the model asked for cannot answer, and which
 * model a coding tool's request lands on. One schema, read by the settings
 * screen before it saves and by the server before it believes a stored value.
 *
 * The shape follows free-claude-code's model routing
 * (github.com/Alishahryar1/free-claude-code, `config/model_refs.py`,
 * `application/routing.py`): an ordered fallback list whose entries each name a
 * model, a reasoning effort and a key, plus a default model and one override
 * per Claude tier for requests that arrive through the compatible API. Polaris
 * names a key by its id rather than by a position, because a person reorders
 * their keys and a position would silently point at another one.
 *
 * Client-safe: nothing here reaches the database or a provider.
 */

import { z } from "zod";

/**
 * How hard a routed model thinks. `inherit` keeps what the call already asked
 * for (the composer's intelligence, or the tier's effort); `client` is what the
 * calling tool sent; `off` asks for no reasoning; the rest force a level.
 */
export const ROUTE_REASONING = [
    "inherit",
    "client",
    "off",
    "low",
    "medium",
    "high",
    "xhigh",
    "max"
] as const;
export type RouteReasoning = (typeof ROUTE_REASONING)[number];

/** The Claude tiers a coding tool names in its model id, matched in this
 *  order (free-claude-code `routing.py`: fable, opus, haiku, sonnet). */
export const CLAUDE_TIERS = ["fable", "opus", "haiku", "sonnet"] as const;
export type ClaudeTier = (typeof CLAUDE_TIERS)[number];

/** Most entries one fallback list holds: each is a call a failing turn may make. */
export const FALLBACKS_MOST = 12;

const provider = z.string().trim().min(1).max(64);
const model = z.string().trim().min(1).max(200);

/** One model a route may land on. `keyId` pins one stored key; null lets the
 *  router walk every key held for the provider, in their order. */
export const routeTargetSchema = z
    .object({
        provider,
        model,
        reasoning: z.enum(ROUTE_REASONING).default("inherit"),
        keyId: z.string().uuid().nullable().default(null)
    })
    .strict();
export type RouteTarget = z.infer<typeof routeTargetSchema>;

/** The tier overrides. A missing tier uses the default model. */
const tiersSchema = z
    .object({
        fable: routeTargetSchema.nullable().default(null),
        opus: routeTargetSchema.nullable().default(null),
        haiku: routeTargetSchema.nullable().default(null),
        sonnet: routeTargetSchema.nullable().default(null)
    })
    .strict();

/**
 * How a profile orders the models it may answer with (`router/scoring.ts`).
 * `custom` is the order the person wrote; the rest rank by live scores - how
 * often each model answered, how fast, what it can do, what it costs and how
 * much room its keys have - with `balanced` the default.
 */
export const ROUTE_STRATEGIES = ["balanced", "smart", "fast", "reliable", "cheap", "custom"] as const;
export type RouteStrategy = (typeof ROUTE_STRATEGIES)[number];

/**
 * Where a profile's candidates come from. `automatic`: every model this person
 * can use, as Automatic orders them for the turn, then the profile's list as
 * fallbacks - what Polar always did. `chain`: only the models on the list.
 */
export const ROUTE_POOLS = ["automatic", "chain"] as const;
export type RoutePool = (typeof ROUTE_POOLS)[number];

/** Most profiles one routing holds. */
export const PROFILES_MOST = 8;
/** Longest profile name. */
export const PROFILE_NAME_MOST = 40;
/** The id of the profile a routing written before profiles has: its own list. */
export const DEFAULT_PROFILE_ID = "default";
/** Longest a conversation may stay on the model that answered it, in minutes. */
export const STICKY_MINUTES_MOST = 24 * 60;
/** How long a conversation stays on the model that answered it, by default. */
export const STICKY_MINUTES_DEFAULT = 30;
/** The share of the speed/intelligence weights a task type moves, by default. */
export const TASK_SHARE_DEFAULT = 0.3;

/**
 * The words a model id may use after `auto:` for a strategy, each spelling
 * the strategy it means. Matched case-insensitively. A profile cannot take
 * one of these as its name, so `auto:<word>` is never ambiguous.
 */
export const STRATEGY_ALIASES: Readonly<Record<string, Exclude<RouteStrategy, "custom">>> = {
    balanced: "balanced",
    balance: "balanced",
    smart: "smart",
    smartest: "smart",
    best: "smart",
    fast: "fast",
    fastest: "fast",
    speed: "fast",
    quick: "fast",
    reliable: "reliable",
    stable: "reliable",
    cheap: "cheap",
    cheapest: "cheap",
    budget: "cheap"
};

/** The model id that names the active profile. */
export const AUTO_ALIAS = "auto";

/** A profile's name as a model id spells it: lowercase, runs of anything but
 *  letters and digits as one hyphen. Pure. */
export function profileSlug(name: string): string {
    return name
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, PROFILE_NAME_MOST);
}

/** Whether a profile name would shadow a strategy alias or `auto` itself. Pure. */
export function reservedProfileName(name: string): boolean {
    const slug = profileSlug(name);
    return slug === AUTO_ALIAS || slug in STRATEGY_ALIASES;
}

/** One named chain: the models it may land on and how it orders them. An
 *  empty name is the profile a routing had before profiles, shown as
 *  "Default" in the reader's language. */
export const routeProfileSchema = z
    .object({
        id: z
            .string()
            .trim()
            .min(1)
            .max(40)
            .regex(/^[a-z0-9-]+$/),
        name: z.string().trim().max(PROFILE_NAME_MOST).default(""),
        strategy: z.enum(ROUTE_STRATEGIES).default("balanced"),
        pool: z.enum(ROUTE_POOLS).default("automatic"),
        fallbacks: z
            .array(routeTargetSchema)
            .max(FALLBACKS_MOST)
            .default([])
            .superRefine((list, context) => noDuplicateTargets(list, context))
    })
    .strict();
export type RouteProfile = z.infer<typeof routeProfileSchema>;

function noDuplicateTargets(list: readonly RouteTarget[], context: z.RefinementCtx): void {
    const seen = new Set<string>();
    list.forEach((entry, index) => {
        const key = targetKey(entry);
        if (seen.has(key)) {
            context.addIssue({ code: "custom", path: [index], message: "duplicate" });
        }
        seen.add(key);
    });
}

export const polarRoutingSchema = z
    .object({
        /** Tried in order after the chosen model and its other keys fail. */
        fallbacks: z
            .array(routeTargetSchema)
            .max(FALLBACKS_MOST)
            .default([])
            .superRefine((list, context) => noDuplicateTargets(list, context)),
        /** Whether a model the person picked by hand falls back too. Off (the
         *  default, as Claude Code, Cursor, OpenCode and OpenRouter treat a
         *  named model): the picked model answers or the turn says why it
         *  could not. Automatic always falls back. */
        pinnedFallsBack: z.boolean().default(false),
        /** What a compatible-API request lands on when its model names no
         *  tier this sets, and no `provider/model`. Null is Automatic. */
        defaultModel: routeTargetSchema.nullable().default(null),
        tiers: tiersSchema.default({ fable: null, opus: null, haiku: null, sonnet: null }),
        /** The effort a compatible-API request runs at when its tier says
         *  `inherit`. */
        defaultReasoning: z.enum(ROUTE_REASONING).exclude(["inherit"]).default("client"),
        /** The strategy and pool of the list above, while there are no
         *  profiles; with profiles, the active one's, kept in step. */
        strategy: z.enum(ROUTE_STRATEGIES).default("balanced"),
        pool: z.enum(ROUTE_POOLS).default("automatic"),
        /** Named chains. Empty: the routing is one chain, `fallbacks`. */
        profiles: z
            .array(routeProfileSchema)
            .max(PROFILES_MOST)
            .default([])
            .superRefine((list, context) => {
                const ids = new Set<string>();
                const names = new Set<string>();
                list.forEach((profile, index) => {
                    if (ids.has(profile.id)) {
                        // i18n-ignore: a refusal code, worded by `routingRefusalKey`
                        context.addIssue({ code: "custom", path: [index, "id"], message: "duplicateProfile" });
                    }
                    ids.add(profile.id);
                    if (!profile.name) return;
                    const slug = profileSlug(profile.name);
                    if (!slug || reservedProfileName(profile.name)) {
                        // i18n-ignore: a refusal code, worded by `routingRefusalKey`
                        context.addIssue({ code: "custom", path: [index, "name"], message: "profileName" });
                    } else if (names.has(slug)) {
                        // i18n-ignore: a refusal code, worded by `routingRefusalKey`
                        context.addIssue({ code: "custom", path: [index, "name"], message: "duplicateProfile" });
                    }
                    names.add(slug);
                });
            }),
        /** The profile `auto` means; null or unknown is the first one. */
        activeProfile: z.string().trim().max(40).nullable().default(null),
        /** Minutes a conversation stays on the model that answered it; 0 off. */
        stickyMinutes: z.number().int().min(0).max(STICKY_MINUTES_MOST).default(STICKY_MINUTES_DEFAULT),
        /** Whether a model taking over a conversation is told it is doing so. */
        handoffNote: z.boolean().default(true),
        /** How much of the speed and intelligence weights a task type moves. */
        taskShare: z.number().min(0).max(1).default(TASK_SHARE_DEFAULT)
    })
    .strict();
export type PolarRouting = z.infer<typeof polarRoutingSchema>;

export const POLAR_ROUTING_DEFAULTS: PolarRouting = polarRoutingSchema.parse({});

/** Same model on the same key is one entry; the same model on another key is
 *  a different one (free-claude-code allows both). Pure. */
export function targetKey(target: Pick<RouteTarget, "provider" | "model" | "keyId">): string {
    return `${target.provider}/${target.model}#${target.keyId ?? "*"}`;
}

/** A stored value read whole: anything unreadable is the defaults. Pure. */
export function routingOf(value: unknown): PolarRouting {
    const parsed = polarRoutingSchema.safeParse(value ?? {});
    return parsed.success ? parsed.data : POLAR_ROUTING_DEFAULTS;
}

/** Whether a stored routing says anything a person set. Pure. */
export function routingIsSet(routing: PolarRouting): boolean {
    return (
        routing.fallbacks.length > 0 ||
        (routing.profiles?.length ?? 0) > 0 ||
        routing.defaultModel !== null ||
        CLAUDE_TIERS.some((tier) => routing.tiers[tier] !== null)
    );
}

/** The tier a model id names, by substring, in `CLAUDE_TIERS` order. Pure. */
export function tierOf(modelId: string): ClaudeTier | null {
    const lower = modelId.toLowerCase();
    return CLAUDE_TIERS.find((tier) => lower.includes(tier)) ?? null;
}

/** The AI SDK reasoning values a forced level maps to. */
export type SdkReasoning = "none" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * The reasoning a call runs at on a target: `inherit` keeps `current`,
 * `client` keeps what the caller sent (`fromClient`), `off` is none, a level
 * is that level. Pure.
 */
export function reasoningForRoute(
    preference: RouteReasoning,
    current: SdkReasoning | undefined,
    fromClient: SdkReasoning | undefined = current
): SdkReasoning | undefined {
    switch (preference) {
        case "inherit":
            return current;
        case "client":
            return fromClient;
        case "off":
            return "none";
        default:
            return preference;
    }
}

/**
 * The profiles a routing holds, in their order. A routing written before
 * profiles - or one that never named a second - is one profile: its own
 * list, strategy and pool, under `DEFAULT_PROFILE_ID`. Pure.
 */
export function profilesOf(routing: PolarRouting): RouteProfile[] {
    // Read defensively: a routing built in code rather than parsed may carry
    // only the fields it was written with.
    if ((routing.profiles?.length ?? 0) > 0) return routing.profiles;
    return [
        {
            id: DEFAULT_PROFILE_ID,
            name: "",
            strategy: routing.strategy ?? "balanced",
            pool: routing.pool ?? "automatic",
            fallbacks: routing.fallbacks ?? []
        }
    ];
}

/** The profile `auto` means: the one picked as default, else the first. Pure. */
export function activeProfileOf(routing: PolarRouting): RouteProfile {
    const profiles = profilesOf(routing);
    return profiles.find((profile) => profile.id === routing.activeProfile) ?? profiles[0]!;
}

/**
 * `routing` holding `profiles`, with `active` as its default. The top-level
 * list, strategy and pool are kept equal to the active profile's, so
 * everything that reads the routing as one chain - a model picked by hand
 * falling back, an older build reading the setting - reads the default. Pure.
 */
export function withProfiles(
    routing: PolarRouting,
    profiles: readonly RouteProfile[],
    active: string | null = routing.activeProfile
): PolarRouting {
    const list = profiles.length > 0 ? [...profiles] : profilesOf(routing);
    const lead = list.find((profile) => profile.id === active) ?? list[0]!;
    return {
        ...routing,
        profiles: list,
        activeProfile: lead.id,
        fallbacks: lead.fallbacks,
        strategy: lead.strategy,
        pool: lead.pool
    };
}

/** `routing` with one profile's list replaced. Pure. */
export function withProfileChain(routing: PolarRouting, id: string, fallbacks: RouteTarget[]): PolarRouting {
    // A routing that is still one chain stays one chain.
    if ((routing.profiles?.length ?? 0) === 0 && id === DEFAULT_PROFILE_ID) return { ...routing, fallbacks };
    return withProfiles(
        routing,
        profilesOf(routing).map((profile) => (profile.id === id ? { ...profile, fallbacks } : profile))
    );
}

/** One change to a routing's profiles, as the editor and its action send it. */
export const profileOpSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("add"), name: z.string().trim().min(1).max(PROFILE_NAME_MOST) }).strict(),
    z
        .object({
            type: z.literal("rename"),
            id: z.string().trim().min(1).max(40),
            name: z.string().trim().min(1).max(PROFILE_NAME_MOST)
        })
        .strict(),
    z.object({ type: z.literal("remove"), id: z.string().trim().min(1).max(40) }).strict(),
    z
        .object({
            type: z.literal("reorder"),
            ids: z.array(z.string().trim().min(1).max(40)).min(1).max(PROFILES_MOST)
        })
        .strict(),
    z.object({ type: z.literal("activate"), id: z.string().trim().min(1).max(40) }).strict(),
    z
        .object({
            type: z.literal("configure"),
            id: z.string().trim().min(1).max(40),
            strategy: z.enum(ROUTE_STRATEGIES).optional(),
            pool: z.enum(ROUTE_POOLS).optional()
        })
        .strict()
]);
export type ProfileOp = z.infer<typeof profileOpSchema>;

/** Why a profile change was refused, as the screen words it. */
export type ProfileRefusal = "profileName" | "duplicateProfile" | "tooManyProfiles" | "unknownProfile" | "lastProfile";

/** A fresh profile id, not taken in `taken`: short, readable in a setting. */
export function newProfileId(taken: ReadonlySet<string>, random: () => number = Math.random): string {
    for (;;) {
        const id = `p-${Math.floor(random() * 36 ** 6)
            .toString(36)
            .padStart(6, "0")}`;
        if (!taken.has(id)) return id;
    }
}

function nameRefusal(profiles: readonly RouteProfile[], name: string, except: string | null): ProfileRefusal | null {
    if (!profileSlug(name) || reservedProfileName(name)) return "profileName";
    const slug = profileSlug(name);
    const clash = profiles.some(
        (profile) => profile.id !== except && (profileSlug(profile.name) === slug || profile.id === slug)
    );
    return clash ? "duplicateProfile" : null;
}

/**
 * A routing after one profile change, or why it cannot be made. A new profile
 * starts empty with the balanced strategy over Automatic's candidates; the
 * last profile cannot be removed; a reorder names every profile once. Pure
 * apart from `random`, which picks a new profile's id.
 */
export function applyProfileOp(
    routing: PolarRouting,
    op: ProfileOp,
    random: () => number = Math.random
): { ok: true; routing: PolarRouting } | { ok: false; refusal: ProfileRefusal } {
    const profiles = profilesOf(routing);
    const found = "id" in op ? profiles.find((profile) => profile.id === op.id) : undefined;
    switch (op.type) {
        case "add": {
            if (profiles.length >= PROFILES_MOST) return { ok: false, refusal: "tooManyProfiles" };
            const refusal = nameRefusal(profiles, op.name, null);
            if (refusal) return { ok: false, refusal };
            const id = newProfileId(new Set(profiles.map((profile) => profile.id)), random);
            const added: RouteProfile = { id, name: op.name, strategy: "balanced", pool: "automatic", fallbacks: [] };
            return { ok: true, routing: withProfiles(routing, [...profiles, added]) };
        }
        case "rename": {
            if (!found) return { ok: false, refusal: "unknownProfile" };
            const refusal = nameRefusal(profiles, op.name, op.id);
            if (refusal) return { ok: false, refusal };
            return {
                ok: true,
                routing: withProfiles(
                    routing,
                    profiles.map((profile) => (profile.id === op.id ? { ...profile, name: op.name } : profile))
                )
            };
        }
        case "remove": {
            if (!found) return { ok: false, refusal: "unknownProfile" };
            if (profiles.length <= 1) return { ok: false, refusal: "lastProfile" };
            const left = profiles.filter((profile) => profile.id !== op.id);
            const active = routing.activeProfile === op.id ? left[0]!.id : routing.activeProfile;
            return { ok: true, routing: withProfiles(routing, left, active) };
        }
        case "reorder": {
            const byId = new Map(profiles.map((profile) => [profile.id, profile]));
            if (op.ids.length !== profiles.length || new Set(op.ids).size !== op.ids.length) {
                return { ok: false, refusal: "unknownProfile" };
            }
            const ordered = op.ids.map((id) => byId.get(id));
            if (ordered.some((profile) => !profile)) return { ok: false, refusal: "unknownProfile" };
            return { ok: true, routing: withProfiles(routing, ordered as RouteProfile[]) };
        }
        case "activate": {
            if (!found) return { ok: false, refusal: "unknownProfile" };
            return { ok: true, routing: withProfiles(routing, profiles, op.id) };
        }
        case "configure": {
            if (!found) return { ok: false, refusal: "unknownProfile" };
            const next = {
                ...found,
                ...(op.strategy ? { strategy: op.strategy } : {}),
                ...(op.pool ? { pool: op.pool } : {})
            };
            return {
                ok: true,
                routing: withProfiles(
                    routing,
                    profiles.map((profile) => (profile.id === op.id ? next : profile))
                )
            };
        }
    }
}

/** What a model id names when it is one of the routing aliases. */
export type RouteAlias =
    | { kind: "active" }
    | { kind: "strategy"; strategy: Exclude<RouteStrategy, "custom"> }
    | { kind: "profile"; slug: string };

/** Longest model id read as an alias: anything longer names a model. */
const ALIAS_MOST = 64;

/**
 * The alias a model id spells, or null when it names a model: `auto` (the
 * active profile), `auto:<strategy>` with its synonyms, `auto:<profile>`.
 * Case and surrounding space do not matter. Pure.
 */
export function parseRouteAlias(id: string): RouteAlias | null {
    const text = id.trim().toLowerCase();
    if (text.length > ALIAS_MOST) return null;
    if (text === AUTO_ALIAS) return { kind: "active" };
    if (!text.startsWith(`${AUTO_ALIAS}:`)) return null;
    const rest = text.slice(AUTO_ALIAS.length + 1).trim();
    if (!rest) return { kind: "active" };
    const strategy = STRATEGY_ALIASES[rest];
    if (strategy) return { kind: "strategy", strategy };
    return { kind: "profile", slug: profileSlug(rest) || rest };
}

/** The profile and strategy an alias lands on, or null for a profile this
 *  routing does not have. Pure. */
export function resolveRouteAlias(
    routing: PolarRouting,
    alias: RouteAlias
): { profile: RouteProfile; strategy: RouteStrategy } | null {
    if (alias.kind === "active") {
        const profile = activeProfileOf(routing);
        return { profile, strategy: profile.strategy };
    }
    if (alias.kind === "strategy") {
        return { profile: activeProfileOf(routing), strategy: alias.strategy };
    }
    const profile = profilesOf(routing).find(
        (entry) => entry.id === alias.slug || (entry.name !== "" && profileSlug(entry.name) === alias.slug)
    );
    return profile ? { profile, strategy: profile.strategy } : null;
}

/** One alias as a picker or `/v1/models` lists it. */
export interface RouteAliasEntry {
    id: string;
    kind: "active" | "strategy" | "profile";
    strategy?: Exclude<RouteStrategy, "custom">;
    /** A profile's own name. */
    name?: string;
}

/** The strategies with an alias of their own, in the order they are listed. */
export const ALIAS_STRATEGIES = ["fast", "smart", "reliable", "balanced", "cheap"] as const;

/** Every alias this routing answers to: `auto`, one per strategy, one per
 *  named profile. Pure. */
export function routeAliasList(routing: PolarRouting): RouteAliasEntry[] {
    const named = (routing.profiles ?? []).filter((profile) => profile.name !== "");
    return [
        { id: AUTO_ALIAS, kind: "active" },
        ...ALIAS_STRATEGIES.map((strategy) => ({ id: `${AUTO_ALIAS}:${strategy}`, kind: "strategy" as const, strategy })),
        ...named.map((profile) => ({
            id: `${AUTO_ALIAS}:${profileSlug(profile.name)}`,
            kind: "profile" as const,
            name: profile.name
        }))
    ];
}
