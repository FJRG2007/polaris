/**
 * The chat's approval card for a tool call a rule wants asked about, on top of
 * whatever the tool already needs.
 *
 * Server-only.
 */

import { toolCallAsks, type GuardedCall } from "@/lib/polar/rules/guard";

export function withRuleApproval<T extends object>(
    approval: T,
    names: readonly string[],
    call: () => GuardedCall
): T {
    const out = { ...approval } as Record<string, unknown>;
    for (const name of names) {
        const before = out[name] as
            string | ((input: unknown, options: unknown) => unknown) | undefined;
        out[name] = async (input: unknown, options: unknown) => {
            const own =
                typeof before === "function"
                    ? await before(input, options)
                    : (before ?? "not-applicable");
            // A call already refused stays refused.
            if (own !== "approved" && own !== "not-applicable") return own;
            const asks = await toolCallAsks(call(), name, input).catch(() => true);
            return asks ? "user-approval" : own;
        };
    }
    return out as T;
}
