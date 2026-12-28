import { createHash } from "node:crypto";

/** A line's id made from its dish's and an option's, the same on every replay. */
export function childId(lineId: string, optionId: string): string {
    const hex = createHash("sha256").update(`${lineId}:${optionId}`).digest("hex");
    // Shaped as a version 8 (custom) UUID, so the column takes it.
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
