/**
 * The "system" cut on a list of devices, asked of the database the way
 * `describeClient` (`@polaris/core` user-agent) reads a row: the platform hint
 * wins when it names a system, and otherwise the user-agent is read in the same
 * order - Android and ChromeOS both say Linux and an iPad says Mac, so a
 * system only matches a user-agent that names none of the ones read before it.
 *
 * Kept beside that reader's rules rather than computed over rows already read,
 * so the cut narrows the page in the database instead of after it.
 */

import { like } from "./list-query";
import type { Platform } from "./filters";

type System = Exclude<Platform, "all">;

/** How each system is named: by the platform hint, and by the user-agent. In
 *  the order `describeClient` tries the user-agent. */
const SYSTEMS: readonly { system: System; hints: string[]; agent: string[] }[] = [
    { system: "windows", hints: ["windows"], agent: ["Windows"] },
    { system: "android", hints: ["android"], agent: ["Android"] },
    { system: "ios", hints: ["ios"], agent: ["iPhone", "iPad", "iPod", "iOS"] },
    { system: "macos", hints: ["macos"], agent: ["Mac OS X", "Macintosh"] },
    { system: "chromeos", hints: ["chrome os", "chromium os"], agent: ["CrOS"] },
    { system: "linux", hints: ["linux"], agent: ["Linux"] }
];

const ALL_HINTS = SYSTEMS.flatMap((entry) => entry.hints);

/**
 * The condition for one system on a model whose user-agent and platform hint
 * live in `agentField` and `hintField`, or null for "all".
 */
export function platformWhere(
    platform: Platform,
    agentField = "userAgent",
    hintField = "userAgentPlatform"
): Record<string, unknown> | null {
    if (platform === "all") return null;
    const index = SYSTEMS.findIndex((entry) => entry.system === platform);
    const entry = SYSTEMS[index]!;
    const earlier = SYSTEMS.slice(0, index).flatMap((before) => before.agent);
    const hintNamesNone = {
        OR: [
            { [hintField]: null },
            { AND: ALL_HINTS.map((hint) => ({ NOT: { [hintField]: like(hint) } })) }
        ]
    };
    return {
        OR: [
            { OR: entry.hints.map((hint) => ({ [hintField]: like(hint) })) },
            {
                AND: [
                    hintNamesNone,
                    { OR: entry.agent.map((token) => ({ [agentField]: like(token) })) },
                    ...earlier.map((token) => ({ NOT: { [agentField]: like(token) } }))
                ]
            }
        ]
    };
}
