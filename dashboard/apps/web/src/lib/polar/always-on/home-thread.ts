/**
 * The conversation an agent's scheduled runs are answered in: one per agent and
 * person, found by its id alone, so it needs no column and a deleted one is
 * simply made again by the next run. Server-only.
 */

import { createHash } from "node:crypto";

export function homeThreadId(agentId: string, userId: string): string {
    const hex = createHash("sha256").update(`polar-agent-home:${agentId}:${userId}`).digest("hex");
    // Shaped as a version 8 UUID, which is what a hash of one's own is.
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        `8${hex.slice(13, 16)}`,
        `8${hex.slice(17, 20)}`,
        hex.slice(20, 32)
    ].join("-");
}
