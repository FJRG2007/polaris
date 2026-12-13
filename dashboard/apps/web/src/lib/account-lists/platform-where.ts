/**
 * The "system" cut on a list of devices, asked of the database the way
 * `describeClient` (`@polaris/core` user-agent) reads a row: a row with no
 * user-agent names no system at all; otherwise the platform hint wins when it
 * names a system exactly (ignoring case and the header's quotes), and failing
 * that the user-agent is read in the same order and with the same case -
 * Android and ChromeOS both say Linux and an iPad says Mac, so a system only
 * matches a user-agent that names none of the ones read before it.
 *
 * Kept beside that reader's rules rather than computed over rows already read,
 * so the cut narrows the page in the database instead of after it.
 */

import { sameText } from "@/lib/db-like";
import type { Platform } from "./filters";

type System = Exclude<Platform, "all">;

/** How each system is named: by the platform hint, and by the user-agent. In
 *  the order `describeClient` tries the user-agent. */
const SYSTEMS: readonly { system: System; hints: string[]; agent: string[] }[] = [
    { system: "windows", hints: ["Windows"], agent: ["Windows"] },
    { system: "android", hints: ["Android"], agent: ["Android"] },
    { system: "ios", hints: ["iOS"], agent: ["iPhone", "iPad", "iPod", "iOS"] },
    { system: "macos", hints: ["macOS"], agent: ["Mac OS X", "Macintosh"] },
    { system: "chromeos", hints: ["Chrome OS", "Chromium OS"], agent: ["CrOS"] },
    { system: "linux", hints: ["Linux"], agent: ["Linux"] }
];

const ALL_HINTS = SYSTEMS.flatMap((entry) => entry.hints);

/** The hint field holding exactly this name, bare or in the header's quotes. */
function hintIs(hintField: string, hint: string): Record<string, unknown> {
    return { OR: [{ [hintField]: sameText(hint) }, { [hintField]: sameText(`"${hint}"`) }] };
}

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
            { AND: ALL_HINTS.map((hint) => ({ NOT: hintIs(hintField, hint) })) }
        ]
    };
    return {
        AND: [
            { [agentField]: { not: null } },
            { NOT: { [agentField]: "" } },
            {
                OR: [
                    { OR: entry.hints.map((hint) => hintIs(hintField, hint)) },
                    {
                        AND: [
                            hintNamesNone,
                            {
                                OR: entry.agent.map((token) => ({
                                    [agentField]: { contains: token }
                                }))
                            },
                            ...earlier.map((token) => ({
                                NOT: { [agentField]: { contains: token } }
                            }))
                        ]
                    }
                ]
            }
        ]
    };
}
