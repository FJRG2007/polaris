/**
 * What an automation step reads its amount from. Client-safe and pure.
 */

import { MAX_CENTS } from "./money";

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * The amount in cents: the step's own, or the value of the trigger's field it
 * names - an app's events carry money in minor units, as Finance stores it.
 */
export function stepAmount(input: Readonly<Record<string, unknown>>, trigger: Readonly<Record<string, unknown>>): number | null {
    const field = str(input.amountFrom);
    const raw = typeof input.amount === "number" ? input.amount : field ? trigger[field] : undefined;
    const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    const amount = Math.round(Math.abs(value));
    return amount >= 1 && amount <= MAX_CENTS ? amount : null;
}
