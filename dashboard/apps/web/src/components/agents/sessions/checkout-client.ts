/** Working on a session's checkout from the browser: one call per step of
 *  `/api/agents/sessions/checkout`. Each rejects when it could not be asked. */

import { sendAction } from "@/lib/poll-fetch";
import type * as checkout from "@/lib/agents/session-checkout";
import type * as extras from "@/lib/agents/session-extra";
import type { CommitMessageAnswer, PullTextAnswer } from "@/lib/polar/commit-message";
import type { NotebookAnswer, NotebookStep } from "@/lib/polar/workbench/notebook-run";
import type { SearchInput } from "@/lib/agents/checkout-search";
import type { CommittedFile } from "@/lib/agents/session-files";
import type { GitStep, SyncStep, BringStep, HalfwayStep } from "@/lib/agents/checkout-scripts";

/** The session is not this account's, or is gone. */
type Missing = { readonly ok: false; readonly problem: "missing" };
type Done = checkout.CheckoutAnswer<object> | Missing;
/** Why a step was not done; "offline" is that Polaris itself did not answer. */
export type StepProblem = checkout.CheckoutProblem | "missing" | "changed" | "refused" | "offline";
/** How a step went, as the screens read it. */
export interface StepAnswer {
    readonly ok: boolean;
    readonly problem?: StepProblem;
    /** What git or a hook answered. */
    readonly said?: string;
}

/**
 * A checkout is named by its session, or "session/folder" for one of the
 * session's other repositories, so each has its own status and typed message.
 */
export const checkoutKey = (sessionId: string, dir: string): string =>
    dir ? `${sessionId}/${dir}` : sessionId;

function ask<T>(op: string, key: string, input: object, signal?: AbortSignal) {
    const [sessionId, repo] = key.split("/");
    return sendAction<T | Missing>(
        `/api/agents/sessions/checkout/${op}`,
        { sessionId, ...(repo ? { repo } : {}), input },
        signal
    );
}

export const writeFile = (
    sessionId: string,
    input: { path: string; text: string; version: string; force: boolean; format?: boolean }
) => ask<checkout.WriteAnswer>("write", sessionId, input);

/** Written as a file that must not exist yet. */
export const makeFile = (sessionId: string, path: string) =>
    writeFile(sessionId, { path, text: "", version: "-", force: false });

export const makeFolder = (sessionId: string, path: string): Promise<Done> =>
    ask("folder", sessionId, { path });

/** One file off this device; the browser says how long it is. */
export async function uploadFile(
    sessionId: string,
    path: string,
    file: File,
    replace: boolean
): Promise<StepAnswer> {
    const query = new URLSearchParams({ sessionId, path, replace: replace ? "1" : "0" });
    const response = await fetch(`/api/agents/sessions/upload?${query}`, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: file
    });
    if (!response.ok) throw new Error(`upload answered ${response.status}`);
    return (await response.json()) as StepAnswer;
}

export const movePath = (
    sessionId: string,
    input: { from: string; to: string; copy: boolean }
): Promise<Done> => ask("move", sessionId, input);

export const deletePaths = (sessionId: string, paths: readonly string[]): Promise<Done> =>
    ask("delete", sessionId, { paths });

export const committedFile = (sessionId: string, path: string, signal?: AbortSignal) =>
    ask<CommittedFile>("committed", sessionId, { path }, signal);

export const blameFile = (sessionId: string, path: string, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof checkout.sessionBlame>>>("blame", sessionId, { path }, signal);

export const stopPort = (sessionId: string, port: number) =>
    ask<{ ok: boolean }>("stopPort", sessionId, { port });

export type NotebookStepAnswer = {
    readonly ok: boolean;
    readonly problem?: checkout.CheckoutProblem | "missing" | "noPython";
};

/** What the cells of a notebook showed, only what is new since `since`. */
export const notebookState = (
    sessionId: string,
    input: { path: string; since?: { kernel: string; turn: number } },
    signal?: AbortSignal
) => ask<NotebookAnswer>("notebook", sessionId, input, signal);

/** Runs cells, stops them, or starts the notebook's process over. */
export const stepNotebook = (sessionId: string, input: { path: string; step: NotebookStep }) =>
    ask<NotebookStepAnswer>("runNotebook", sessionId, input);

export const searchFiles = (sessionId: string, input: SearchInput, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof checkout.searchSession>>>("search", sessionId, input, signal);

export const extraRepos = (sessionId: string, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof extras.extraRepoStates>>>("repos", sessionId, {}, signal);

export const openExtraPull = (key: string, input: { title: string; body: string }) =>
    ask<extras.ExtraPullAnswer>("pull", key, input);

/** Ignored files and linked folders; of one folder, or of the whole checkout. */
export const unlisted = (sessionId: string, folder: string, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof checkout.sessionUnlisted>>>(
        "unlisted",
        sessionId,
        { folder },
        signal
    );

export const gitStatus = (sessionId: string, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof checkout.sessionGitStatus>>>("status", sessionId, {}, signal);

export const gitPaths = (
    sessionId: string,
    step: GitStep,
    paths: readonly string[]
): Promise<Done> => ask("paths", sessionId, { step, paths });

export const bring = (sessionId: string, step: BringStep) =>
    ask<checkout.CheckoutAnswer<{ merged?: { from: string; to: string } }> | Missing>(
        "bring",
        sessionId,
        { step }
    );

export const unbring = (sessionId: string, from: string, to: string): Promise<Done> =>
    ask("unbring", sessionId, { from, to });

export const commit = (
    sessionId: string,
    input: { message: string; all: boolean; amend: boolean }
) => ask<checkout.CommitAnswer>("commit", sessionId, input);

export const writeMessage = (sessionId: string, input: { all: boolean; amend: boolean }) =>
    ask<CommitMessageAnswer>("message", sessionId, input);

export const writePull = (sessionId: string, input: { base: string; template: string }) =>
    ask<PullTextAnswer>("pullText", sessionId, input);

export const branches = (sessionId: string, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof checkout.sessionBranches>>>("branches", sessionId, {}, signal);

export const switchBranch = (sessionId: string, name: string, create: boolean): Promise<Done> =>
    ask("switch", sessionId, { name, create });

export const history = (sessionId: string, skip: number, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof checkout.sessionHistory>>>(
        "history",
        sessionId,
        { skip },
        signal
    );

export const showCommit = (sessionId: string, commit: string, signal?: AbortSignal) =>
    ask<Awaited<ReturnType<typeof checkout.sessionCommit>>>(
        "show",
        sessionId,
        { commit },
        signal
    );

export const halfway = (sessionId: string, step: HalfwayStep) =>
    ask<Awaited<ReturnType<typeof checkout.halfwaySession>>>("halfway", sessionId, { step });

export const sync = (sessionId: string, step: SyncStep): Promise<Done> =>
    ask("sync", sessionId, { step });
