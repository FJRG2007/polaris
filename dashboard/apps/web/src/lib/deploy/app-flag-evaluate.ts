/**
 * What a flag answers to somebody. Pure: the same flag and the same person give
 * the same answer on every server and after every restart, which is what keeps a
 * person on one side of a percentage.
 */

import { createHash } from "node:crypto";
import type * as core from "@polaris/core";

export type FlagReason = "DISABLED" | "TARGETING_MATCH" | "SPLIT" | "STATIC";

export type FlagAnswer =
    | { readonly variant: string; readonly value: unknown; readonly reason: FlagReason }
    /** Split by person, and the app did not say who is asking. */
    | { readonly error: "TARGETING_KEY_MISSING" };

/** Where somebody falls in a flag's hundred, always the same place. */
export function bucketOf(salt: string, targetingKey: string): number {
    const hash = createHash("sha256").update(`${salt}:${targetingKey}`).digest();
    return (hash.readUInt32BE(0) / 2 ** 32) * 100;
}

function texts(value: unknown): string[] {
    const list = Array.isArray(value) ? value : [value];
    return list.filter((one) => ["string", "number", "boolean"].includes(typeof one)).map(String);
}

function holds(condition: core.FlagCondition, context: core.FlagContext): boolean {
    const value = Object.hasOwn(context, condition.attribute) ? context[condition.attribute] : null;
    const has = value !== null && value !== undefined;
    const given = has ? texts(value) : [];
    const some = (test: (one: string, wanted: string) => boolean) =>
        given.some((one) => condition.values.some((wanted) => test(one, wanted)));
    const number = (test: (one: number, wanted: number) => boolean) =>
        some((one, wanted) => one.trim() !== "" && test(Number(one), Number(wanted)));
    switch (condition.operator) {
        case "exists":
            return has;
        case "missing":
            return !has;
        case "is":
            return some((one, wanted) => one === wanted);
        case "isNot":
            return !some((one, wanted) => one === wanted);
        case "contains":
            return some((one, wanted) => one.includes(wanted));
        case "startsWith":
            return some((one, wanted) => one.startsWith(wanted));
        case "endsWith":
            return some((one, wanted) => one.endsWith(wanted));
        case "gt":
            return number((one, wanted) => one > wanted);
        case "gte":
            return number((one, wanted) => one >= wanted);
        case "lt":
            return number((one, wanted) => one < wanted);
        case "lte":
            return number((one, wanted) => one <= wanted);
    }
}

export function evaluateFlag(
    definition: core.FlagDefinition,
    state: core.FlagState,
    salt: string,
    context: core.FlagContext
): FlagAnswer {
    const answer = (name: string, reason: FlagReason): FlagAnswer => ({
        variant: name,
        value: definition.variants.find((variant) => variant.name === name)?.value,
        reason
    });
    if (!state.enabled) return answer(state.off, "DISABLED");

    const rule = state.rules.find((one) =>
        one.conditions.every((condition) => holds(condition, context))
    );
    const split = (rule?.serve ?? state.serve).filter((part) => part.percent > 0);
    if (split.length === 1) return answer(split[0]!.variant, rule ? "TARGETING_MATCH" : "STATIC");

    const [who] = texts(context.targetingKey);
    if (!who) return { error: "TARGETING_KEY_MISSING" };
    const at = bucketOf(salt, who);
    let reached = 0;
    for (const part of split) {
        reached += part.percent;
        if (at < reached) return answer(part.variant, "SPLIT");
    }
    return answer(split.at(-1)!.variant, "SPLIT");
}
