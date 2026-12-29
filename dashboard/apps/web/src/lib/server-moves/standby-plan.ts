/** When a service's backup server takes over, and what keeps one from being ready. */

export const STANDBY_PROBLEMS = [
    /** Its files are on its server, and would not be there with it. */
    "files",
    /** It runs on the server Polaris is on, which nothing outlives to start it. */
    "polaris-server",
    "swarm",
    "compose-file",
    /** It talks to others by names only its server knows. */
    "neighbors",
    "same-server",
    /** The running release's image was not kept, so there is nothing to have ready. */
    "no-image",
    "standby-away",
    /** Its server went down and it did not start on the other one. */
    "not-started"
] as const;
export type StandbyProblem = (typeof STANDBY_PROBLEMS)[number];

export function readStandbyProblem(value: string | null): StandbyProblem | null {
    return STANDBY_PROBLEMS.find((one) => one === value) ?? null;
}

/** How long a server has to be silent before its services start elsewhere: a restart
 *  of its network is over by then, and a visitor has barely tried twice. */
export const DOWN_FOR_MS = 60_000;
/** How long before a start that failed is tried again. */
export const TRY_AGAIN_MS = 5 * 60_000;
/** How often a backup that is ready is looked at again. */
export const RECHECK_MS = 30 * 60_000;

/** What a service has to be for another server to start it alone. */
export function standbyRefusal(app: {
    readonly sourceType: string;
    readonly targetId: string;
    readonly target: { readonly kind: string; readonly runtime: string };
    readonly volumes: readonly unknown[];
    readonly standby: { readonly id: string; readonly runtime: string };
}): StandbyProblem | null {
    if (app.target.kind === "local") return "polaris-server";
    if (app.target.runtime === "swarm" || app.standby.runtime === "swarm") return "swarm";
    if (app.sourceType === "compose") return "compose-file";
    if (app.volumes.length > 0) return "files";
    if (app.targetId === app.standby.id) return "same-server";
    return null;
}

/** Whether it is time to start the service elsewhere. */
export function shouldTakeOver(input: {
    readonly missedSince: Date | null;
    /** When the last start on the backup server was given up. */
    readonly failedAt: Date | null;
    readonly now: number;
}): boolean {
    if (!input.missedSince || input.now - input.missedSince.getTime() < DOWN_FOR_MS) return false;
    return !input.failedAt || input.now - input.failedAt.getTime() >= TRY_AGAIN_MS;
}
