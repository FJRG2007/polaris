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

/** What a git ref is, for showing: a branch, a tag or a pull request. */
export function refName(ref: string): { branch?: string; pullRequest?: number } {
    const parts = ref.split("/");
    if (parts[1] === "pull" && Number(parts[2])) return { pullRequest: Number(parts[2]) };
    if (parts[0] === "refs" && (parts[1] === "heads" || parts[1] === "tags")) return { branch: parts.slice(2).join("/") };
    return { branch: ref };
}
