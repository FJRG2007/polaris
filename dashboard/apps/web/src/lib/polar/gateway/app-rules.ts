/**
 * What an app (a client profile a person reads as "App") is held to: which of
 * the person's connections and models it may use, in what order, the names it
 * gives them and its limits. Stored as JSON on the profile and read whole.
 *
 * A connection is one stored key or signed-in account (`keyId`), or a source
 * with no key of its own (a computer, a server), named by its provider.
 *
 * Client-safe: no server imports.
 */

import { z } from "zod";

export const APP_STRATEGIES = ["order", "cheap", "fast", "balanced", "share"] as const;
export type AppStrategy = (typeof APP_STRATEGIES)[number];

/** Longest logo an app carries, as a `data:` URL. */
export const APP_LOGO_MAX = 100_000;
export const APP_CONNECTIONS_MOST = 30;
export const APP_MODELS_MOST = 100;
export const APP_ALIASES_MOST = 20;

const id = z.string().trim().min(1).max(200);
const count = z.number().int().min(1).max(2_147_483_647).nullable().default(null);

export const appConnectionSchema = z.object({
    provider: id,
    keyId: z.string().uuid().nullable().default(null),
    /** Null is every model of the connection. */
    models: z.array(id).min(1).max(APP_MODELS_MOST).nullable().default(null),
    /** Percent of calls this connection aims for under `share`. */
    share: z.number().int().min(0).max(100).nullable().default(null),
    /** Calls a day before the next one is used. */
    dayRequests: count,
    /** Most of the month's calls this connection takes, in percent. */
    maxPercent: z.number().int().min(1).max(100).nullable().default(null)
});
export type AppConnection = z.infer<typeof appConnectionSchema>;

export const appTargetSchema = z.object({
    provider: id,
    keyId: z.string().uuid().nullable().default(null),
    model: id
});

export const appAliasSchema = z.object({
    name: z
        .string()
        .trim()
        .regex(/^[a-z0-9][a-z0-9._:-]{0,59}$/i),
    targets: z.array(appTargetSchema).min(1).max(20)
});
export type AppAlias = z.infer<typeof appAliasSchema>;

export const appRulesSchema = z
    .object({
        purpose: z.string().trim().max(500).default(""),
        access: z.enum(["all", "chosen"]).default("all"),
        /** In the order they are tried. */
        connections: z.array(appConnectionSchema).max(APP_CONNECTIONS_MOST).default([]),
        strategy: z.enum(APP_STRATEGIES).default("order"),
        aliases: z.array(appAliasSchema).max(APP_ALIASES_MOST).default([]),
        /** Off: the model the code names is ignored and the app's choice runs. */
        codeChooses: z.boolean().default(true),
        dayTokens: count,
        dayRequests: count,
        dayUsd: z.number().min(0.01).max(1e7).nullable().default(null),
        minuteRequests: count,
        minuteTokens: count,
        maxOutputTokens: count,
        /** At a connection's limit: move to the next one, or stop. */
        atLimit: z.enum(["next", "stop"]).default("next")
    })
    .superRefine((rules, context) => {
        const seen = new Set<string>();
        for (const [index, alias] of rules.aliases.entries()) {
            const name = alias.name.toLowerCase();
            if (seen.has(name) || name === "auto" || name === "polar/auto")
                context.addIssue({ code: "custom", path: ["aliases", index], message: "duplicate" });
            seen.add(name);
        }
        if (rules.access === "chosen" && rules.connections.length === 0)
            context.addIssue({ code: "custom", path: ["connections"], message: "empty" });
    });
export type AppRules = z.infer<typeof appRulesSchema>;

/** Stored rules read whole. Null for none; rules that no longer read are the
 *  closed ones (nothing chosen), never everything. */
export function readAppRules(value: unknown): AppRules | null {
    if (value === null || value === undefined) return null;
    const parsed = appRulesSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    return { ...appRulesSchema.parse({}), access: "chosen" };
}

/** A connection's identity: its key, or its provider when it has none. */
export const connectionId = (entry: { provider: string; keyId?: string | null }): string =>
    entry.keyId ?? entry.provider;

/** One connection a person may give an app, with the models it serves. */
export interface AppConnectionChoice {
    provider: string;
    keyId: string | null;
    /** "OpenAI - work account". */
    label: string;
    models: { id: string; name: string }[];
    /** A subscription: it answers chat requests only. */
    plan?: "chatgpt" | "claude";
}

/** An app's rules without what is no longer there: a connection deleted since,
 *  a model its provider stopped serving, a name left pointing at nothing. Never
 *  widens: a connection whose chosen models are all gone goes with them. */
export function withoutGone(rules: AppRules, choices: readonly AppConnectionChoice[]): AppRules {
    const byId = new Map(choices.map((choice) => [connectionId(choice), choice]));
    const connections = rules.connections.flatMap((entry) => {
        const choice = byId.get(connectionId(entry));
        if (!choice) return [];
        if (!entry.models) return [entry];
        const models = entry.models.filter((id) => choice.models.some((model) => model.id === id));
        return models.length > 0 ? [{ ...entry, models }] : [];
    });
    const aliases = rules.aliases.flatMap((alias) => {
        const targets = alias.targets.filter((target) =>
            choices.some(
                (choice) =>
                    choice.provider === target.provider &&
                    (target.keyId === null || choice.keyId === target.keyId)
            )
        );
        return targets.length > 0 ? [{ ...alias, targets }] : [];
    });
    return { ...rules, connections, aliases };
}
