/** Why a reported event was not kept. Apart from what counts them, which reads the
 *  database, so the screen can list them. */
export const DROP_REASONS = ["message", "release", "browser", "extension", "quota", "rate"] as const;
export type DropReason = (typeof DROP_REASONS)[number];
