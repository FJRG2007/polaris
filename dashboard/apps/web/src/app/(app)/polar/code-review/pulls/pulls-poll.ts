/**
 * The browser half of the Pull requests page: its reads and presses, asked
 * through routes (see `lib/poll-route`).
 */

import { readPoll, sendAction } from "@/lib/poll-fetch";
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

type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

/** One page of the list. */
export const listPulls = (query: unknown) =>
    readPoll<Answer<typeof actions.listReviewPullsAction>>("/api/code-review/pulls/list", {
        q: JSON.stringify(query)
    });

export const pullHead = (repoId: string, number: number, signal?: AbortSignal) =>
    readPoll<Answer<typeof actions.pullHeadAction>>(
        "/api/code-review/pulls/head",
        { repoId, number: String(number) },
        signal
    );

const press = <T>(action: "review" | "pause" | "resolve", input: unknown) =>
    sendAction<T>("/api/code-review/pulls", { action, input });

export const reviewPull = (input: { repoId: string; number: number; full: boolean }) =>
    press<Answer<typeof actions.reviewPullAction>>("review", input);

export const pausePull = (input: { repoId: string; number: number; paused: boolean }) =>
    press<Answer<typeof actions.pausePullAction>>("pause", input);

export const resolveThreads = (input: { repoId: string; number: number }) =>
    press<Answer<typeof actions.resolveThreadsAction>>("resolve", input);
