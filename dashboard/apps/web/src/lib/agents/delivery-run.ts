/**
 * The id of the run one GitHub delivery starts, so the same delivery sent again
 * asks for a run that is already there. Two processes handling it at once ask
 * for the same row, and the database lets one in.
 */

import { createHash } from "node:crypto";

/** Null without a delivery to go by. `what` tells apart the runs one delivery starts. */
export function deliveryRunId(
    delivery: string | null | undefined,
    repoId: string,
    what: string
): string | null {
    if (!delivery) return null;
    const hex = createHash("sha256")
        .update(JSON.stringify([delivery, repoId, what]))
        .digest("hex");
    // Version 8: a UUID whose bits are the application's own.
    const variant = ((parseInt(hex.charAt(16), 16) & 3) | 8).toString(16);
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        `8${hex.slice(13, 16)}`,
        `${variant}${hex.slice(17, 20)}`,
        hex.slice(20, 32)
    ].join("-");
}
