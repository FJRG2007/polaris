/**
 * An app's connections that still have room, for the routes that pick their
 * own model (embeddings, images, audio). A connection at its own limit is left
 * out; an app that stops at a limit, or has no room left among the ones that
 * could serve, is refused.
 */

import type { AppRules } from "@/lib/polar/gateway/app-rules";
import { connectionSpent, type AppUsage } from "@/lib/polar/gateway/app-resolve";

/** Null is a limit reached. `serves` says which providers can do this job. Pure. */
export function openConnections(
    rules: AppRules,
    usage: AppUsage,
    serves: (provider: string) => boolean
): AppRules | null {
    if (rules.access !== "chosen") return rules;
    const able = rules.connections.filter((entry) => serves(entry.provider));
    if (able.length === 0) return rules;
    if (rules.atLimit === "stop" && connectionSpent(able[0]!, usage)) return null;
    if (able.every((entry) => connectionSpent(entry, usage))) return null;
    return { ...rules, connections: rules.connections.filter((entry) => !connectionSpent(entry, usage)) };
}
