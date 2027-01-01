/** The things a run can be asked to do. On its own so a screen can name them
 *  without carrying the server module that performs them. */
export const RUN_ACTIONS = [
    "rerun",
    "rerunFailed",
    "rerunDebug",
    "rerunFailedDebug",
    "cancel",
    "forceCancel",
    "deleteLogs",
    "delete"
] as const;
export type RunAction = (typeof RUN_ACTIONS)[number];

/** What can be done to several chosen runs at once. */
export const BULK_ACTIONS = ["cancel", "rerun", "delete"] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];
/** The most runs one press acts on. */
export const MAX_BULK = 50;
