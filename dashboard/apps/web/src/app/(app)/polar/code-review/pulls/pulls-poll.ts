/**
 * The browser half of the Pull requests page's timed read, asked through its
 * route (see `lib/poll-route`).
 */

import { readPoll } from "@/lib/poll-fetch";
import type * as actions from "./actions";

/** Where the reviews of these pull requests stand, each asked as `repoId.number`
 *  so a hundred of them fit in one address. */
export const reviewStates = (
    pulls: ReadonlyArray<{ repoId: string; number: number }>,
    signal?: AbortSignal
) =>
    readPoll<Awaited<ReturnType<typeof actions.reviewStatesAction>>>(
        "/api/code-review/pulls",
        { pulls: pulls.map((pull) => `${pull.repoId}.${pull.number}`).join(",") },
        signal
    );
