/**
 * What the screens of the rules and of the external checks are answered:
 * a value, or a reason they have words for.
 *
 * Server-only.
 */

import { z } from "zod";
import { RulesAccessError } from "@/lib/polar/rules/access";

export type RulesResult<T> = { ok: true; value: T } | { ok: false; error: "refused" | "invalid" | "stale" | "full" | "failed" };

type Refusal = Extract<RulesResult<never>, { ok: false }>["error"];
export const fail = (error: Refusal): { ok: false; error: Refusal } => ({ ok: false, error });
export const done = <T>(value: T): RulesResult<T> => ({ ok: true, value });

export async function guarded<T>(run: () => Promise<RulesResult<T>>): Promise<RulesResult<T>> {
    try {
        return await run();
    } catch (error) {
        if (error instanceof RulesAccessError) return fail("refused");
        if (error instanceof z.ZodError) return fail("invalid");
        console.error("polar rules: action failed", error instanceof Error ? error.message : error);
        return fail("failed");
    }
}
