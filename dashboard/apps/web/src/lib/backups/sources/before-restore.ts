/**
 * The copy of what is there now, taken before a restore replaces it.
 *
 * It goes through the ordinary backup engine, so it lands in the same
 * destinations and the same history as any other - and if it cannot be taken,
 * nothing is restored: replacing a database with no way back is not something to
 * do on a button press.
 */

import { SourceUnavailableError } from "./types";

export async function copyBeforeRestore(resourceId: string, actorId: string): Promise<void> {
    const { runBackup } = await import("../service");
    const safety = await runBackup(resourceId, { trigger: "pre-restore", actorUserId: actorId });
    if (safety.status !== "failed") return;
    const why = safety.failures
        .map((failure) => `${failure.destination}: ${failure.reason}`)
        .join("; ");
    throw new SourceUnavailableError(
        `Nothing was restored: a copy of what is there now could not be taken first${why ? ` (${why})` : ""}.`
    );
}
