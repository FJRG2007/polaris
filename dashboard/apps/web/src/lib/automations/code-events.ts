/**
 * Something on a connected GitHub repository, told to the automations
 * listening for it: a pull request opened, a review asked for, the app named
 * in a comment.
 *
 * Only to automations that run as the account that connected the repository,
 * and only while that account may still see agent work: the repository's
 * provider keys and usage ceilings are that account's, so nobody else's
 * automation can spend them.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { emitAppEvent } from "./app-events";
import type { AgentTrigger } from "@polaris/core";
import type { RepoNews } from "@/lib/agents/repo-news";
import { sessionCan, type SessionUser } from "@/lib/session";

/** The event each repository trigger is sent as; `manual` is never one. */
const CODE_EVENT_OF = Object.fromEntries(
    Object.entries(core.CODE_EVENT_TRIGGERS).map(([name, trigger]) => [trigger, name])
) as Readonly<Record<Exclude<AgentTrigger, "manual">, core.CodeEventName>>;

export interface RepoHappening {
    readonly repo: { readonly id: string; readonly ownerId: string; readonly repoFullName: string };
    readonly trigger: Exclude<AgentTrigger, "manual">;
    readonly issueNumber: number | null;
    readonly prNumber: number | null;
    readonly title: string;
    readonly actor: string;
    readonly labels: readonly string[];
    readonly branch: string | null;
    readonly body: string;
}

/** The event as automations receive it. */
export function repoEvent(happening: RepoHappening) {
    const number = happening.prNumber ?? happening.issueNumber;
    return {
        name: CODE_EVENT_OF[happening.trigger],
        payload: {
            repoId: happening.repo.id,
            repo: happening.repo.repoFullName,
            number: number !== null && number > 0 ? number : null,
            pullRequest: happening.prNumber !== null,
            title: happening.title.slice(0, 500),
            actor: happening.actor.slice(0, 100),
            labels: happening.labels.slice(0, 50).map((label) => label.slice(0, 100)),
            branch: happening.branch?.slice(0, 255) ?? null,
            body: happening.body.slice(0, 4000)
        }
    };
}

/** Only the account that connected the repository, while it may see agent work. */
function onlyItsOwner(repo: RepoHappening["repo"]) {
    return async (runner: Omit<SessionUser, "email" | "name" | "sessionId">) => {
        if (runner.id !== repo.ownerId) return false;
        const user: SessionUser = { ...runner, email: "", name: "", sessionId: "" };
        return sessionCan(user, "agents.read");
    };
}

/**
 * Send it; whether any automation took it. `delivery` is GitHub's id for the
 * webhook, so a delivery GitHub retries starts nothing twice; without one the
 * minute stands in for it.
 */
export async function announceRepoEvent(
    happening: RepoHappening,
    delivery: string | null
): Promise<boolean> {
    const number = happening.prNumber ?? happening.issueNumber;
    const { name, payload } = repoEvent(happening);
    return emitAppEvent(name, payload, {
        key: `${happening.repo.id}:${delivery ?? `${number}:${Math.floor(Date.now() / 60_000)}`}`,
        mayReceive: onlyItsOwner(happening.repo)
    });
}

/**
 * A session's pull request no longer merges into its base. GitHub sends nothing
 * for it, so it is told when the facts Polaris keeps about that pull request
 * change; `headSha` makes it once per commit, whoever follows it.
 */
export async function announcePullConflict(
    sessionId: string,
    pull: { number: number; headSha: string; sourceBranch: string; targetBranch: string }
): Promise<boolean> {
    const session = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { repo: { select: { id: true, ownerId: true, repoFullName: true } } }
    });
    if (!session?.repo) return false;
    return emitAppEvent(
        "code.pull-request-conflicts",
        {
            repoId: session.repo.id,
            repo: session.repo.repoFullName,
            number: pull.number,
            pullRequest: true,
            title: `#${pull.number} ${pull.sourceBranch} -> ${pull.targetBranch}`.slice(0, 500),
            actor: "",
            labels: [],
            branch: pull.sourceBranch.slice(0, 255) || null,
            body: ""
        },
        {
            key: `${session.repo.id}:${pull.number}:conflict:${pull.headSha}`,
            mayReceive: onlyItsOwner(session.repo)
        }
    );
}

/** A push or a failed workflow, which no agent rule is about. */
export async function announceRepoNews(
    repo: RepoHappening["repo"],
    news: RepoNews,
    delivery: string | null
): Promise<boolean> {
    return emitAppEvent(
        news.name,
        {
            repoId: repo.id,
            repo: repo.repoFullName,
            number: null,
            pullRequest: false,
            title: news.title.slice(0, 500),
            actor: news.actor.slice(0, 100),
            labels: [],
            branch: news.branch?.slice(0, 255) ?? null,
            body: news.body.slice(0, 4000)
        },
        {
            key: `${repo.id}:${delivery ?? `${news.name}:${Math.floor(Date.now() / 60_000)}`}`,
            mayReceive: onlyItsOwner(repo)
        }
    );
}
