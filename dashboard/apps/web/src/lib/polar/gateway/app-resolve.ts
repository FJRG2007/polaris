/**
 * Which models a call of an app may land on, in order, or why none.
 *
 * `model` may be a real id, `auto` (or `polar/auto`, or nothing), a name the
 * app gives, or a list of those. The answer never leaves the app's access: a
 * connection the person no longer holds is dropped, and an app left with none
 * is refused rather than answered by another provider.
 *
 * Pure: the catalog, what is held, the usage and the ranking are the caller's.
 */

import type { PolarModelOption } from "@/lib/polar/models";
import { fitsNeeds, type CallNeeds } from "@/lib/polar/router/capabilities";
import { connectionId, type AppConnection, type AppRules } from "@/lib/polar/gateway/app-rules";

export interface AppNeeds extends CallNeeds {
    reasoning?: boolean;
    /** Rough tokens of the request, to skip models whose window is smaller. */
    tokens?: number;
}

export interface AppCandidate {
    connection: AppConnection;
    option: PolarModelOption;
}

export interface AppUsage {
    /** Calls today and this month per `connectionId`, and the month's total. */
    day: ReadonlyMap<string, number>;
    month: ReadonlyMap<string, number>;
    monthTotal: number;
}

export const NO_APP_USAGE: AppUsage = { day: new Map(), month: new Map(), monthTotal: 0 };

/** What the catalog carries, as this file reads it. */
export interface AppCatalogue {
    provider: string;
    models: readonly PolarModelOption[];
}

export type AppRefusal =
    | { kind: "none_left" }
    | { kind: "unknown_model" | "not_allowed"; model: string; allowed: string[] }
    | { kind: "needs" }
    | { kind: "limit" };

export type AppResolution =
    { ok: true; candidates: AppCandidate[] } | { ok: false; refusal: AppRefusal };

const AUTO = new Set(["", "auto", "polar/auto"]);
/** Most ids a refusal names. */
const NAMED_MOST = 20;

const refused = (refusal: AppRefusal): AppResolution => ({ ok: false, refusal });

/** The connections of an app. "all" is every provider the person holds, with no
 *  key pinned. */
export function appConnections(
    rules: AppRules,
    catalogue: readonly AppCatalogue[]
): AppConnection[] {
    if (rules.access === "chosen") return rules.connections;
    return catalogue.map((entry) => ({
        provider: entry.provider,
        keyId: null,
        models: null,
        share: null,
        dayRequests: null,
        maxPercent: null
    }));
}

/** Every model the app may use, connection by connection, in its order. A
 *  connection that is not held any more gives none. */
export function appCandidates(
    rules: AppRules,
    catalogue: readonly AppCatalogue[],
    held: ReadonlySet<string> | null = null
): AppCandidate[] {
    return appConnections(rules, catalogue).flatMap((connection) => {
        if (held && connection.keyId && !held.has(connection.keyId)) return [];
        const listed =
            catalogue.find((entry) => entry.provider === connection.provider)?.models ?? [];
        const picked = connection.models
            ? connection.models.flatMap((model) => {
                  const found = listed.find((option) => option.model === model);
                  return found ? [found] : [];
              })
            : listed;
        return picked.map((option) => ({ connection, option }));
    });
}

const named = (option: PolarModelOption, id: string): boolean =>
    option.model === id || `${option.provider}/${option.model}` === id;

/** The ids the app may name: auto, its aliases, then `provider/model`. */
export function allowedIds(rules: AppRules, candidates: readonly AppCandidate[]): string[] {
    const ids = [
        "auto",
        ...rules.aliases.map((alias) => alias.name),
        ...candidates.map((entry) => `${entry.option.provider}/${entry.option.model}`)
    ];
    return [...new Set(ids)];
}

/** Whether a connection is at one of its own limits. */
export function connectionSpent(connection: AppConnection, usage: AppUsage): boolean {
    const key = connectionId(connection);
    if (connection.dayRequests !== null && (usage.day.get(key) ?? 0) >= connection.dayRequests)
        return true;
    if (connection.maxPercent === null || connection.maxPercent >= 100) return false;
    // The call about to be made counts, so a fresh app is not over at once.
    const mine = usage.month.get(key) ?? 0;
    return (
        usage.monthTotal > 0 && (mine / (usage.monthTotal + 1)) * 100 >= connection.maxPercent
    );
}

/** Under `share`, the connection furthest below its part goes first; the
 *  others follow in the app's order. */
function bySharing(candidates: readonly AppCandidate[], usage: AppUsage): AppCandidate[] {
    let lead: string | null = null;
    let least = Number.POSITIVE_INFINITY;
    for (const { connection } of candidates) {
        if (!connection.share) continue;
        const key = connectionId(connection);
        const ratio = (usage.month.get(key) ?? 0) / connection.share;
        if (ratio < least) {
            least = ratio;
            lead = key;
        }
    }
    if (lead === null) return [...candidates];
    return [
        ...candidates.filter((entry) => connectionId(entry.connection) === lead),
        ...candidates.filter((entry) => connectionId(entry.connection) !== lead)
    ];
}

export interface ResolveAppInput {
    rules: AppRules;
    catalogue: readonly AppCatalogue[];
    held?: ReadonlySet<string> | null;
    /** The model the code named, or its list. */
    requested: string | readonly string[];
    needs: AppNeeds;
    usage?: AppUsage;
    /** Orders candidates by cheapest, fastest or balanced (`router/scoring.ts`). */
    rank?: (candidates: AppCandidate[], strategy: "cheap" | "fast" | "balanced") => AppCandidate[];
}

/**
 * Whether an app's call is Polar's own to route: it may use every provider, in
 * no order of its own, and the code named neither one of the app's names nor a
 * list. The person's routing then answers it as it does any other call; an
 * app's order over everything held would only be the catalog's.
 */
export function routesAsUsual(rules: AppRules, requested: string | readonly string[]): boolean {
    if (rules.access === "chosen" || rules.strategy !== "order") return false;
    if (typeof requested !== "string") return false;
    const name = requested.trim().toLowerCase();
    return !rules.aliases.some((alias) => alias.name.toLowerCase() === name);
}

export function resolveApp(input: ResolveAppInput): AppResolution {
    const { rules, catalogue, needs } = input;
    const usage = input.usage ?? NO_APP_USAGE;
    const all = appCandidates(rules, catalogue, input.held ?? null);
    if (all.length === 0) return refused({ kind: "none_left" });
    const ordered = (list: AppCandidate[]): AppCandidate[] => {
        if (rules.strategy === "share") return bySharing(list, usage);
        if (rules.strategy === "order" || !input.rank) return list;
        return input.rank(list, rules.strategy);
    };
    const asked = (
        typeof input.requested === "string" ? [input.requested] : input.requested
    ).map((id) => id.trim());
    const choosing = !rules.codeChooses || asked.every((id) => AUTO.has(id.toLowerCase()));
    let picked: AppCandidate[] = [];
    if (choosing) picked = ordered(all);
    else {
        for (const id of asked) {
            if (AUTO.has(id.toLowerCase())) {
                picked.push(...ordered(all));
                continue;
            }
            const alias = rules.aliases.find(
                (entry) => entry.name.toLowerCase() === id.toLowerCase()
            );
            if (!alias) {
                picked.push(...ordered(all.filter((entry) => named(entry.option, id))));
                continue;
            }
            for (const target of alias.targets) {
                picked.push(
                    ...all.filter(
                        (entry) =>
                            entry.option.provider === target.provider &&
                            entry.option.model === target.model &&
                            (target.keyId === null ||
                                entry.connection.keyId === null ||
                                entry.connection.keyId === target.keyId)
                    )
                );
            }
        }
        if (picked.length === 0) {
            const first = asked[0] ?? "";
            const exists = catalogue.some((entry) =>
                entry.models.some((option) => named(option, first))
            );
            return refused({
                kind: exists ? "not_allowed" : "unknown_model",
                model: first,
                allowed: allowedIds(rules, all).slice(0, NAMED_MOST)
            });
        }
    }
    const fitting = [...new Set(picked)].filter(({ option }) => {
        if (!fitsNeeds(option, needs)) return false;
        if (needs.reasoning && !option.reasoning) return false;
        const window = option.providerContextTokens ?? option.contextTokens;
        return !needs.tokens || window <= 0 || window >= needs.tokens;
    });
    if (fitting.length === 0) return refused({ kind: "needs" });
    const open = fitting.filter((entry) => !connectionSpent(entry.connection, usage));
    const stopped =
        rules.atLimit === "stop" && connectionSpent(fitting[0]!.connection, usage);
    if (open.length === 0 || stopped) return refused({ kind: "limit" });
    return { ok: true, candidates: open };
}

/** Whether the app may use this model on this key, for the routes that pick
 *  their own (embeddings, images, audio). "all" and no rules permit anything
 *  the person holds. */
export function appPermits(
    rules: AppRules | null | undefined,
    provider: string,
    model: string,
    keyId: string | null = null
): boolean {
    if (!rules || rules.access === "all") return true;
    return rules.connections.some(
        (entry) =>
            entry.provider === provider &&
            (entry.models === null || entry.models.includes(model)) &&
            (entry.keyId === null || keyId === null || entry.keyId === keyId)
    );
}

/** The catalog cut to what the app may use, for every model listing. */
export function appCatalogue<T extends AppCatalogue>(
    rules: AppRules | null | undefined,
    options: readonly T[]
): T[] {
    if (!rules || rules.access === "all") return [...options];
    return options.flatMap((provider) => {
        const models = provider.models.filter((model) =>
            appPermits(rules, provider.provider, model.model)
        );
        return models.length > 0 ? [{ ...provider, models }] : [];
    });
}
