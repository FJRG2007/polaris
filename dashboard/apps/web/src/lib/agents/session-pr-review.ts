/**
 * Reviewing a session's pull request by hand: its files and their patches, a
 * review with comments on lines, and who reviews, is assigned and how it is
 * labeled. GitHub decides what the account may do; its refusals are passed on.
 *
 * Server-only.
 */

import { z } from "zod";
import { githubTokenForUser } from "@/lib/github-access";
import { pullRequestToken } from "./session-review";
import { forgetTimeline } from "./session-pr-timeline";
import type { SessionView } from "./session-service";

export type PullProblem = "noPull" | "noAuth" | "notYours" | "notAllowed" | "refused" | "moved" | "failed";
export type PullAnswer<T> =
    | ({ readonly ok: true } & T)
    | { readonly ok: false; readonly problem: PullProblem; readonly said?: string };

export interface PullFile {
    readonly path: string;
    readonly status: string;
    readonly additions: number;
    readonly deletions: number;
    /** Empty for a binary file, or one GitHub will not diff. */
    readonly patch: string;
}

export const PEOPLE_KINDS = ["reviewers", "assignees", "labels"] as const;
export type PeopleKind = (typeof PEOPLE_KINDS)[number];
export interface Choices {
    readonly people: readonly string[];
    readonly labels: readonly string[];
    readonly chosen: Record<PeopleKind, readonly string[]>;
}

export interface LineComment {
    readonly path: string;
    readonly line: number;
    readonly side: "LEFT" | "RIGHT";
    readonly body: string;
}

/** Pages of files read, a hundred each. */
const FILE_PAGES = 3;
const PATCH_MOST = 40_000;

const login = z.object({ login: z.string() });
const named = z.object({ name: z.string() });
const fileRows = z.array(
    z.object({
        filename: z.string(),
        status: z.string(),
        additions: z.number(),
        deletions: z.number(),
        patch: z.string().optional()
    })
);
const headRow = z.object({
    head: z.object({ sha: z.string() }),
    changed_files: z.number().optional()
});
const pullRow = z.object({
    requested_reviewers: z.array(login).nullish(),
    assignees: z.array(login).nullish(),
    labels: z.array(named).nullish()
});

type Target = { base: string; number: number; token: string; id: string };

class Refused extends Error {
    constructor(
        readonly problem: PullProblem,
        readonly said?: string
    ) {
        super(problem);
    }
}

async function call(target: Target, path: string, init: RequestInit = {}): Promise<unknown> {
    const response = await fetch(`${target.base}${path}`, {
        ...init,
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
        headers: {
            Authorization: `Bearer ${target.token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "polaris",
            "content-type": "application/json"
        }
    });
    if (response.ok) return response.status === 204 ? null : response.json();
    if (response.status === 401) throw new Refused("noAuth");
    if (response.status === 403 || response.status === 404) throw new Refused("notAllowed");
    if (response.status !== 422) throw new Refused("failed");
    const answer = z
        .object({
            message: z.string().optional(),
            errors: z.array(z.union([z.string(), z.object({ message: z.string().optional() })])).optional()
        })
        .safeParse(await response.json().catch(() => null)).data;
    const said = answer?.errors
        ?.map((each) => (typeof each === "string" ? each : each.message))
        .filter(Boolean)
        .join(" ");
    throw new Refused("refused", (said || answer?.message || "").slice(0, 500));
}

async function onPull<T>(
    session: SessionView,
    userId: string,
    work: (target: Target) => Promise<T>,
    /** Only as the person, never as the App: a verdict needs somebody behind it. */
    asPerson = false
): Promise<PullAnswer<T>> {
    if (!session.pullRequest || !session.repoFullName) return { ok: false, problem: "noPull" };
    const [owner, repo] = session.repoFullName.split("/") as [string, string];
    const token = asPerson
        ? await githubTokenForUser(userId, owner).catch(() => null)
        : await pullRequestToken(userId, owner);
    if (!token) return { ok: false, problem: asPerson ? "notYours" : "noAuth" };
    const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    try {
        const done = await work({ base, number: session.pullRequest.number, token, id: session.id });
        return { ok: true, ...done };
    } catch (error) {
        if (error instanceof Refused)
            return { ok: false, problem: error.problem, said: error.said };
        console.error(`polaris: pull request of session ${session.id}:`, error);
        return { ok: false, problem: "failed" };
    }
}

export function pullFiles(session: SessionView, userId: string) {
    return onPull(session, userId, async (target) => {
        // The commit these patches are of: a review is sent on it.
        const pull = headRow.safeParse(await call(target, `/pulls/${target.number}`)).data;
        const files: PullFile[] = [];
        let more = false;
        for (let page = 1; page <= FILE_PAGES; page += 1) {
            const rows = fileRows.parse(
                await call(target, `/pulls/${target.number}/files?per_page=100&page=${page}`)
            );
            files.push(
                ...rows.map((row) => ({
                    path: row.filename,
                    status: row.status,
                    additions: row.additions,
                    deletions: row.deletions,
                    patch: (row.patch ?? "").slice(0, PATCH_MOST)
                }))
            );
            more = rows.length === 100;
            if (!more) break;
        }
        // A last page that is exactly full is not more files: the count says.
        if (pull?.changed_files !== undefined) more = files.length < pull.changed_files;
        return { files, more, commit: pull?.head.sha };
    });
}

export function submitPullReview(
    session: SessionView,
    userId: string,
    input: {
        event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
        body: string;
        comments: readonly LineComment[];
        /** The commit that was read; lines are placed on it. */
        commit?: string;
    }
) {
    return onPull(
        session,
        userId,
        async (target) => {
            const { commit, ...review } = input;
            try {
                await call(target, `/pulls/${target.number}/reviews`, {
                    method: "POST",
                    body: JSON.stringify({ ...review, commit_id: commit })
                });
            } catch (error) {
                if (!commit || !(error instanceof Refused) || error.problem !== "refused") throw error;
                const now = headRow.safeParse(await call(target, `/pulls/${target.number}`)).data;
                throw now && now.head.sha !== commit ? new Refused("moved") : error;
            }
            forgetTimeline(target.id);
            return {};
        },
        input.event !== "COMMENT"
    );
}

export function pullChoices(session: SessionView, userId: string) {
    return onPull(session, userId, async (target): Promise<Choices> => {
        const [people, labels, pull] = await Promise.all([
            call(target, "/assignees?per_page=100"),
            call(target, "/labels?per_page=100"),
            call(target, `/pulls/${target.number}`)
        ]);
        const chosen = pullRow.parse(pull);
        return {
            people: z.array(login).parse(people).map((each) => each.login),
            labels: z.array(named).parse(labels).map((each) => each.name),
            chosen: {
                reviewers: (chosen.requested_reviewers ?? []).map((each) => each.login),
                assignees: (chosen.assignees ?? []).map((each) => each.login),
                labels: (chosen.labels ?? []).map((each) => each.name)
            }
        };
    });
}

/** Adds or takes off one reviewer, assignee or label. */
export function setPullChoice(
    session: SessionView,
    userId: string,
    input: { kind: PeopleKind; name: string; on: boolean }
) {
    return onPull(session, userId, async (target) => {
        const { kind, name, on } = input;
        const method = on ? "POST" : "DELETE";
        if (kind === "reviewers")
            await call(target, `/pulls/${target.number}/requested_reviewers`, {
                method,
                body: JSON.stringify({ reviewers: [name] })
            });
        else if (kind === "assignees")
            await call(target, `/issues/${target.number}/assignees`, {
                method,
                body: JSON.stringify({ assignees: [name] })
            });
        else if (on)
            await call(target, `/issues/${target.number}/labels`, {
                method,
                body: JSON.stringify({ labels: [name] })
            });
        else
            await call(target, `/issues/${target.number}/labels/${encodeURIComponent(name)}`, {
                method
            });
        forgetTimeline(target.id);
        return {};
    });
}
