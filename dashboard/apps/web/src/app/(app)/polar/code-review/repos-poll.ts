/**
 * The browser half of the Code review page's repository list, asked through
 * its route (see `lib/poll-route`).
 */

import { readPoll } from "@/lib/poll-fetch";
import type * as core from "@polaris/core";
import type * as actions from "./actions";

export const codeReviewRepos = (input: core.CodeReviewRepoQuery, signal?: AbortSignal) =>
    readPoll<Awaited<ReturnType<typeof actions.listCodeReviewReposAction>>>(
        "/api/code-review/repos",
        { input: JSON.stringify(input) },
        signal
    );
