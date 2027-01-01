/** The things a run can be asked to do. On its own so a screen can name them
 *  without carrying the server module that performs them. */
export const RUN_ACTIONS = ["rerun", "rerunFailed", "cancel", "deleteLogs", "delete"] as const;
export type RunAction = (typeof RUN_ACTIONS)[number];

/** What a git ref is, for showing: a branch, a tag or a pull request. */
export function refName(ref: string): { branch?: string; pullRequest?: number } {
    const parts = ref.split("/");
    if (parts[1] === "pull" && Number(parts[2])) return { pullRequest: Number(parts[2]) };
    if (parts[0] === "refs" && (parts[1] === "heads" || parts[1] === "tags")) return { branch: parts.slice(2).join("/") };
    return { branch: ref };
}
